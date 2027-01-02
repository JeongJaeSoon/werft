import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationTopicId,
  DEFAULT_SURFACE_CEILING,
  listenUndoneText,
} from "@werft-ai/contracts";
import { callerFor } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationStore } from "../conversations/conversation-store.ts";
import { holdBufferedInput } from "../conversations/judgment-buffer.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import { fixtureTeamSql } from "../testing/fixture-team.ts";
import {
  changeBindingListen,
  type ListenChangeInput,
  type ListenPress,
} from "./surface-binding-listen.ts";
import { createPostgresSurfaceBindingStore } from "./surface-bindings.ts";
import { createPostgresUnjoinedBindings } from "./unjoined-bindings.ts";

const TEAM = "T0LISTEN";
const CHANNEL = "C0LISTEN";
const BOT = "U0BOT";
const PRESSER = "U0PRESSER";
const POST_TS = "300.000001";

let client: PGlite;
let db: Database;
let workspaceId: string;
let admin: string;
let member: string;
let outsider: string;
let agentId: string;
let installationId: string;
let bindingId: string;
let proposalId: string;

async function user(role: string | null) {
  const id = randomUUID();
  await client.query(
    "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'u')",
    [id, `u-${id.slice(0, 8)}@example.invalid`],
  );
  if (role !== null) {
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, $3)",
      [workspaceId, id, role],
    );
  }
  return id;
}

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  workspaceId = randomUUID();
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
    [workspaceId, `ws-${workspaceId.slice(0, 8)}`],
  );
  admin = await user("owner");
  member = await user("member");
  outsider = await user(null);
}, 60_000);

afterAll(async () => {
  await client.close();
});

