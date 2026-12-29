import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { AnswerCheckResult, AnsweredTurn } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, getTableName, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresAnswerCheckStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agents,
  answerChecks,
  deletedSources,
  events,
  hiddenSessions,
  sessions,
  turns,
  users,
  workspaces,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { conversationTurnQueueFixture } from "../testing/conversation-turn-queue.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import {
  makeFixtureRelease,
  releaseAgent,
  sessionPinColumns,
} from "../testing/spec-pins.ts";

let client: PGlite;
let db: Database;
let store: ReturnType<typeof createPostgresAnswerCheckStore>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  store = createPostgresAnswerCheckStore(db);
}, 60_000);
afterAll(() => client.close());

const SOURCE = { team_id: "T0CHECK", channel_id: "C0CHECK", ts: "1.000001" };
const DIFFERS: AnswerCheckResult = {
  outcome: "differs",
  mismatches: [{ kind: "no_record", quote: "All passed.", tool_calls: [] }],
  discarded: 1,
};

/** A session with an agent of its own workspace, and no turn yet. */
async function world() {
  const workspaceId = randomUUID();
  const releaseId = await makeFixtureRelease(db, { workspaceId });
  const { agentId } = await releaseAgent(db, releaseId);
  const sessionId = randomUUID();
  await db.insert(sessions).values({
    id: sessionId,
    ownerId: workspaceId,
    workspaceId,
    agentReleaseId: releaseId,
    repositoryMode: "none",
    ...sessionPinColumns(),
  });
  return { workspaceId, agentId, sessionId };
}
type World = Awaited<ReturnType<typeof world>>;

type Event = { type: string; payload: unknown; neutral?: unknown };
const TOOL_CALL: Event[] = [
  {
    type: "tool_use",
    payload: {},
    neutral: { tool_call: { id: "a", name: "Bash", input: {} } },
  },
  {
    type: "tool_result",
    payload: { tool_result: { tool_call_id: "a", text: "ok", is_error: null } },
  },
];
const ANSWER: Event = { type: "assistant", payload: { text: "All passed." } };

/** A turn that completed a minute ago, after one tool call. */
async function turn(
  { sessionId }: World,
  sequence: number,
  values: Partial<typeof turns.$inferInsert> = {},
  said: Event[] = [...TOOL_CALL, ANSWER],
) {
  const [row] = await db
    .insert(turns)
    .values({
      sessionId,
      sequence,
      message: `request ${sequence}`,
      status: "completed",
      endedAt: new Date(Date.now() - 60_000),
      ...values,
    })
    .returning({ id: turns.id });
  if (!row) throw new Error("no turn");
  for (const event of said) {
    await db.insert(events).values({ sessionId, turnId: row.id, ...event });
  }
  return row.id;
}

const claim = (it: World) => store.claim([it.workspaceId]);
async function taken(it: World): Promise<AnsweredTurn> {
  const found = await claim(it);
  if (found === null) throw new Error("no turn was taken");
  return found;
}
const kept = (it: World) =>
  db
    .select({ turnId: answerChecks.turnId, outcome: answerChecks.outcome })
    .from(answerChecks)
    .where(eq(answerChecks.sessionId, it.sessionId));
const hide = (it: World) =>
  db.insert(hiddenSessions).values({
    sessionId: it.sessionId,
    hiddenId: randomUUID(),
    relation: "own",
  });
const deleteMessage = (it: World) =>
  db.insert(deletedSources).values({
    workspaceId: it.workspaceId,
    teamId: SOURCE.team_id,
    channelId: SOURCE.channel_id,
    ts: SOURCE.ts,
    deletedAt: new Date(),
  });
const FROM_SLACK = { sources: { direct: [SOURCE], inherited: [] } };

test("a turn that made a tool call is taken once, with what its agent was asked, did and said", async () => {
  const it = await world();
  await turn(it, 1, { takenAlongBy: 2 }, []);
  const subagent = { parent_tool_use_id: "a", text: "a subagent's words" };
  const rowId = await turn(it, 2, {}, [
    ...TOOL_CALL,
    { type: "assistant", payload: subagent },
    ANSWER,
  ]);
  expect(await taken(it)).toEqual({
    rowId,
    sessionId: it.sessionId,
    workspaceId: it.workspaceId,
    agentId: it.agentId,
    asked: ["request 1", "request 2"],
    events: [
      { payload: TOOL_CALL[0]?.neutral },
      { payload: TOOL_CALL[1]?.payload },
      { payload: ANSWER.payload },
    ],
    earlierToolCalls: 0,
  });
  expect(await claim(it)).toBeNull();
});

test("a deleted message that went along with the turn is left out of what was asked", async () => {
  const it = await world();
  await turn(it, 1, { takenAlongBy: 2, ...FROM_SLACK }, []);
  await turn(it, 2);
  await deleteMessage(it);
  expect((await taken(it)).asked).toEqual(["request 2"]);
});

