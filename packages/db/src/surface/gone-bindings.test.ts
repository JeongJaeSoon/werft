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
import { DEFAULT_SURFACE_CEILING } from "@werft-ai/contracts";
import { callerFor } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import { fixtureTeamSql } from "../testing/fixture-team.ts";
import { reopenClosedByOlderImage } from "./attached-outbox-rows.ts";
import { agentsBoundTo } from "./binding-reads.ts";
import { createPostgresSurfaceBindingStore } from "./surface-bindings.ts";

const CHANNEL = "C0OLD";
const JOINED_US = 1_792_800_000_000_000;

let client: PGlite;
let db: Database;
let workspaceId: string;
let admin: string;
let member: string;
let agentId: string;
let installationId: string;
let slackAppId: string;
let bindingId: string;

async function user(role: string) {
  const id = randomUUID();
  await client.query(
    "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'u')",
    [id, `u-${id.slice(0, 8)}@example.invalid`],
  );
  await client.query(
    "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, $3)",
    [workspaceId, id, role],
  );
  return id;
}

const store = () => createPostgresSurfaceBindingStore(db);

const as = (userId: string, role: "owner" | "member") =>
  callerFor(
    { kind: "user", id: userId, workspace_id: workspaceId, role, scopes: [] },
    { kind: "web" },
    randomUUID(),
  );

const remove = (
  over: {
    userId?: string;
    role?: "owner" | "member";
    agentId?: string;
    archived?: boolean;
  } = {},
) =>
  store().removeGone({
    principal: as(over.userId ?? admin, over.role ?? "owner"),
    workspaceId,
    agentId: over.agentId ?? agentId,
    bindingId,
    ...(over.archived === undefined ? {} : { archived: over.archived }),
  });

async function agentWithApp() {
  const id = randomUUID();
  const app = `A${id.slice(0, 8).toUpperCase()}`;
  await client.query(
    withAdminTeam(
      "INSERT INTO agents (id, workspace_id, managing_team_id, slug, name, status) VALUES ($1, $2, $3, $4, 'helper', 'active')",
    ),
    [
      id,
      workspaceId,
      await fixtureTeamSql(client, workspaceId),
      app.toLowerCase(),
    ],
  );
  const installation = randomUUID();
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id, bot_user_id) VALUES ($1, $2, $3, 'T0GONE', 'U0BOT')",
    [installation, workspaceId, app],
  );
  await client.query(
    `INSERT INTO agent_identities
       (id, workspace_id, agent_id, provider, installation_id, external_principal_id, credential_ref)
     VALUES ($1, $2, $3, 'slack_bot', $4, 'U0BOT', $5)`,
    [randomUUID(), workspaceId, id, installation, `slack/${installation}`],
  );
  const appRow = randomUUID();
  await client.query(
    "INSERT INTO slack_apps (id, workspace_id, kind, state, redirect_url, app_id, client_id, agent_id) VALUES ($1, $2, 'agent', 'created', 'https://console.example/slack', $3, 'client', $4)",
    [appRow, workspaceId, app, id],
  );
  return { id, installation, appRow };
}

async function post(key: string, status: "pending" | "sent") {
  await client.query("SET session_replication_role = replica");
  try {
    await client.query(
      `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
         installation_id, kind, channel_id, thread_ts, body, dedupe_key, status)
       VALUES ($1, $2, $3, $4, $5, 'channel_introduction', $6, '', '{"text":"hi"}', $7, $8)`,
      [
        randomUUID(),
        workspaceId,
        agentId,
        slackAppId,
        installationId,
        CHANNEL,
        `${key}:${agentId}`,
        status,
      ],
    );
  } finally {
    await client.query("SET session_replication_role = DEFAULT");
  }
}

