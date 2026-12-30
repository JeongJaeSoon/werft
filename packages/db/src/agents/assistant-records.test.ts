import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionViewer } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { type WordsPlace, wordsOpenIn } from "../monitoring/words-open.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresEgressAccessRead } from "../sessions/egress-access-reads.ts";
import { createPostgresEgressDenialRead } from "../sessions/egress-denials.ts";
import { createPostgresEgressLogRead } from "../sessions/egress-log-reads.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { idOf, person } from "../testing/people.ts";
import {
  makeFixtureRelease,
  SESSION_PIN_SQL_COLUMNS,
  sessionPinSqlValues,
} from "../testing/spec-pins.ts";
import { createPostgresUsageReader } from "../usage/usage-reader.ts";

let client: PGlite;
let db: Database;
let world: Awaited<ReturnType<typeof dmTalkWorld>>;
let dm: Awaited<ReturnType<typeof world.person>>;
let owner: SessionViewer;
const agentId = randomUUID();
let ofAgent: string;
let ofAssistant: string;
const period = { since: new Date(Date.now() - 86_400_000) };

/** A session of `userId` that cost a dollar and reached and was refused `host`. */
async function reached(
  agent: { id: string; releaseId: string },
  host: string,
  title: string,
) {
  const [sessionId, attemptId] = [randomUUID(), `att_${randomUUID()}`];
  const { workspaceId } = world;
  await client.query(
    `INSERT INTO sessions (id, owner_id, workspace_id, agent_release_id, created_by_user_id, title, cost_usd, repository_mode, ${SESSION_PIN_SQL_COLUMNS})
     VALUES ($1, $2::text, $2::uuid, $3, $4, $5, 1, 'none', ${sessionPinSqlValues()})`,
    [sessionId, workspaceId, agent.releaseId, dm.userId, title],
  );
  await client.query(
    "INSERT INTO session_shares (session_id, owner_id, workspace_id, scope, revision) VALUES ($1, $2::text, $2::uuid, 'private', 0)",
    [sessionId, workspaceId],
  );
  await client.query(
    "INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation, auth_revision, state, lease_expires_at) VALUES ($1, $2, 'exe', 1, 1, 0, 'running', now())",
    [attemptId, sessionId],
  );
  const {
    rows: [turn],
  } = await client.query<{ id: number }>(
    "INSERT INTO turns (session_id, sequence, status, message, attempt_id, ended_at) VALUES ($1, 1, 'completed', '{}', $2, now()) RETURNING id",
    [sessionId, attemptId],
  );
  await client.query(
    "INSERT INTO egress_denials (id, session_id, attempt_id, turn_id, host, port) VALUES ($1, $2, $3, $4, $5, 443)",
    [randomUUID(), sessionId, attemptId, turn?.id, host],
  );
  await client.query(
    `INSERT INTO egress_accesses (id, workspace_id, agent_id, session_id, attempt_id, route, host, port, network, first_allowed_at, last_at, connections, bytes_sent, bytes_received)
     VALUES ($1, $2, $3, $4, $5, 'forward', $6, 443, 'public', now(), now(), 1, 1, 1)`,
    [randomUUID(), workspaceId, agent.id, sessionId, attemptId, host],
  );
  await client.query(
    `INSERT INTO egress_requests (id, workspace_id, agent_id, session_id, attempt_id, requester_kind, requester_id, method, host, port, path, allowed_at, identity)
     VALUES ($1, $2, $3, $4, $5, 'user', $6, 'GET', $7, 443, '/', now(), 'github_app')`,
    [
      randomUUID(),
      workspaceId,
      agent.id,
      sessionId,
      attemptId,
      dm.userId,
      host,
    ],
  );
  return sessionId;
}

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await dmTalkWorld(db, { kind: "assistant" });
  const { workspaceId } = world;
  dm = await world.person();
  await fixtureAgent(db, {
    id: agentId,
    workspaceId,
    managingTeamId: await fixtureTeam(db, workspaceId),
    slug: "other",
    name: "other",
    status: "active",
  });
  const releaseId = await makeFixtureRelease(db, { workspaceId, agentId });
  ofAgent = await reached(
    { id: agentId, releaseId },
    "agent.example.com",
    "of an agent",
  );
  ofAssistant = await reached(
    { id: world.agentId, releaseId: world.releaseId },
    "secret.example.com",
    "of the assistant",
  );
  const userId = idOf(await person(db, workspaceId, "owner"));
  owner = {
    userId,
    apiKeyId: null,
    agentIds: [agentId, world.agentId],
  };
}, 60_000);

