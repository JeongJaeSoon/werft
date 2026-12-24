import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { ChannelKindNow, ChannelScopeChange } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { makeFixtureRelease, TEST_MODEL } from "../testing/spec-pins.ts";
import { createPostgresSurfaceBindingStore } from "./surface-bindings.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client?.close();
});

// One agent with its app, bound to channel C1, and a session of the channel's
// conversation per scope named.
async function world(
  scopes: ("workspace" | "private_channel" | "private")[],
  binding: {
    kind?: ChannelKindNow;
    status?: "ready" | "left";
    ofOtherAgent?: boolean;
  } = {},
) {
  const workspaceId = randomUUID();
  const releaseId = await makeFixtureRelease(db, {
    workspaceId,
    model: TEST_MODEL,
  });
  const agentId = (
    await client.query<{ agent_id: string }>(
      "SELECT agent_id FROM agent_releases WHERE id = $1",
      [releaseId],
    )
  ).rows[0]?.agent_id as string;
  const teamId = `T${agentId.slice(0, 8).toUpperCase()}`;
  const appId = `A${agentId.slice(0, 8).toUpperCase()}`;
  const appRowId = randomUUID();
  const installationId = randomUUID();
  const bindingId = randomUUID();
  await db.insert(schema.slackApps).values({
    id: appRowId,
    workspaceId,
    kind: "agent",
    agentId,
    state: "created",
    appId,
    clientId: `1.${agentId.slice(0, 8)}`,
    redirectUrl: "https://example.invalid/slack/callback",
    eventsState: "verified",
    eventsUrl: "https://example.invalid/slack/events",
  });
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, $3, $4)",
    [installationId, workspaceId, appId, teamId],
  );
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface, installation_id,
       external_surface_id, surface_kind, mode, ceiling_actions, ceiling_disclosure, status)
     VALUES ($1, $2, $3, 'slack', $4, 'C1', $5, 'on', '{}', 'full', $6)`,
    [
      bindingId,
      workspaceId,
      agentId,
      installationId,
      binding.kind ?? "private_channel",
      binding.status ?? "ready",
    ],
  );
  if (binding.ofOtherAgent) {
    // The channel's live binding is another agent's, as with a manual app
    // installed once for two agents.
    const otherRelease = await makeFixtureRelease(db, {
      workspaceId,
      model: TEST_MODEL,
    });
    await client.query(
      "UPDATE surface_bindings SET agent_id = (SELECT agent_id FROM agent_releases WHERE id = $1) WHERE id = $2",
      [otherRelease, bindingId],
    );
  }
  const conversationId = randomUUID();
  await client.query(
    "INSERT INTO channel_contexts (id, workspace_id, team_id, channel_id) VALUES ($1, $2, $3, 'C1')",
    [randomUUID(), workspaceId, teamId],
  );
  await client.query(
    "INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id) VALUES ($1, $2, $3, 'channel', $4, 'C1')",
    [conversationId, workspaceId, agentId, teamId],
  );
  const sessionIds: string[] = [];
  for (const [n, scope] of scopes.entries()) {
    const id = randomUUID();
    sessionIds.push(id);
    await client.query(
      `INSERT INTO sessions (id, owner_id, repo_url, branch, workspace_id, parent_conversation_id)
       VALUES ($1, $2::text, 'https://example.invalid/repo.git', $3, $2::uuid, $4)`,
      [id, workspaceId, `session/${id}`, conversationId],
    );
    await client.query(
      `INSERT INTO session_links (id, workspace_id, owner_id, session_id, installation_id,
         surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts, agent_id, release_id)
       VALUES ($1, $2::uuid, $2::text, $3, $4, $5, $6, 'C1', $7, $7, $8, $9)`,
      [
        randomUUID(),
        workspaceId,
        id,
        installationId,
        bindingId,
        `C1:${n + 1}.1`,
        `${n + 1}.1`,
        agentId,
        releaseId,
      ],
    );
    await client.query(
      "INSERT INTO session_shares (session_id, owner_id, workspace_id, scope) VALUES ($1, $2::text, $2::uuid, $3)",
      [id, workspaceId, scope],
    );
  }
  const store = createPostgresSurfaceBindingStore(db);
  const place = {
    workspaceId,
    agentId,
    installationId,
    teamId,
    channelId: "C1",
  };
  const turn = (kind: ChannelKindNow, ref: ChannelScopeChange["ref"]) =>
    store.channelKindChanged(place, async () => kind, {
      ref,
      reason: "slack_channel_converted",
      by: "slack_event",
      noInstall: () => false,
    });
  const lines = async () =>
    (
      await client.query<{
        kind: string;
        channel_id: string;
        thread_ts: string;
        slack_app_id: string;
        session_id: string | null;
        text: string;
        dedupe_key: string;
      }>(
        `SELECT kind, channel_id, thread_ts, slack_app_id, session_id,
           body->>'text' AS text, dedupe_key
         FROM slack_outbox WHERE workspace_id = $1 ORDER BY seq`,
        [workspaceId],
      )
    ).rows;
  const scopeOf = async (sessionId: string) =>
    (
      await client.query<{ scope: string }>(
        "SELECT scope FROM session_shares WHERE session_id = $1",
        [sessionId],
      )
    ).rows[0]?.scope;
  const key = (ref: string) => `channel-public:${agentId}:${teamId}:C1:${ref}`;
  return { turn, lines, scopeOf, key, appRowId, sessionIds };
}

test("a private channel turned public hears one line counting the widened sessions", async () => {
  const w = await world(["private_channel", "private_channel", "private"]);
  const [s1, s2, s3] = w.sessionIds as [string, string, string];
  const changed = await w.turn("public_channel", { event_id: "Ev1" });
  expect(changed?.told).toBe(true);
  expect(changed?.unchanged).toEqual([s3]);
  expect(await w.scopeOf(s3)).toBe("private");
  const lines = await w.lines();
  expect(lines).toEqual([
    {
      kind: "channel_scope_notice",
      channel_id: "C1",
      thread_ts: "",
      slack_app_id: w.appRowId,
      session_id: null,
      text: "이 채널이 공개로 바뀌어, 이 채널의 세션 2개를 이제 이 에이전트의 담당 팀과 관리자가 웹 콘솔에서 볼 수 있습니다.\nこのチャンネルが公開になったため、このチャンネルのセッション2件をこのエージェントの担当チームと管理者が Web コンソールで見られるようになりました。",
      dedupe_key: w.key("Ev1"),
    },
  ]);

  // The same event again moves nothing, and one that moves a session left
  // over keeps the one line.
  expect((await w.turn("public_channel", { event_id: "Ev1" }))?.told).toBe(
    false,
  );
  await client.query(
    "UPDATE session_shares SET scope = 'private_channel' WHERE session_id = ANY($1::uuid[])",
    [[s1, s2]],
  );
  const retried = await w.turn("public_channel", { event_id: "Ev1" });
  expect(retried?.moves).toHaveLength(2);
  expect(retried?.told).toBe(false);
  expect(await w.lines()).toEqual(lines);
});

test("public again after private is a new line", async () => {
  const w = await world(["private_channel"]);
  await w.turn("public_channel", { event_id: "Ev1" });
  await w.turn("private_channel", { event_id: "Ev2" });
  // The binding waits for approval as private; public makes it ready again.
  expect((await w.turn("public_channel", { event_id: "Ev3" }))?.told).toBe(
    true,
  );
  expect((await w.lines()).map((line) => line.dedupe_key)).toEqual([
    w.key("Ev1"),
    w.key("Ev3"),
  ]);
});

test("a scheduled run keys its line by the run", async () => {
  const w = await world(["private_channel"]);
  const runId = randomUUID();
  await w.turn("public_channel", { run_id: runId });
  expect((await w.lines()).map((line) => line.dedupe_key)).toEqual([
    w.key(runId),
  ]);
});

test("no line when nothing widens, when it turns private, or when the bot left", async () => {
  const kept = await world(["private"]);
  expect((await kept.turn("public_channel", { event_id: "Ev1" }))?.told).toBe(
    false,
  );
  expect(await kept.lines()).toEqual([]);

  const narrowed = await world([], { kind: "public_channel" });
  expect(
    (await narrowed.turn("private_channel", { event_id: "Ev1" }))?.told,
  ).toBe(false);
  expect(await narrowed.lines()).toEqual([]);

  const left = await world(["private_channel"], { status: "left" });
  const changed = await left.turn("public_channel", { event_id: "Ev1" });
  expect(changed?.moves).toHaveLength(1);
  expect(changed?.told).toBe(false);
  expect(await left.lines()).toEqual([]);

  // A session that stays with the workspace is not a widening: it moves to
  // the private channel's scope, and the channel hears nothing.
  const narrowing = await world(["workspace"]);
  const turned = await narrowing.turn("private_channel", { event_id: "Ev1" });
  expect(turned?.moves).toHaveLength(1);
  expect(turned?.told).toBe(false);
  expect(await narrowing.lines()).toEqual([]);

  // The channel's live binding belongs to another agent: its channel is not
  // this agent's to tell.
  const foreign = await world(["private_channel"], { ofOtherAgent: true });
  const widened = await foreign.turn("public_channel", { event_id: "Ev1" });
  expect(widened?.moves).toHaveLength(1);
  expect(widened?.told).toBe(false);
  expect(await foreign.lines()).toEqual([]);
});

test("a move that does not commit leaves no line, and a session, a binding and its status as they were", async () => {
  const w = await world(["private_channel"]);
  const open = await world(["workspace"], { kind: "public_channel" });
  const bindings = async () =>
    (
      await client.query(
        "SELECT id, surface_kind, status FROM surface_bindings ORDER BY id",
      )
    ).rows;
  const before = await bindings();
  // Refused at commit, after the line is written.
  await client.exec(`
    CREATE FUNCTION refuse_share_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.operation = 'share_session' THEN
        RAISE EXCEPTION 'share_session receipt refused';
      END IF;
      RETURN NEW;
    END $$;
    CREATE CONSTRAINT TRIGGER refuse_share_receipt AFTER INSERT ON receipts
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION refuse_share_receipt();`);
  try {
    await expect(
      w.turn("public_channel", { event_id: "Ev1" }),
    ).rejects.toThrow();
    await expect(
      open.turn("private_channel", { event_id: "Ev1" }),
    ).rejects.toThrow();
  } finally {
    await client.exec(`
      DROP TRIGGER refuse_share_receipt ON receipts;
      DROP FUNCTION refuse_share_receipt();`);
  }
  expect(await w.scopeOf(w.sessionIds[0] as string)).toBe("private_channel");
  expect(await open.scopeOf(open.sessionIds[0] as string)).toBe("workspace");
  expect(await bindings()).toEqual(before);
  expect(await w.lines()).toEqual([]);
});