/** A post of the channel the agent overheard and has not judged yet. */
async function overheard() {
  await client.query("SET session_replication_role = replica");
  try {
    await client.query(
      `INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
         seq, slack_team_id, slack_channel_id, slack_ts, requester_kind,
         requester_id, body, received_at, buffer_expires_at)
       VALUES ($1, $2, $3, $4, 1, 'T0GONE', $5, '300.000001', 'slack_user',
         'U0PERSON', 'waiting', now(), now() + interval '9 minutes')`,
      [randomUUID(), workspaceId, agentId, randomUUID(), CHANNEL],
    );
  } finally {
    await client.query("SET session_replication_role = DEFAULT");
  }
}

const posts = async () =>
  (
    await client.query<{ key: string; status: string }>(
      "SELECT split_part(dedupe_key, ':', 1) AS key, status FROM slack_outbox WHERE agent_id = $1 ORDER BY key",
      [agentId],
    )
  ).rows;

const receiptsOf = async () =>
  (
    await client.query<{ reason: string }>(
      `SELECT result->>'reason' AS reason FROM receipts
       WHERE target_ref->'resource'->>'id' = $1
         AND result->>'reason' = 'removed_from_list'`,
      [bindingId],
    )
  ).rows;

const listed = async () =>
  (await store().list(workspaceId, agentId, 500)).map((row) => row.id);

const deleteChannel = () =>
  store().channelDeleted(installationId, CHANNEL, JOINED_US);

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
}, 60_000);

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  const made = await agentWithApp();
  agentId = made.id;
  installationId = made.installation;
  slackAppId = made.appRow;
  const set = await store().set({
    principal: as(admin, "owner"),
    workspaceId,
    agentId,
    channelId: CHANNEL,
    channelKind: "public_channel",
    mode: "on",
    home: false,
    ceiling: DEFAULT_SURFACE_CEILING,
  });
  if (set.outcome !== "set") throw new Error(set.outcome);
  bindingId = set.binding.id;
});

test("a channel is asked of with an agent that is in it now, and only in its own workspace", async () => {
  const boundTo = (workspace: string) =>
    agentsBoundTo(db, workspace, [CHANNEL, "C0OTHER"]);
  // Channels of the tests before stay bound to agents of their own.
  await client.query("DELETE FROM surface_bindings WHERE id <> $1", [
    bindingId,
  ]);
  expect(await boundTo(workspaceId)).toEqual(new Map([[CHANNEL, agentId]]));
  expect(await boundTo(randomUUID())).toEqual(new Map());
  await deleteChannel();
  expect(await boundTo(workspaceId)).toEqual(new Map());
});

describe("what waits for a channel an owner gives up", () => {
  /** A post of a session attached to a thread of the channel, waiting. */
  async function attachedPost() {
    const sessionId = randomUUID();
    await client.query("SET session_replication_role = replica");
    try {
      await client.query(
        "INSERT INTO thread_personal_sessions (session_id, workspace_id, agent_id, installation_id, channel_id, thread_ts, requester_user_id, post_mode) VALUES ($1, $2, $3, $4, $5, '1700000000.000100', $6, 'allow')",
        [sessionId, workspaceId, agentId, installationId, CHANNEL, admin],
      );
      await client.query(
        `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
           installation_id, kind, channel_id, thread_ts, session_id, body, dedupe_key)
         VALUES ($1, $2, $3, $4, $5, 'thread_post', $6, '1700000000.000100', $7, '{"text":"hi"}', $8)`,
        [
          randomUUID(),
          workspaceId,
          agentId,
          slackAppId,
          installationId,
          CHANNEL,
          sessionId,
          `attached:${agentId}`,
        ],
      );
    } finally {
      await client.query("SET session_replication_role = DEFAULT");
    }
  }

  test.each([
    [
      "taken off the list",
      async () => {
        await deleteChannel();
        return remove;
      },
    ],
    [
      "refused",
      async () => {
        await db
          .insert(schema.agentAdmins)
          .values({ workspaceId, agentId, userId: admin });
        await client.query(
          "UPDATE surface_bindings SET status = 'pending_approval', surface_kind = 'private_channel', approved_at = NULL, revision = 1 WHERE id = $1",
          [bindingId],
        );
        return () =>
          store().reject({
            principal: as(admin, "owner"),
            workspaceId,
            agentId,
            bindingId,
            revision: 1,
          });
      },
    ],
  ])("is closed for good when it is %s", async (_name, ready) => {
    const giveUp = await ready();
    await post("waits", "pending");
    await attachedPost();
    expect(["removed", "resolved"]).toContain((await giveUp()).outcome);
    const closed = async () =>
      (
        await client.query(
          "SELECT split_part(dedupe_key, ':', 1) AS key, status, error_code FROM slack_outbox WHERE agent_id = $1 ORDER BY key",
          [agentId],
        )
      ).rows;
    const ends = [
      { key: "attached", status: "failed", error_code: "attachment_closed" },
      { key: "waits", status: "failed", error_code: "not_addressed" },
    ];
    expect(await closed()).toEqual(ends);
    // Not what an older image closed, which waits to be sent again.
    expect(await reopenClosedByOlderImage(db)).toBe(0);
    expect(await closed()).toEqual(ends);
  });
});

