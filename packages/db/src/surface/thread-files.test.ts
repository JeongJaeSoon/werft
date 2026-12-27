import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresSessionUnitOfWork } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  FIRST_TS,
  SLACK_CHANNEL,
  SLACK_TEAM,
  slackAcceptanceStage,
  slackStart,
} from "../testing/slack-acceptance.ts";
import { createPostgresSessionFiles } from "./session-files.ts";
import { createPostgresSlackSourceMarkStore } from "./slack-source-marks.ts";
import { createPostgresThreadFiles } from "./thread-files.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(() => client.close());

const files = () => createPostgresThreadFiles(db);
const FILE = {
  id: "F7",
  name: "실적.xlsx",
  post: { ts: "1792700000.000100", slackUserId: "U0MATE" },
};

/** A session whose first turn runs, answering in the thread at FIRST_TS. */
async function running() {
  const stage = await slackAcceptanceStage(db);
  const made = await createPostgresSessionUnitOfWork(db).acceptInputAtomic(
    slackStart(stage),
  );
  if (made.outcome !== "accepted") throw new Error(made.outcome);
  const sessionId = made.response.session_id;
  const attemptId = `att-${randomUUID()}`;
  await client.exec("SET session_replication_role = replica");
  await client.query(
    `INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
       client_id, redirect_url, bot_scopes)
     SELECT gen_random_uuid(), workspace_id, 'agent', $2, 'created', app_id,
       app_id, 'https://example.invalid/slack/callback',
       '{chat:write,files:read}'
     FROM slack_installations WHERE id = $1`,
    [stage.installationId, stage.agentId],
  );
  await client.query(
    `INSERT INTO session_links (id, workspace_id, owner_id, session_id,
       installation_id, surface_binding_id, surface_ref, channel_id,
       thread_id, opened_by_ts, agent_id, release_id, report_mode)
     VALUES (gen_random_uuid(), $1::uuid, $1::uuid, $2, $3, $4, $5, $6, $7, $7,
       $8, $9, 'per_step')`,
    [
      stage.workspaceId,
      sessionId,
      stage.installationId,
      stage.bindingId,
      `${SLACK_CHANNEL}:${FIRST_TS}`,
      SLACK_CHANNEL,
      FIRST_TS,
      stage.agentId,
      stage.releaseId,
    ],
  );
  await client.query(
    `INSERT INTO attempts (id, session_id, execution_id, lease_epoch,
       execution_generation, auth_revision, state, lease_expires_at,
       checks_files)
     VALUES ($1, $2, 'exec', 0, 0, 0, 'running', now() + interval '1 hour',
       true)`,
    [attemptId, sessionId],
  );
  await client.query(
    `UPDATE turns SET status = 'running', attempt_id = $1
     WHERE session_id = $2`,
    [attemptId, sessionId],
  );
  await client.exec("SET session_replication_role = origin");
  return { ...stage, sessionId, attemptId };
}

test("a session's thread is the one it answers in, with the turn that runs", async () => {
  const at = await running();
  const thread = {
    workspaceId: at.workspaceId,
    agentId: at.agentId,
    teamId: SLACK_TEAM,
    channelId: SLACK_CHANNEL,
    threadTs: FIRST_TS,
    dm: false,
  };
  expect(await files().threadOf(at)).toEqual({ ...thread, turn: 1 });
  await client.query(
    "UPDATE turns SET status = 'completed', ended_at = now() WHERE session_id = $1",
    [at.sessionId],
  );
  expect(await files().threadOf(at)).toEqual({ ...thread, turn: null });
});

for (const [why, change] of [
  [
    "the app may not read files",
    `UPDATE slack_apps SET bot_scopes = '{chat:write}' WHERE workspace_id = $1`,
  ],
  [
    "the worker is of an image before it",
    `UPDATE attempts SET checks_files = false WHERE session_id IN
       (SELECT id FROM sessions WHERE workspace_id = $1)`,
  ],
  [
    "the app was removed",
    `UPDATE slack_installations SET status = 'revoked',
       revoked_at = now() WHERE workspace_id = $1`,
  ],
  ["it has none", `DELETE FROM session_links WHERE workspace_id = $1`],
] as const) {
  test(`[보안] a session has no thread to open files of when ${why}`, async () => {
    const at = await running();
    expect(await files().threadOf(at)).not.toBeNull();
    await client.query(change, [at.workspaceId]);
    expect(await files().threadOf(at)).toBeNull();
  });
}

test("an opened file is that session's from its turn on, until it is deleted", async () => {
  const at = await running();
  const other = await running();
  const thread = await files().threadOf(at);
  if (thread === null) throw new Error("no thread");
  expect(await files().open(at.sessionId, { ...thread, turn: 1 }, FILE)).toBe(
    true,
  );
  const session = createPostgresSessionFiles(db);
  expect(await session.upToTurn(at.sessionId, 1)).toContainEqual({
    id: "F7",
    name: "실적.xlsx",
    this_turn: true,
  });
  expect(await session.reader(at.sessionId, "F7")).toMatchObject({
    held: null,
  });
  expect(await session.reader(other.sessionId, "F7")).toBeNull();

  const marks = createPostgresSlackSourceMarkStore(db);
  await marks.markDeleted({
    workspaceId: at.workspaceId,
    teamId: SLACK_TEAM,
    channelId: SLACK_CHANNEL,
    ts: FILE.post.ts,
    at: new Date(),
  });
  expect(await session.reader(at.sessionId, "F7")).toBeNull();
  expect(await files().open(at.sessionId, { ...thread, turn: 1 }, FILE)).toBe(
    false,
  );
});
