import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { listAgentBudgetsQuerySchema } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createPostgresChannelMemberStore,
  createPostgresLinkedSlackAccountStore,
  createPostgresSessionShareStore,
  type Database,
  oneRead,
} from "@werft-ai/db";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  asReplica,
  type ListRows,
  listRows,
  listServices,
  SLACK_USER,
  webCaller,
} from "../testing/list-rows.ts";

// Questions asked together that differ in one thing alone each get their own
// answer, and what they read is what was asked about.

type Channel = ListRows["channels"][number];

let client: PGlite;
let db: Database;
let sent: { query: string; params: unknown[] }[] = [];
let world: ListRows;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, {
    schema,
    logger: { logQuery: (query, params) => sent.push({ query, params }) },
  }) as unknown as Database;
  world = await listRows(db, 3);
}, 60_000);

afterEach(async () => {
  await client?.close();
});

test("two requests of one session, asked by two people", async () => {
  const { workspaceId } = world;
  const people = [
    await world.person("member", false),
    await world.person("member", false),
  ];
  await world.members([world.owner, ...people]);
  const { sessionId } = world.channels[0] as Channel;
  await world.ask(world.channels[0] as Channel, 2);
  await asReplica(db, async () => {
    for (const [i, requesterId] of people.entries()) {
      await db.execute(sql`UPDATE turns SET requester_id = ${requesterId}
        WHERE session_id = ${sessionId} AND sequence = ${i + 1}`);
    }
  });
  const requests = await db
    .select({ id: schema.pendingRequests.requestId })
    .from(schema.pendingRequests)
    .where(eq(schema.pendingRequests.sessionId, sessionId))
    .orderBy(schema.pendingRequests.turnId);

  const store = createPostgresSessionShareStore(oneRead(db));
  const places = await Promise.all(
    requests.map(({ id }) => store.requestPlace(workspaceId, sessionId, id)),
  );
  expect(places.map((place) => place?.requesterUserId)).toEqual(people);

  const { pendingRequests } = listServices(db);
  for (const [i, person] of people.entries()) {
    const { items } = await pendingRequests.listAnswerable(
      webCaller(workspaceId, person, "member"),
    );
    expect(items.map(({ request }) => request.request_id)).toEqual([
      requests[i]?.id as string,
    ]);
  }
});

test("two agents, each with a budget of its own", async () => {
  const { workspaceId, owner } = world;
  const costs = [100, 20, 7];
  for (const [i, { agentId }] of world.agents.entries()) {
    const costUsd = costs[i] as number;
    await db
      .insert(schema.budgetLimits)
      .values({ workspaceId, subject: "agent", subjectId: agentId, costUsd })
      .onConflictDoUpdate({
        target: [
          schema.budgetLimits.workspaceId,
          schema.budgetLimits.subject,
          schema.budgetLimits.subjectId,
        ],
        set: { costUsd },
      });
  }
  const { items } = await listServices(db).budgets.listAgentBudgets(
    webCaller(workspaceId, owner),
    listAgentBudgetsQuerySchema.parse({ limit: 100 }),
  );
  expect(
    world.agents.map(
      ({ agentId }) =>
        items.find((item) => item.agent_id === agentId)?.limit?.cost_usd,
    ),
  ).toEqual(costs);
});

test("two sessions, one asked by a Slack guest and one by a member", async () => {
  const [guests, members] = world.channels as [Channel, Channel];
  await asReplica(db, async () => {
    for (const [place, kind] of [
      [guests, "guest"],
      [members, "member"],
    ] as const) {
      const slackUserId = SLACK_USER(randomUUID());
      await db.insert(schema.slackPeopleKinds).values({
        installationId: place.install,
        slackUserId,
        kind,
        seenAt: sql`now()`,
      });
      await db
        .update(schema.turns)
        .set({ requesterKind: "slack_user", requesterId: slackUserId })
        .where(eq(schema.turns.sessionId, place.sessionId));
    }
  });
  const store = createPostgresSessionShareStore(oneRead(db));
  expect(
    await Promise.all(
      [guests, members].map(({ sessionId }) =>
        store.guestsAlone?.(world.workspaceId, sessionId),
      ),
    ),
  ).toEqual([true, false]);
});

test("two routines of one agent, in a public channel and in a private one the reader is not in", async () => {
  const reader = await world.person("member");
  await world.members([world.owner]);
  await db.execute(sql`UPDATE surface_bindings SET surface_kind = 'public_channel'
    WHERE external_surface_id IN ('C10', 'C11')`);
  const { items } = await listServices(db).routines.list(
    webCaller(world.workspaceId, reader, "member"),
    world.agents[0]?.agentId as string,
  );
  expect(
    Object.fromEntries(
      items.map((routine) => [routine.channel_id, routine.allowed?.edit]),
    ),
  ).toEqual({ C10: true, C11: true, C12: false });
});