afterAll(() => client.close());

test("the lists of addresses reached and refused name none of the assistant's", async () => {
  const { workspaceId } = world;
  const denials = createPostgresEgressDenialRead(db);
  const accesses = createPostgresEgressAccessRead(db);
  const log = createPostgresEgressLogRead(db);
  const asks = (agent?: string) => ({
    workspaceId,
    viewer: owner,
    limit: 10,
    ...(agent && { agentId: agent }),
  });
  const reads = {
    refused: (agent?: string) => denials.summaries(asks(agent)),
    reached: (agent?: string) => accesses.summaries(asks(agent)),
    "the log's refused": (agent?: string) =>
      log.list({ ...asks(agent), result: "denied" }),
    "the log's reached": (agent?: string) =>
      log.list({ ...asks(agent), result: "reached" }),
  };
  for (const [name, read] of Object.entries(reads)) {
    const all = await read();
    expect([name, all?.items.map(({ host }) => host)]).toEqual([
      name,
      ["agent.example.com"],
    ]);
    expect([name, (await read(world.agentId))?.items ?? []]).toEqual([
      name,
      [],
    ]);
  }
  const asked = await accesses.requests({
    workspaceId,
    viewer: owner,
    limit: 10,
  });
  expect(asked?.items).toEqual([]);
  expect(asked?.unseen?.map(({ host }) => host)).toEqual(["agent.example.com"]);
});

test("nor what a session's answers were refused, for anyone to ask an owner about", async () => {
  const log = createPostgresEgressLogRead(db);
  const refusals = async (sessionId: string) => {
    const lines = await log.refusalsOfSession({
      workspaceId: world.workspaceId,
      sessionId,
      agentId: await log.sessionAgent(sessionId),
      presentTeamOnly: false,
      readerId: dm.userId,
      ownOnly: false,
    });
    return lines.map(({ host }) => host);
  };
  expect(await refusals(ofAgent)).toEqual(["agent.example.com"]);
  expect(await refusals(ofAssistant)).toEqual([]);
});

test("the usage screen names a session of the assistant to its person alone", async () => {
  const usage = createPostgresUsageReader(db);
  const ownerId = world.workspaceId;
  const of = { kind: "installation" as const, narrow: { ownerId } };
  const told = async (viewer: SessionViewer) =>
    (
      await usage.usageSessions(of, { period, limit: 10, ownerId, viewer })
    ).sessions.map(({ title }) => title);
  expect(await told(owner)).toEqual([]);
  expect((await told({ ...owner, userId: dm.userId })).sort()).toEqual([
    "of an agent",
    "of the assistant",
  ]);
});

test("what each person spent on the assistant is counted under their name, with nothing of what it was for", async () => {
  const { rows } = await createPostgresUsageReader(db).usageBreakdown(
    {
      kind: "installation",
      narrow: { ownerId: world.workspaceId, agentId: world.agentId },
    },
    period,
    "user",
  );
  expect(rows.map(({ key, costUsd }) => [key, Number(costUsd)])).toEqual([
    [dm.userId, 1],
  ]);
  expect(JSON.stringify(rows)).not.toContain("of the assistant");
});

test("the cost beside each listed agent is answered for the assistant too", async () => {
  const costs = await createPostgresUsageReader(db).agentCosts(
    world.workspaceId,
    [world.agentId],
    new Date(Date.now() - 86_400_000),
  );
  expect([...costs]).toEqual([[world.agentId, 1_000_000]]);
});

test("nothing said to the assistant is handed to a monitoring tool", async () => {
  const other = await world.person();
  const { turnId } = await other.writeOnWeb("look into it");
  const asked = await dmWork(db, world).askedFor(dm, "look into it too");
  const places: WordsPlace[] = [
    { kind: "turn", id: turnId },
    { kind: "session", id: asked.sessionId },
  ];
  expect([...(await wordsOpenIn(db, places))]).toEqual([]);
});