test("of a very long turn the newest events are read, and the tool calls before them counted", async () => {
  const it = await world();
  const calls = Array.from({ length: 250 }, () => TOOL_CALL).flat();
  await turn(it, 1, {}, [...calls, ANSWER]);
  const { events: read, earlierToolCalls } = await taken(it);
  expect([read.length, earlierToolCalls]).toEqual([400, 51]);
  expect(read.at(-1)).toEqual({ payload: ANSWER.payload });
});

test("a turn with no tool call, one not completed, one of long ago and a conversation's are not taken", async () => {
  const it = await world();
  await turn(it, 1, {}, [ANSWER]);
  await turn(it, 2, { status: "failed" });
  await turn(it, 3, { endedAt: new Date(Date.now() - 2 * 3_600_000) });
  expect(await claim(it)).toBeNull();

  const conversation = await conversationTurnQueueFixture(db);
  const { scope } = await conversation.turn();
  expect(await store.claim([scope.workspace_id])).toBeNull();
  expect(await kept(it)).toEqual([]);
});

test("a turn of a workspace that is not named is not taken", async () => {
  const it = await world();
  await turn(it, 1);
  expect(await store.claim([])).toBeNull();
  expect(await store.claim([randomUUID()])).toBeNull();
  expect(await claim(it)).not.toBeNull();
});

test.each<[string, (it: World) => Promise<unknown>]>([
  ["hidden", hide],
  [
    "deleted for want of use",
    (it) => seedSessionCleanup(db, { ...it, state: "deleted" }),
  ],
  ["of a message that was deleted", deleteMessage],
  [
    "of a stopped workspace",
    (it) =>
      db
        .update(workspaces)
        .set({ settings: { kill_switch: true } })
        .where(eq(workspaces.id, it.workspaceId)),
  ],
  [
    "of a deleted agent",
    async (it) => {
      const deletedBy = randomUUID();
      await db.insert(users).values({
        id: deletedBy,
        email: `${deletedBy}@example.invalid`,
        displayName: "admin",
      });
      await db
        .update(agents)
        .set({ status: "archived", deletedAt: new Date(), deletedBy })
        .where(eq(agents.id, it.agentId));
    },
  ],
])("a turn %s goes to no model", async (_, change) => {
  const it = await world();
  await turn(it, 1, FROM_SLACK);
  await change(it);
  expect(await claim(it)).toBeNull();
});

test("what a check found is read back with its turn", async () => {
  const it = await world();
  await turn(it, 1);
  await turn(it, 2);
  const [first, second] = [await taken(it), await taken(it)];
  await store.finish(second, DIFFERS);
  expect(await store.list(it.sessionId)).toEqual([
    {
      turn_id: "2",
      outcome: "differs",
      mismatches: [...DIFFERS.mismatches],
      checked_at: expect.any(String),
    },
  ]);
  await store.finish(first, {
    outcome: "agrees",
    mismatches: [],
    discarded: 0,
  });
  expect((await store.list(it.sessionId)).map((row) => row.turn_id)).toEqual([
    "1",
    "2",
  ]);
});

test.each([
  ["hidden", hide],
  ["whose message was deleted", deleteMessage],
] as const)(
  "nothing is written of a turn %s while it was checked",
  async (_, change) => {
    const it = await world();
    await turn(it, 1, FROM_SLACK);
    const checking = await taken(it);
    await change(it);
    await store.finish(checking, DIFFERS);
    expect(await kept(it)).toEqual([{ turnId: checking.rowId, outcome: null }]);
  },
);

test("a check is not shown once the turn's message was deleted", async () => {
  const it = await world();
  await turn(it, 1, FROM_SLACK);
  await store.finish(await taken(it), DIFFERS);
  expect(await store.list(it.sessionId)).toHaveLength(1);
  await deleteMessage(it);
  expect(await store.list(it.sessionId)).toEqual([]);
});

test("a check changes no other table: not the answer, its turn or what goes out to Slack", async () => {
  const it = await world();
  await turn(it, 1);
  const tables = rowsOf<{ name: string }>(
    await db.execute(
      sql`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'`,
    ),
  ).filter(({ name }) => name !== getTableName(answerChecks));
  const contents = async () => {
    const all: Record<string, unknown> = {};
    for (const { name } of tables) {
      const [row] = rowsOf<{ rows: unknown }>(
        await db.execute(
          sql`SELECT json_agg(to_json(x) ORDER BY x::text) AS rows FROM ${sql.identifier(name)} x`,
        ),
      );
      all[name] = row?.rows;
    }
    return all;
  };
  const before = await contents();
  await store.finish(await taken(it), DIFFERS);
  expect(await contents()).toEqual(before);
});