test("two Slack apps in channels of one id, each with members of its own", async () => {
  const installs = world.agents.slice(0, 2).map(({ install }) => install);
  await db.insert(schema.slackChannelMemberCache).values(
    installs.map((installationId, i) => ({
      installationId,
      channelId: "C0SAME",
      memberIds: [`U${i}`],
      fetchedAt: sql`now()`,
    })),
  );
  const store = createPostgresChannelMemberStore(oneRead(db));
  const lists = await Promise.all(
    installs.map((install) => store.cached(install, "C0SAME")),
  );
  expect(lists.map(({ memberIds }) => memberIds)).toEqual([["U0"], ["U1"]]);
});

type Plan = {
  "Node Type": string;
  "Relation Name"?: string;
  "Actual Rows": number;
  "Actual Loops": number;
  "Rows Removed by Filter"?: number;
  "Rows Removed by Index Recheck"?: number;
  Plans?: Plan[];
};

/** The rows of `table` that the statements `read` sends read. */
async function rowsRead(table: string, read: (db: Database) => unknown) {
  sent = [];
  await read(db);
  const statements = sent;
  const of = (plan: Plan): number =>
    (plan["Relation Name"] === table
      ? (plan["Actual Rows"] +
          (plan["Rows Removed by Filter"] ?? 0) +
          (plan["Rows Removed by Index Recheck"] ?? 0)) *
        plan["Actual Loops"]
      : 0) + (plan.Plans ?? []).reduce((sum, child) => sum + of(child), 0);
  let rows = 0;
  for (const { query, params } of statements) {
    if (!/^\s*(select|with)/i.test(query)) continue;
    const explained = await client.query<{ "QUERY PLAN": [{ Plan: Plan }] }>(
      `EXPLAIN (ANALYZE, FORMAT JSON) ${query}`,
      params,
    );
    rows += of(explained.rows[0]?.["QUERY PLAN"][0].Plan as Plan);
  }
  return rows;
}

test("where requests were asked is read from their own turns, however many the installation has", async () => {
  const { workspaceId } = world;
  const asking = world.channels[0] as Channel;
  const busy = world.channels[2] as Channel;
  for (let turn = 2; turn <= 40; turn += 1) await world.ask(asking, turn);
  const requests = await db
    .select({ id: schema.pendingRequests.requestId })
    .from(schema.pendingRequests)
    .where(eq(schema.pendingRequests.sessionId, asking.sessionId));
  const placesOf = (count: number) => async (from: Database) => {
    const store = createPostgresSessionShareStore(from);
    const places = await Promise.all(
      requests
        .slice(0, count)
        .map(({ id }) => store.requestPlace(workspaceId, asking.sessionId, id)),
    );
    expect(places.every((place) => place !== null)).toBe(true);
  };
  const reads = async () => ({
    one: await rowsRead("turns", placesOf(1)),
    together: await rowsRead("turns", (from) => placesOf(40)(oneRead(from))),
    in_a_transaction: await rowsRead("turns", (from) =>
      from.transaction((tx) => placesOf(1)(tx as unknown as Database)),
    ),
  });
  /** The busy session's turns, up to `count` of them. */
  const fill = async (count: number) => {
    await asReplica(db, () =>
      db.execute(sql`INSERT INTO turns SELECT filled.* FROM (
          SELECT to_jsonb(t) AS row FROM turns t
          WHERE t.session_id = ${busy.sessionId} AND t.sequence = 1) kept
        CROSS JOIN generate_series(
          (SELECT max(sequence) + 1 FROM turns WHERE session_id = ${busy.sessionId}),
          ${count}::bigint) n
        CROSS JOIN LATERAL jsonb_populate_record(NULL::turns, kept.row
          || jsonb_build_object('sequence', n,
            'id', nextval(pg_get_serial_sequence('turns', 'id')))) filled`),
    );
    await client.exec("VACUUM ANALYZE");
  };
  await fill(1_000);
  const few = await reads();
  await fill(20_000);
  expect(await reads()).toEqual(few);
  expect(few.one).toBeLessThan(10);
}, 60_000);

test("a person's Slack accounts are read from theirs, however many people there are", async () => {
  const { workspaceId, owner } = world;
  const other = await world.person("member");
  const accounts = async (from: Database) => {
    const store = createPostgresLinkedSlackAccountStore(oneRead(from));
    const found = await Promise.all(
      [owner, other].map((userId) => store.accountsOf(workspaceId, userId)),
    );
    expect(found.map(([account]) => account?.slackUserId)).toEqual(
      [owner, other].map(SLACK_USER),
    );
  };
  const fill = async (count: number) => {
    await asReplica(db, () =>
      db.execute(sql`INSERT INTO linked_accounts SELECT filled.* FROM (
          SELECT to_jsonb(la) AS row FROM linked_accounts la
          WHERE la.user_id = ${owner}) kept
        CROSS JOIN (SELECT gen_random_uuid() AS id
          FROM generate_series(1, ${count}::int)) made
        CROSS JOIN LATERAL jsonb_populate_record(NULL::linked_accounts, kept.row
          || jsonb_build_object('id', made.id, 'user_id', made.id,
            'external_user_id', 'U' || made.id)) filled`),
    );
    await client.exec("VACUUM ANALYZE");
  };
  await fill(1_000);
  const few = await rowsRead("linked_accounts", accounts);
  await fill(10_000);
  expect(await rowsRead("linked_accounts", accounts)).toBe(few);
}, 60_000);