/** A binding of `channel`, and the proposal post a press of it comes from. */
async function seat(listen: "free" | "mention", shared = false) {
  agentId = randomUUID();
  const app = `A${agentId.slice(0, 8).toUpperCase()}`;
  await client.query(
    withAdminTeam(
      "INSERT INTO agents (id, workspace_id, managing_team_id, slug, name, status, proactive_enabled) VALUES ($1, $2, $3, $4, 'listener', 'active', true)",
    ),
    [
      agentId,
      workspaceId,
      await fixtureTeamSql(client, workspaceId),
      app.toLowerCase(),
    ],
  );
  installationId = randomUUID();
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id, bot_user_id) VALUES ($1, $2, $3, $4, $5)",
    [installationId, workspaceId, app, TEAM, BOT],
  );
  await client.query(
    "UPDATE agents SET conversation_rollout = 'on' WHERE id = $1",
    [agentId],
  );
  await client.query(
    `INSERT INTO agent_identities
       (id, workspace_id, agent_id, provider, installation_id, external_principal_id, credential_ref)
     VALUES ($1, $2, $3, 'slack_bot', $4, $5, $6)`,
    [
      randomUUID(),
      workspaceId,
      agentId,
      installationId,
      BOT,
      `slack/${installationId}`,
    ],
  );
  bindingId = randomUUID();
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
      installation_id, external_surface_id, surface_kind, mode, listen,
      external_shared, ceiling_actions, ceiling_disclosure, status)
     VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'on', $6, $7,
      '{}', 'full', 'ready')`,
    [bindingId, workspaceId, agentId, installationId, CHANNEL, listen, shared],
  );
  const turnId = randomUUID();
  proposalId = randomUUID();
  await client.query("SET session_replication_role = replica");
  try {
    await client.query(
      `INSERT INTO task_proposals (id, workspace_id, agent_id, conversation_id,
         topic_id, turn_id, source_ts, draft, state, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, '100.000002', '{}'::jsonb, 'open',
         now() + interval '1 day')`,
      [proposalId, workspaceId, agentId, randomUUID(), randomUUID(), turnId],
    );
    const slackAppId = randomUUID();
    await client.query(
      "INSERT INTO slack_apps (id, workspace_id, kind, state, redirect_url, app_id, client_id, agent_id) VALUES ($1, $2, 'agent', 'created', 'https://console.example/slack', $3, 'client', $4)",
      [slackAppId, workspaceId, app, agentId],
    );
    await client.query(
      `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
         installation_id, kind, channel_id, thread_ts, body, dedupe_key,
         status, slack_ts, conversation_turn_id)
       VALUES ($1, $2, $3, $4, $5, 'task_proposal', $6, '100.000002',
         '{"text":"proposal"}'::jsonb, $7, 'sent', $8, $9)`,
      [
        randomUUID(),
        workspaceId,
        agentId,
        slackAppId,
        installationId,
        CHANNEL,
        `task_proposal:${turnId}`,
        POST_TS,
        turnId,
      ],
    );
  } finally {
    await client.query("SET session_replication_role = DEFAULT");
  }
}

function inputOf(
  userId: string,
  press: ListenPress,
  over: Partial<ListenChangeInput> = {},
): ListenChangeInput {
  return {
    workspaceId,
    agentId,
    channelId: CHANNEL,
    messageTs: POST_TS,
    principal: callerFor(
      {
        kind: "user",
        id: userId,
        workspace_id: workspaceId,
        role: "owner",
        scopes: [],
      },
      { kind: "web" },
      randomUUID(),
    ),
    slackUserId: PRESSER,
    locale: "en",
    press,
    ...over,
  };
}

const mentionOnly = (userId = admin, over: Partial<ListenChangeInput> = {}) =>
  changeBindingListen(
    db,
    inputOf(userId, { kind: "mention_only", proposalId }, over),
  );
const undo = (userId = admin, over: Partial<ListenChangeInput> = {}) =>
  changeBindingListen(db, inputOf(userId, { kind: "undo", bindingId }, over));

async function binding() {
  const { rows } = await client.query<{
    listen: string;
    by: string | null;
    via: string | null;
    at: Date | null;
    revision: number;
  }>(
    `SELECT listen, listen_changed_by AS by, listen_changed_via AS via,
       listen_changed_at AS at, revision FROM surface_bindings WHERE id = $1`,
    [bindingId],
  );
  return rows[0];
}

async function lines() {
  const { rows } = await client.query<{
    body: { text: string; mention_user_ids: string[]; binding_id: string };
    thread_ts: string;
    id: string;
  }>(
    "SELECT id, body, thread_ts FROM slack_outbox WHERE agent_id = $1 AND kind = 'listen_change'",
    [agentId],
  );
  return rows;
}

async function markSent(id: string, ts: string) {
  await client.query(
    "UPDATE slack_outbox SET status = 'sent', slack_ts = $2 WHERE id = $1",
    [id, ts],
  );
}

const receipts = async () =>
  (
    await client.query(
      `SELECT result FROM receipts WHERE operation = 'set_surface_binding'
       AND target_ref->'resource'->>'id' = $1`,
      [bindingId],
    )
  ).rows;

async function holdChatter(count: number) {
  await client.query("DELETE FROM conversation_runtime_reports");
  await client.query(
    "INSERT INTO conversation_runtime_reports (id, turns_at_once, reported_at) VALUES (true, 1, now())",
  );
  const store = createPostgresConversationStore(db);
  const conversation = await store.findOrCreateConversation({
    kind: "channel",
    workspaceId,
    agentId,
    teamId: TEAM,
    channelId: CHANNEL,
  });
  const topic = await store.findOrCreateThreadTopic(conversation.id, {
    teamId: TEAM,
    channelId: CHANNEL,
    threadTs: "100.000002",
  });
  for (let i = 0; i < count; i += 1) {
    await db.transaction((tx) =>
      holdBufferedInput(
        tx,
        { workspaceId, agentId, teamId: TEAM },
        {
          topicId: topic.id as ConversationTopicId,
          channelId: CHANNEL,
          ts: `400.00000${i}`,
          buffered: { slackUserId: "U0PERSON", body: "chatter" },
        },
      ),
    );
  }
}

describe("the mention-only button", () => {
  beforeEach(() => seat("free"));

  test("a workspace owner's press flips free to mention once, with who, when, a receipt and one line in the proposal's thread", async () => {
    const result = await mentionOnly();

    expect(result).toEqual({ outcome: "changed" });
    expect(await binding()).toMatchObject({
      listen: "mention",
      by: admin,
      via: "slack",
      revision: 2,
    });
    expect((await binding())?.at).toBeInstanceOf(Date);
    const [line, ...rest] = await lines();
    expect(rest).toEqual([]);
    expect(line).toMatchObject({
      thread_ts: "100.000002",
      body: {
        mention_user_ids: [PRESSER, BOT],
        binding_id: bindingId,
        under_stop: "goes",
      },
    });
    expect(line?.body.text).toContain(`<@${PRESSER}>`);
    expect(await receipts()).toHaveLength(1);
  });

  test("the channel's setting reads the change by the presser's name, and none before it", async () => {
    const store = createPostgresSurfaceBindingStore(db);
    const read = async () =>
      (await store.list(workspaceId, agentId, 10)).find(
        (row) => row.id === bindingId,
      )?.listenChanged;
    expect(await read()).toBeNull();

    await mentionOnly();

    const changed = await read();
    expect(changed).toMatchObject({
      by: { userId: admin, name: "u" },
      via: "slack",
    });
    expect(changed?.at).toBeInstanceOf(Date);
  });

  test("the same button pressed twice writes one change and one line", async () => {
    await mentionOnly();
    const again = await mentionOnly();

    expect(again).toEqual({ outcome: "already" });
    expect(await lines()).toHaveLength(1);
    expect(await receipts()).toHaveLength(1);
    expect((await binding())?.revision).toBe(2);
  });

  test("what was held for judgment in the channel is dropped with the change", async () => {
    await holdChatter(2);
    const count = async () =>
      (
        await client.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM conversation_inputs WHERE agent_id = $1 AND buffer_expires_at IS NOT NULL",
          [agentId],
        )
      ).rows[0]?.n;
    expect(await count()).toBe(2);

    await mentionOnly();

    expect(await count()).toBe(0);
  });

  test.each([
    ["a member without the right", () => member],
    ["someone outside the workspace", () => outsider],
  ])("%s is refused and nothing changes", async (_name, who) => {
    const result = await mentionOnly(who());

    expect(result).toEqual({ outcome: "refused" });
    expect(await binding()).toMatchObject({ listen: "free", by: null });
    expect(await lines()).toEqual([]);
    expect(await receipts()).toEqual([]);
  });

  test("a proposal id of another agent changes nothing", async () => {
    const own = proposalId;
    await seat("free");
    const other = agentId;
    const otherBinding = bindingId;
    agentId = other;

    const result = await changeBindingListen(
      db,
      inputOf(admin, { kind: "mention_only", proposalId: own }),
    );

    expect(result).toEqual({ outcome: "unavailable" });
    const { rows } = await client.query<{ listen: string }>(
      "SELECT listen FROM surface_bindings WHERE id = $1",
      [otherBinding],
    );
    expect(rows[0]?.listen).toBe("free");
  });

  test("a post ts that is not the proposal's post changes nothing", async () => {
    const result = await mentionOnly(admin, { messageTs: "999.000001" });

    expect(result).toEqual({ outcome: "unavailable" });
    expect((await binding())?.listen).toBe("free");
    expect(await lines()).toEqual([]);
  });

  test("a press in a channel the agent has left changes nothing", async () => {
    await client.query(
      "UPDATE surface_bindings SET status = 'left', surface_kind = 'private_channel' WHERE id = $1",
      [bindingId],
    );

    expect(await mentionOnly()).toEqual({ outcome: "unbound" });
    expect((await binding())?.listen).toBe("free");
    expect(await lines()).toEqual([]);
  });

  test("a press naming another channel than the post's changes nothing", async () => {
    const result = await mentionOnly(admin, { channelId: "C0ELSEWHERE" });

    expect(result).toEqual({ outcome: "unavailable" });
    expect((await binding())?.listen).toBe("free");
  });
});

describe("[Undo]", () => {
  beforeEach(async () => {
    await seat("free");
    await mentionOnly();
  });

  const sendLine = async (ts = "500.000001") => {
    const [line] = await lines();
    if (!line) throw new Error("no line");
    await markSent(line.id, ts);
    return ts;
  };

  test("flips back to free, and a second press finds it already done", async () => {
    const ts = await sendLine();

    expect(await undo(admin, { messageTs: ts })).toEqual({
      outcome: "undone",
    });
    expect(await binding()).toMatchObject({ listen: "free", via: "slack" });
    expect(await receipts()).toHaveLength(2);
    expect(await undo(admin, { messageTs: ts })).toEqual({
      outcome: "already",
    });
    expect(await receipts()).toHaveLength(2);
  });

  test.each([true, false])(
    "the line says who changed it back, and whether the agent speaks first: %s",
    async (speaksFirst) => {
      const ts = await sendLine();
      await client.query(
        "UPDATE agents SET proactive_enabled = $2 WHERE id = $1",
        [agentId, speaksFirst],
      );

      expect(await undo(admin, { messageTs: ts })).toEqual({
        outcome: "undone",
      });
      expect((await binding())?.listen).toBe("free");
      const [line] = await lines();
      expect(line?.body).toMatchObject({
        over: listenUndoneText("en", {
          person: `<@${PRESSER}>`,
          agentOff: !speaksFirst,
        }),
        mention_user_ids: [PRESSER, BOT, PRESSER],
      });
    },
  );

  test("a shared channel's undo is refused and the value stays", async () => {
    const ts = await sendLine();
    await client.query(
      "UPDATE surface_bindings SET external_shared = true WHERE id = $1",
      [bindingId],
    );

    const result = await undo(admin, { messageTs: ts });

    expect(result).toEqual({ outcome: "shared" });
    expect((await binding())?.listen).toBe("mention");
  });

  test("a Slack user without the right is refused and nothing changes", async () => {
    const ts = await sendLine();

    const result = await undo(member, { messageTs: ts });

    expect(result).toEqual({ outcome: "refused" });
    expect((await binding())?.listen).toBe("mention");
    expect(await receipts()).toHaveLength(1);
  });

  test.each([
    ["left the private channel", "left", false],
    ["revoked", "revoked", true],
  ])(
    "a channel whose binding %s undoes nothing",
    async (_name, status, revoked) => {
      const ts = await sendLine();
      // Only a private channel's binding is left; the agent is gone from it.
      await client.query(
        `UPDATE surface_bindings SET status = $2,
           surface_kind = 'private_channel',
           revoked_at = CASE WHEN $3::boolean THEN now() END
         WHERE id = $1`,
        [bindingId, status, revoked],
      );

      expect(await undo(admin, { messageTs: ts })).toEqual({
        outcome: "unbound",
      });
      expect((await binding())?.listen).toBe("mention");
      expect(await receipts()).toHaveLength(1);
    },
  );

  test("a ts that is not the line's post undoes nothing", async () => {
    await sendLine();

    const result = await undo(admin, { messageTs: "999.000009" });

    expect(result).toEqual({ outcome: "elsewhere" });
    expect((await binding())?.listen).toBe("mention");
  });

  test("a binding id of another agent's channel undoes nothing", async () => {
    const ts = await sendLine();
    const mine = bindingId;
    await seat("mention");

    const result = await changeBindingListen(
      db,
      inputOf(admin, { kind: "undo", bindingId: mine }, { messageTs: ts }),
    );

    expect(result).toEqual({ outcome: "unbound" });
    expect((await binding())?.listen).toBe("mention");
  });

  test("an undo pressed in another channel than its binding's tells nothing of the binding", async () => {
    const ts = await sendLine();
    await undo(admin, { messageTs: ts });

    const result = await undo(admin, {
      messageTs: ts,
      channelId: "C0ELSEWHERE",
    });

    // As with no binding at all.
    expect(result).toEqual({ outcome: "unbound" });
  });

  test("one of an agent deleted since is over", async () => {
    const ts = await sendLine();
    await client.query(
      "UPDATE agents SET status = 'archived', deleted_at = now(), deleted_by = $2 WHERE id = $1",
      [agentId, admin],
    );
    expect(await undo(admin, { messageTs: ts })).toEqual({ outcome: "over" });
  });

  test("a value the console set is not the line's to undo", async () => {
    const ts = await sendLine();
    await client.query(
      "UPDATE surface_bindings SET listen_changed_via = 'web' WHERE id = $1",
      [bindingId],
    );

    const result = await undo(admin, { messageTs: ts });

    expect(result).toEqual({ outcome: "elsewhere" });
    expect((await binding())?.listen).toBe("mention");
  });
});

describe("a setting made for a channel the bot could not join", () => {
  beforeEach(() => seat("free"));

  const NEW_CHANNEL = "C0NEW";
  const principal = () => inputOf(admin, { kind: "undo", bindingId }).principal;
  const make = async () => {
    const made = await createPostgresSurfaceBindingStore(db).set({
      principal: principal(),
      workspaceId,
      agentId,
      channelId: NEW_CHANNEL,
      channelKind: "public_channel",
      mode: "on",
      listen: "mention",
      home: false,
      ceiling: DEFAULT_SURFACE_CEILING,
    });
    if (made.outcome !== "set") throw new Error(made.outcome);
    return made.binding;
  };
  const drop = (made: { id: string; revision: number }) =>
    createPostgresUnjoinedBindings(db).dropUnjoined({
      principal: principal(),
      bindingId: made.id,
      revision: made.revision,
    });
  const live = () =>
    createPostgresSurfaceBindingStore(db).findLiveSlackChannel(
      installationId,
      NEW_CHANNEL,
    );

  test("goes, with a receipt that says why", async () => {
    const made = await make();
    expect((await live())?.listen).toBe("mention");
    await drop(made);
    expect(await live()).toBeNull();
    const { rows } = await client.query(
      `SELECT result->>'status' AS status, result->>'reason' AS reason
       FROM receipts WHERE target_ref->'resource'->>'id' = $1
         AND result->>'reason' IS NOT NULL`,
      [made.id],
    );
    expect(rows).toEqual([{ status: "revoked", reason: "not_joined" }]);
  });

  test("stays when the bot came in meanwhile, or someone saved the channel again", async () => {
    const invited = await make();
    await createPostgresSurfaceBindingStore(db).setMembership(invited.id, {
      state: "joined",
      error: null,
    });
    await drop(invited);
    expect((await live())?.id).toBe(invited.id);
    await client.query(
      "UPDATE surface_bindings SET membership = NULL WHERE id = $1",
      [invited.id],
    );
    await drop({ ...invited, revision: invited.revision - 1 });
    expect((await live())?.id).toBe(invited.id);
  });

  test("what Slack said is handed back as the binding holds it, recorded or overtaken", async () => {
    const { id } = await make();
    const { setMembership } = createPostgresSurfaceBindingStore(db);
    const joined = { state: "joined", error: null } as const;
    const late = { state: "awaiting_invite", error: null } as const;
    expect(await setMembership(id, joined, null)).toEqual(joined);
    // Asked while it held nothing yet: the invite since then stands.
    expect(await setMembership(id, late, null)).toEqual(joined);
    // Of a leave that is not the one noted before Slack was asked.
    expect(await setMembership(id, late, joined, 7)).toEqual(joined);
    expect((await live())?.membership).toEqual(joined);
    expect(await setMembership(randomUUID(), late)).toBeNull();
  });
});

describe("a change of some settings", () => {
  beforeEach(() => seat("free"));

  const store = () => createPostgresSurfaceBindingStore(db);
  const at = (channelId = CHANNEL) => ({
    principal: inputOf(admin, { kind: "undo", bindingId }).principal,
    workspaceId,
    agentId,
    channelId,
    channelKind: "public_channel" as const,
  });
  const stored = (channelId = CHANNEL) =>
    store().findLiveSlackChannel(installationId, channelId);

  test("keeps what someone else changed since the caller read the channel", async () => {
    const before = await stored();
    if (!before) throw new Error("no binding");
    expect(before.mode).toBe("on");
    // Someone turns the channel off, makes it home and narrows its ceiling.
    const ceiling = {
      actions: ["session.read" as const],
      disclosure: "summary" as const,
    };
    expect(
      await store().set({ ...at(), mode: "off", home: true, ceiling }),
    ).toMatchObject({ outcome: "set" });
    const kept = { mode: "off", home: true, ceiling };

    for (const [change, written] of [
      [{ listen: "mention" as const }, { listen: "mention" }],
      [{ reportMode: "per_step" as const }, { reportMode: "per_step" }],
      [{ agentAccount: true }, { agentAccount: true }],
    ] as const) {
      expect(await store().change({ ...at(), ...change })).toMatchObject({
        outcome: "set",
        binding: { ...kept, ...written },
      });
    }
    // Every change is still there, each one's own.
    expect(await stored()).toMatchObject({
      ...kept,
      listen: "mention",
      reportMode: "per_step",
      agentAccount: true,
    });
    expect(await store().change({ ...at(), mode: "on" })).toMatchObject({
      outcome: "set",
      binding: { ...kept, mode: "on", listen: "mention" },
    });
  });

  test("tools and files turn on only in a channel shared with organizations Slack named, and only those the workspace allows", async () => {
    const allow = (tools: boolean, files: boolean) =>
      client.query("UPDATE workspaces SET settings = $2 WHERE id = $1", [
        workspaceId,
        { shared_channel_tools: tools, shared_channel_files: files },
      ]);
    const outcomes = async () => [
      (await store().change({ ...at(), sharedTools: true })).outcome,
      (await store().change({ ...at(), sharedFiles: true })).outcome,
    ];
    await allow(true, true);
    expect(await outcomes()).toEqual(["not_shared", "not_shared"]);
    await seat("mention", true);
    const named = (organizations: string[] | null) =>
      client.query(
        "UPDATE surface_bindings SET shared_organizations = $2 WHERE agent_id = $1",
        [agentId, organizations],
      );
    for (const nobody of [null, []]) {
      await named(nobody);
      expect(await outcomes()).toEqual(["sharing_unknown", "sharing_unknown"]);
    }
    await named(["T2"]);
    expect(await outcomes()).toEqual(["set", "set"]);
    await allow(true, false);
    expect(await outcomes()).toEqual(["set", "workspace_off"]);
    await allow(false, true);
    expect(await outcomes()).toEqual(["workspace_off", "set"]);
    // Turning one off is never refused.
    expect(await store().change({ ...at(), sharedTools: false })).toMatchObject(
      {
        outcome: "set",
        binding: { sharedTools: false, sharedFiles: true },
      },
    );
    await allow(false, false);
  });

  test("a moved home stays moved, and a change that names the home moves it", async () => {
    const other = "C0OTHER";
    await store().change({ ...at(), home: true });
    await store().set({
      ...at(other),
      mode: "on",
      home: true,
      ceiling: DEFAULT_SURFACE_CEILING,
    });
    await store().change({ ...at(), listen: "mention" });
    expect([(await stored())?.home, (await stored(other))?.home]).toEqual([
      false,
      true,
    ]);
    await store().change({ ...at(), home: true });
    expect([(await stored())?.home, (await stored(other))?.home]).toEqual([
      true,
      false,
    ]);
  });

  test("on a stopped channel it neither ends the stop nor what the stop puts back", async () => {
    const stop = () =>
      store().emergencyStop({ ...at(), bindingId, reason: "leak" });
    const resume = () =>
      store().endEmergencyStop({ ...at(), bindingId, reason: "checked" });
    await stop();
    await store().change({ ...at(), listen: "mention" });
    expect(await stored()).toMatchObject({
      mode: "off",
      listen: "mention",
      emergencyStop: { reason: "leak" },
    });
    expect(await store().change({ ...at(), mode: "on" })).toEqual({
      outcome: "reason_required",
    });
    await resume();
    expect((await stored())?.mode).toBe("on");

    // Turned off while stopped, it stays off after.
    await stop();
    await store().change({ ...at(), mode: "off" });
    await resume();
    expect((await stored())?.mode).toBe("off");
  });

  test("a channel with no live binding is not found, and none is made", async () => {
    for (const change of [
      { listen: "mention" as const },
      { mode: "on" as const, home: true },
    ])
      expect(await store().change({ ...at("C0NONE"), ...change })).toEqual({
        outcome: "not_found",
      });
    expect(await stored("C0NONE")).toBeNull();
  });

  test("someone without the right changes nothing", async () => {
    const { principal } = inputOf(member, { kind: "undo", bindingId });
    const { outcome } = await store().change({
      ...at(),
      principal,
      listen: "mention",
    });
    expect(outcome).not.toBe("set");
    expect((await stored())?.listen).toBe("free");
  });
});

describe("the console's save", () => {
  beforeEach(() => seat("free"));

  const save = (listen: "free" | "mention") =>
    createPostgresSurfaceBindingStore(db).set({
      principal: inputOf(admin, { kind: "undo", bindingId }).principal,
      workspaceId,
      agentId,
      channelId: CHANNEL,
      channelKind: "public_channel",
      mode: "on",
      listen,
      home: false,
      ceiling: DEFAULT_SURFACE_CEILING,
    });

  test("of a whole channel changes only the one it was decided on", async () => {
    const store = createPostgresSurfaceBindingStore(db);
    const stored = () => store.findLiveSlackChannel(installationId, CHANNEL);
    const seen = await stored();
    if (!seen) throw new Error("no binding");
    const whole = {
      principal: inputOf(admin, { kind: "undo", bindingId }).principal,
      workspaceId,
      agentId,
      channelId: CHANNEL,
      channelKind: "public_channel" as const,
      mode: seen.mode,
      home: seen.home,
      ceiling: seen.ceiling,
    };
    // Someone else changes what the channel listens to.
    await store.change({ ...whole, listen: "mention" });
    const now = await stored();
    if (!now) throw new Error("no binding");

    const conflict = { outcome: "conflict" } as const;
    for (const change of [
      { mode: "off" as const },
      { home: true },
      { listen: "free" as const },
      { m1JudgmentsPerHour: 7 },
      { reportMode: "per_step" as const },
      { agentAccount: true },
      { ceiling: { ...seen.ceiling, disclosure: "summary" as const } },
      { ceiling: { ...seen.ceiling, actions: ["session.read" as const] } },
    ])
      for (const expectedRevision of [null, seen.revision])
        expect(
          await store.set({ ...whole, ...change, expectedRevision }),
        ).toEqual(conflict);
    expect(await stored()).toEqual(now);

    expect(
      await store.set({ ...whole, listen: "mention", expectedRevision: null }),
    ).toMatchObject({ outcome: "set", binding: { listen: "mention" } });
    expect(
      await store.set({
        ...whole,
        mode: "off",
        expectedRevision: now.revision + 1,
      }),
    ).toMatchObject({
      outcome: "set",
      binding: { mode: "off", listen: "mention" },
    });
    // One gone since is not made again.
    expect(
      await store.set({ ...whole, channelId: "C0GONE", expectedRevision: 1 }),
    ).toEqual(conflict);
  });

  test("stamps web only when the listen value really changes", async () => {
    expect((await binding())?.via).toBeNull();

    expect(await save("free")).toMatchObject({ outcome: "set" });
    expect((await binding())?.via).toBeNull();

    expect(await save("mention")).toMatchObject({ outcome: "set" });
    expect(await binding()).toMatchObject({
      listen: "mention",
      via: "web",
      by: admin,
    });
  });
});