describe("taking a deleted channel off the agent's list", () => {
  test("leaves the list with one receipt; what was said there stays, what waited to be sent does not go", async () => {
    await deleteChannel();
    await post("said", "sent");
    await post("waits", "pending");
    expect(await listed()).toEqual([bindingId]);

    expect(await remove()).toMatchObject({ outcome: "removed", bindingId });
    expect(await listed()).toEqual([]);
    expect(await posts()).toEqual([
      { key: "said", status: "sent" },
      { key: "waits", status: "failed" },
    ]);
    const { rows } = await client.query(
      "SELECT status, revoked_at IS NOT NULL AS revoked FROM surface_bindings WHERE id = $1",
      [bindingId],
    );
    expect(rows).toEqual([{ status: "revoked", revoked: true }]);

    expect(await remove()).toEqual({ outcome: "replayed", bindingId });
    expect(await receiptsOf()).toHaveLength(1);
  });

  test("a channel still in use stays", async () => {
    expect(await remove()).toEqual({
      outcome: "conflict",
      channelId: CHANNEL,
    });
    expect(await listed()).toEqual([bindingId]);
    expect(await receiptsOf()).toEqual([]);
  });

  test("an archived channel leaves it too, the home included, and only for who may set the agent's channels", async () => {
    await client.query(
      "UPDATE surface_bindings SET home = TRUE WHERE id = $1",
      [bindingId],
    );
    await post("waits", "pending");
    await overheard();
    expect(
      await remove({ userId: member, role: "member", archived: true }),
    ).toEqual({ outcome: "outranked" });
    expect(await remove({ archived: true })).toMatchObject({
      outcome: "removed",
      bindingId,
    });
    expect(await listed()).toEqual([]);
    expect(await posts()).toEqual([{ key: "waits", status: "failed" }]);
    const { rows } = await client.query(
      "SELECT status, home FROM surface_bindings WHERE id = $1",
      [bindingId],
    );
    expect(rows).toEqual([{ status: "revoked", home: false }]);
    const buffered = await client.query(
      "SELECT 1 FROM conversation_inputs WHERE agent_id = $1",
      [agentId],
    );
    expect(buffered.rows).toHaveLength(0);
  });

  test("only who may set the agent's channels, and only by the agent it is bound to", async () => {
    await deleteChannel();
    expect(await remove({ userId: member, role: "member" })).toEqual({
      outcome: "outranked",
    });
    const other = await agentWithApp();
    expect(await remove({ agentId: other.id })).toEqual({
      outcome: "not_found",
    });
    expect(await listed()).toEqual([bindingId]);
  });

  test("the bot joining after all binds the channel anew", async () => {
    await deleteChannel();
    await remove();
    const back = await store().ensureInvitedChannel(
      installationId,
      CHANNEL,
      "public_channel",
    );
    expect(back).toMatchObject({ status: "ready", mode: "on" });
    expect(back?.id).not.toBe(bindingId);
    expect(await listed()).toEqual([back?.id as string]);
  });
});
