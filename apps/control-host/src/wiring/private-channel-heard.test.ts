import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionId } from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import * as dbTables from "@werft-ai/db/schema";
import { teamPerson } from "@werft-ai/db/testing/people";
import {
  makeFixtureRelease,
  SESSION_PIN_SQL_COLUMNS,
  sessionPinSqlValues,
  TEST_MODEL,
} from "@werft-ai/db/testing/spec-pins";
import {
  type ChannelKindNow,
  type ChannelSessionPlace,
  SecretKey,
  type SurfaceInboundClaim,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { ChannelKindAnswer } from "./channel-kind-sweep.ts";
import {
  createSlackChannelConversionHandler,
  createSlackMemberCacheInvalidator,
} from "./chat-slack.ts";
import { hearingPrivateChannels } from "./private-channel-heard.ts";

// What Slack answers of a channel, whoever asked, over the real stores.

const workspaceId = randomUUID();
const installationId = randomUUID();
const everyoneFolderId = randomUUID();
const TEAM = "T0HEARD";
const API = "https://slack.invalid/api";

let client: PGlite;
let db: Database;
let agentId: string;
let releaseId: string;
let creator: string;
let made = 0;

/**
 * A channel recorded as public, all of its people members, with a session
 * begun in one of its threads that wrote a file of the agent's memory and has
 * a message waiting, and a routine that posts there.
 */
async function channel(): Promise<ChannelSessionPlace & { sessionId: string }> {
  made += 1;
  const channelId = `C0HEARD${made}`;
  const [bindingId, parent, sessionId] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface, installation_id,
       external_surface_id, surface_kind, mode, ceiling_actions, ceiling_disclosure, status, membership,
       external_shared, external_shared_at)
     VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'on', '{}', 'full', 'ready', 'joined',
       false, now())`,
    [bindingId, workspaceId, agentId, installationId, channelId],
  );
  await client.query(
    "INSERT INTO channel_contexts (id, workspace_id, team_id, channel_id) VALUES ($1, $2, $3, $4)",
    [randomUUID(), workspaceId, TEAM, channelId],
  );
  await client.query(
    "INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id) VALUES ($1, $2, $3, 'channel', $4, $5)",
    [parent, workspaceId, agentId, TEAM, channelId],
  );
  await client.query(
    `INSERT INTO sessions (id, owner_id, workspace_id, agent_release_id, created_by_user_id,
       parent_conversation_id, repository_mode, ${SESSION_PIN_SQL_COLUMNS})
     VALUES ($1, $2::text, $2::uuid, $3, $4, $5, 'none', ${sessionPinSqlValues()})`,
    [sessionId, workspaceId, releaseId, creator, parent],
  );
  await client.query(
    `INSERT INTO session_links (id, workspace_id, owner_id, session_id, installation_id,
       surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts, agent_id, release_id)
     VALUES ($1, $2::uuid, $2::text, $3, $4, $5, $6, $7, $8, $8, $9, $10)`,
    [
      randomUUID(),
      workspaceId,
      sessionId,
      installationId,
      bindingId,
      `${channelId}:1.1`,
      channelId,
      "1.1",
      agentId,
      releaseId,
    ],
  );
  await client.query(
    `WITH asked AS (
       INSERT INTO turns (session_id, sequence, message, status, requester_kind, requester_id)
       VALUES ($1, 1, 'hi', 'queued', 'user', $2) RETURNING id, session_id)
     INSERT INTO queue_messages (session_id, turn_id, kind, payload)
     SELECT session_id, id, 'message', '{}' FROM asked`,
    [sessionId, creator],
  );
  await client.query(
    `INSERT INTO routines (id, workspace_id, agent_id, name, instructions, schedule,
       time_zone, installation_id, channel_id, state, next_run_at)
     VALUES ($1, $2, $3, 'daily', 'say what is new', '{"kind":"daily","time":"09:00"}',
       'UTC', $4, $5, 'on', now() + interval '1 day')`,
    [randomUUID(), workspaceId, agentId, installationId, channelId],
  );
  const documentId = randomUUID();
  await client.query(
    `INSERT INTO memory_documents (id, workspace_id, agent_id, scope, folder_id, path, state)
     VALUES ($1, $2, $3, 'folder', $4, $5, 'candidate')`,
    [documentId, workspaceId, agentId, everyoneFolderId, `${channelId}.md`],
  );
  await client.query(
    `INSERT INTO memory_revisions (document_id, revision, title, body, body_sha256,
       scan_status, author_session_id)
     VALUES ($1, 1, 'note', 'note', repeat('0', 64), 'clean', $2)`,
    [documentId, sessionId],
  );
  await client.query(
    "UPDATE memory_documents SET state = 'active', current_revision = 1 WHERE id = $1",
    [documentId],
  );
  await hearsMembers(channelId);
  return {
    workspaceId,
    agentId,
    installationId,
    teamId: TEAM,
    channelId,
    sessionId,
  };
}

/** Slack's fresh list of the channel's people: one member of the company. */
const hearsMembers = (channelId: string) =>
  client.query(
    `INSERT INTO slack_channel_member_cache (installation_id, channel_id, member_ids, fetched_at)
     VALUES ($1, $2, '{U0MEMBER}', now())
     ON CONFLICT (installation_id, channel_id) DO UPDATE
     SET member_ids = excluded.member_ids, fetched_at = excluded.fetched_at, invalidated_at = NULL`,
    [installationId, channelId],
  );

/**
 * What is judged of the channel as it is read: whether the agent may speak of
 * its routine anywhere, and whose memory the session's next turn is handed.
 */
async function judged(place: ChannelSessionPlace & { sessionId: string }) {
  await hearsMembers(place.channelId);
  const routines = await schema
    .createPostgresScheduledWork(db)
    .routines(workspaceId, agentId);
  const folders = await schema
    .createPostgresMemoryStore(db, "disabled")
    .nextFolders(place.sessionId as SessionId);
  return {
    routines: routines
      .filter(({ channelId }) => channelId === place.channelId)
      .map((routine) => routine.public),
    memory: folders.map(({ key }) =>
      key.kind === "channel" ? `channel ${key.channelId}` : key.kind,
    ),
  };
}

/** Slack answering `answer` to every call, heard as the roles hear it. */
function slack(
  answer: Record<string, unknown>,
  options: {
    own?: ChannelKindAnswer;
    waitMs?: number;
    /** The Slack team of the app that asks; null when Slack does not say. */
    team?: string | null;
  } = {},
) {
  const { team = null } = options;
  const hearing = hearingPrivateChannels({
    db,
    secretKey: SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST"),
    apiUrl: API,
    logger: { info: () => {}, warn: () => {} },
    fetch: (async (url: string) =>
      Response.json(
        !url.endsWith("/auth.test")
          ? { ok: true, ...answer }
          : team === null
            ? { ok: false, error: "internal_error" }
            : { ok: true, team_id: team, user_id: "U0ASKS", bot_id: "B0ASKS" },
      )) as unknown as typeof fetch,
    kindOf: async () => options.own ?? { unconfirmed: "channel_unreadable" },
    // Longer than a test may take, so that none passes by giving up waiting.
    waitMs: options.waitMs ?? 600_000,
  });
  return (method: string, params: Record<string, string> = {}) =>
    hearing.fetch(`${API}/${method}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${randomUUID()}` },
      body: new URLSearchParams(params).toString(),
    });
}

const kindOf = async (place: ChannelSessionPlace) =>
  (
    await client.query<{ kind: string }>(
      "SELECT surface_kind AS kind FROM surface_bindings WHERE external_surface_id = $1",
      [place.channelId],
    )
  ).rows[0]?.kind;

/** Every row of every table, as `<table> <row>`. */
async function everyRow() {
  const { rows: tables } = await client.query<{ name: string }>(
    `SELECT table_name AS name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`,
  );
  const rows = new Set<string>();
  for (const { name } of tables) {
    const held = await client.query<{ row: string }>(
      `SELECT to_jsonb(t)::text AS row FROM "${name}" t`,
    );
    for (const { row } of held.rows) rows.add(`${name} ${row}`);
  }
  return rows;
}

/** What `work` wrote: how many rows of which tables, and the ones that say it. */
async function wrote(
  place: Awaited<ReturnType<typeof channel>>,
  work: () => Promise<unknown>,
) {
  const before = await everyRow();
  await work();
  const tables: Record<string, number> = {};
  for (const row of await everyRow()) {
    if (before.has(row)) continue;
    const table = row.slice(0, row.indexOf(" "));
    tables[table] = (tables[table] ?? 0) + 1;
  }
  const one = async (query: string, id: string) =>
    (await client.query<Record<string, unknown>>(query, [id])).rows;
  return {
    tables,
    binding: await one(
      "SELECT surface_kind, status, home, approved_at, revision FROM surface_bindings WHERE external_surface_id = $1",
      place.channelId,
    ),
    share: await one(
      "SELECT scope FROM session_shares WHERE session_id = $1",
      place.sessionId,
    ),
    routine: await one(
      "SELECT state, paused_reason, revision FROM routines WHERE channel_id = $1",
      place.channelId,
    ),
    memory: await one(
      `SELECT d.scope, d.folder_id, d.state, d.current_revision, r.body
       FROM memory_documents d JOIN memory_revisions r ON r.document_id = d.id
       WHERE r.author_session_id = $1`,
      place.sessionId,
    ),
  };
}

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema: dbTables }) as unknown as Database;
  releaseId = await makeFixtureRelease(db, { workspaceId, model: TEST_MODEL });
  agentId = (
    await client.query<{ agent_id: string }>(
      "SELECT agent_id FROM agent_releases WHERE id = $1",
      [releaseId],
    )
  ).rows[0]?.agent_id as string;
  creator = await teamPerson(db, workspaceId);
  await client.query(
    "UPDATE agents SET memory_access = 'read_write' WHERE id = $1",
    [agentId],
  );
  await client.query(
    "INSERT INTO memory_folders (id, workspace_id, agent_id, kind, key) VALUES ($1, $2, $3, 'everyone', 'everyone')",
    [everyoneFolderId, workspaceId, agentId],
  );
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0HEARD', $3)",
    [installationId, workspaceId, TEAM],
  );
  await client.query(
    "INSERT INTO slack_people_reads (installation_id, read_at) VALUES ($1, now())",
    [installationId],
  );
  await client.query(
    "INSERT INTO slack_people_kinds (installation_id, slack_user_id, kind, seen_at) VALUES ($1, 'U0MEMBER', 'member', now())",
    [installationId],
  );
}, 60_000);

afterAll(async () => {
  await client?.close();
});

describe("a channel Slack answers is private", () => {
  test("is moved with everything Slack's own event of it moves", async () => {
    const agents = {
      resolveSlackEvent: async () => ({
        status: "resolved",
        workspaceId,
        agentId,
        installationId,
        identityId: "identity-1",
        botUserId: "U0BOT",
      }),
    } as never;
    const handler = createSlackMemberCacheInvalidator({
      agents,
      members: schema.createPostgresChannelMemberStore(db),
      next: createSlackChannelConversionHandler({
        agents,
        bindings: schema.createPostgresSurfaceBindingStore(db),
        botToken: async () => "bot",
        slack: { channelKind: async () => "private_channel" },
        logger: { info: () => {} },
        next: async () => {},
      }),
    });
    const event = (place: ChannelSessionPlace) =>
      handler({
        id: randomUUID(),
        eventId: `Ev${place.channelId}`,
        workspaceId,
        agentId,
        appId: "A0HEARD",
        slackAppId: "app-1",
        teamId: TEAM,
        eventType: "message",
        eventTime: null,
        payload: {
          event: {
            type: "message",
            subtype: "channel_convert_to_private",
            channel: place.channelId,
          },
        },
      } as unknown as SurfaceInboundClaim);
    // The first of all may write what is written once for a workspace.
    const [first, told, heard] = [
      await channel(),
      await channel(),
      await channel(),
    ];
    await event(first);
    for (const place of [told, heard]) {
      expect(await judged(place)).toEqual({
        routines: [true],
        memory: ["everyone"],
      });
    }
    const byEvent = await wrote(told, () => event(told));
    const byAnswer = await wrote(heard, () =>
      slack({ channel: { is_private: true } })("conversations.info", {
        channel: heard.channelId,
      }),
    );
    expect(byAnswer).toEqual(byEvent);
    expect(byAnswer.binding).toMatchObject([
      { surface_kind: "private_channel", status: "pending_approval" },
    ]);
    expect(byAnswer.share).toEqual([{ scope: "private_channel" }]);
    expect(byAnswer.routine).toHaveLength(1);
    expect(byAnswer.memory).toHaveLength(1);
    for (const place of [told, heard]) {
      expect(await judged(place)).toEqual({
        routines: [false],
        memory: ["everyone", `channel ${place.channelId}`],
      });
    }
    const receipt = async (id: string) =>
      (
        await client.query<{ result: Record<string, unknown> }>(
          "SELECT result FROM receipts WHERE operation = 'share_session' AND target_ref->>'session_id' = $1",
          [id],
        )
      ).rows.map(({ result }) => [result.reason, result.by]);
    expect(await receipt(told.sessionId)).toEqual([
      ["slack_channel_converted", "slack_event"],
    ]);
    expect(await receipt(heard.sessionId)).toEqual([
      ["slack_answered_private", "slack_answer"],
    ]);
  }, 60_000);

  test("is found in a list of channels too, and the answer reaches the asker whole", async () => {
    const [open, closed, group, unsaid] = [
      await channel(),
      await channel(),
      await channel(),
      await channel(),
    ];
    const channels = [
      { id: open.channelId, is_private: false },
      { id: closed.channelId, is_private: true },
      { id: group.channelId, is_mpim: true },
      { id: unsaid.channelId },
    ];
    const response = await slack({ channels })("conversations.list");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, channels });
    expect(await kindOf(open)).toBe("public_channel");
    expect(await kindOf(closed)).toBe("private_channel");
    expect(await kindOf(group)).toBe("private_channel");
    expect(await kindOf(unsaid)).toBe("public_channel");
  });

  test("takes along a session linked while it was being moved", async () => {
    const place = await channel();
    await client.query(
      "UPDATE session_links SET session_id = NULL WHERE channel_id = $1",
      [place.channelId],
    );
    // The link is filled once the move holds the sessions it found.
    await client.exec(`
      CREATE FUNCTION link_late() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        UPDATE session_links SET session_id = '${place.sessionId}'
        WHERE channel_id = '${place.channelId}';
        RETURN NULL;
      END $$;
      CREATE TRIGGER link_late AFTER UPDATE ON surface_bindings
      FOR EACH ROW WHEN (NEW.external_surface_id = '${place.channelId}')
      EXECUTE FUNCTION link_late();`);
    try {
      await slack({ channel: { is_private: true } })("conversations.info", {
        channel: place.channelId,
      });
    } finally {
      await client.exec("DROP FUNCTION link_late() CASCADE");
    }
    const { rows } = await client.query(
      "SELECT scope FROM session_shares WHERE session_id = $1",
      [place.sessionId],
    );
    expect(rows).toEqual([{ scope: "private_channel" }]);
  });

  test("stays public where the agent's own app sees it public", async () => {
    const place = await channel();
    await slack(
      { channel: { is_private: true } },
      { own: { kind: "public_channel" } },
    )("conversations.info", { channel: place.channelId });
    expect(await kindOf(place)).toBe("public_channel");
  });

  test("is moved where only revoked connections are left in it", async () => {
    const place = await channel();
    await client.query(
      "UPDATE surface_bindings SET status = 'revoked', revoked_at = now() WHERE external_surface_id = $1",
      [place.channelId],
    );
    await slack({ channel: { is_private: true } })("conversations.info", {
      channel: place.channelId,
    });
    expect(await kindOf(place)).toBe("private_channel");
    const { rows } = await client.query(
      "SELECT scope FROM session_shares WHERE session_id = $1",
      [place.sessionId],
    );
    expect(rows).toEqual([{ scope: "private_channel" }]);
  });

  describe("beside an app of another Slack team", () => {
    const beside = randomUUID();
    const OTHER = "T0BESIDE";
    const heardBy = async (
      team: string | null,
      own?: ChannelKindAnswer,
    ): Promise<string | undefined> => {
      const place = await channel();
      await slack(
        { channel: { is_private: true } },
        { team, ...(own ? { own } : {}) },
      )("conversations.info", { channel: place.channelId });
      return kindOf(place);
    };
    beforeAll(async () => {
      await client.query(
        "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0BESIDE', $3)",
        [beside, workspaceId, OTHER],
      );
    });
    afterAll(async () => {
      await client.query("DELETE FROM slack_installations WHERE id = $1", [
        beside,
      ]);
    });

    test("is moved when an app of its own team was answered", async () => {
      expect(await heardBy(TEAM)).toBe("private_channel");
    });

    test("is left when another team's app was answered and its own says neither", async () => {
      expect(await heardBy(OTHER)).toBe("public_channel");
    });

    test("is left when Slack does not say whose app was answered", async () => {
      expect(await heardBy(null)).toBe("public_channel");
    });

    test("is moved whoever was answered once its own app says so", async () => {
      expect(await heardBy(OTHER, { kind: "private_channel" })).toBe(
        "private_channel",
      );
    });
  });
});

test("an answer never makes a private channel public", async () => {
  const place = await channel();
  const ask = (is_private: boolean) =>
    slack({ channel: { is_private } }, { own: { kind: "public_channel" } })(
      "conversations.info",
      { channel: place.channelId },
    );
  await schema
    .createPostgresSurfaceBindingStore(db)
    .channelKindChanged(place, async () => "private_channel");
  await ask(false);
  await ask(true);
  expect(await kindOf(place)).toBe("private_channel");
});

test("a change of the channel's kind that asks Slack itself is not waited on by its own question", async () => {
  const place = await channel();
  const changed = await schema
    .createPostgresSurfaceBindingStore(db)
    .channelKindChanged(place, async (): Promise<ChannelKindNow | null> => {
      await slack({ channel: { is_private: true } })("conversations.info", {
        channel: place.channelId,
      });
      return null;
    });
  expect(changed).toBeNull();
  expect(await kindOf(place)).toBe("public_channel");
});

test("an asker in a transaction of its own goes on, and the channel is moved behind it", async () => {
  const place = await channel();
  await db.transaction(async () => {
    await slack({ channel: { is_private: true } }, { waitMs: 20 })(
      "conversations.info",
      { channel: place.channelId },
    );
  });
  for (let n = 0; n < 100 && (await kindOf(place)) !== "private_channel"; n++) {
    await Bun.sleep(20);
  }
  expect(await kindOf(place)).toBe("private_channel");
});
