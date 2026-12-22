import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type {
  ConversationId,
  ConversationTopicId,
  ConversationTurnId,
  LookAroundSource,
  TaskProposalId,
} from "@werft-ai/contracts";
import type {
  ClaimedRoutine,
  LookAroundProposalInput,
  RoutineCreateInput,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import { taskProposals, turns, users } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import {
  type RoutineWorld,
  routineInput,
  routineWorld,
} from "../testing/routines.ts";
import { createPostgresConversationStore } from "./conversation-store.ts";
import { createPostgresLookAroundProposals } from "./look-around-proposals.ts";
import { createPostgresTaskProposalStore } from "./task-proposals.ts";

// What a look-around run's propose_task may write: one proposal row of the
// run's own agent and workspace, judged again from the call's grant alone.

let client: PGlite;
let db: Database;
let world: RoutineWorld;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await routineWorld(db);
}, 60_000);

afterEach(async () => {
  await client.close();
});

const DAY = 86_400_000;
const REPO = crypto.randomUUID();
const ISSUES: LookAroundSource = {
  id: "src-issues",
  kind: "issues",
  repositoryId: REPO,
};
const CI: LookAroundSource = { id: "src-ci", kind: "ci", repositoryId: REPO };

const startDue = ({ routine }: ClaimedRoutine) => ({
  start: routine.nextRunAt ?? Date.now(),
  skipped: null,
  nextRunAt: (routine.nextRunAt ?? Date.now()) + DAY,
});

/** A routine (look-around on the world's agent unless told) with a run at the session's first turn. */
async function routineRun(
  overrides: Partial<RoutineCreateInput> = {},
): Promise<{ routineId: string; runId: string }> {
  const store = createPostgresRoutineStore(db);
  const routine = await store.create(
    routineInput(world, {
      kind: "look_around",
      sources: [ISSUES, CI],
      ...overrides,
    }),
  );
  const claim = await store.claim(startDue, { routineId: routine.id });
  if (claim?.run == null) throw new Error("no run");
  await store.attachRunSession(claim.run.id, {
    sessionId: world.sessionId,
    sessionTokensAtStart: 0,
    turnSequence: 1,
    noticeTs: null,
  });
  return { routineId: routine.id, runId: claim.run.id };
}

async function turn(
  status: "running" | "completed",
  attemptId: string,
  requester: { kind: string; id: string },
) {
  await db
    .update(turns)
    .set({
      status,
      attemptId,
      startedAt: new Date(),
      requesterKind: requester.kind,
      requesterId: requester.id,
    })
    .where(and(eq(turns.sessionId, world.sessionId), eq(turns.sequence, 1)));
}

const store = () =>
  createPostgresLookAroundProposals(db, { openForMs: async () => DAY });

const callOf = (attemptId: string) => ({
  sessionId: world.sessionId,
  attemptId,
  requestId: crypto.randomUUID(),
});

const proposal = (
  overrides: Partial<LookAroundProposalInput> = {},
): LookAroundProposalInput => ({
  proposalId: crypto.randomUUID() as TaskProposalId,
  sourceId: ISSUES.id,
  item: { kind: "issue", number: 7 },
  changedAt: Date.now() - 60_000,
  draft: {
    goal: "fix the flaky test",
    doneWhen: "CI is green",
    repository: null,
  },
  importance: "high",
  ...overrides,
});

const rows = () =>
  db
    .select({
      id: taskProposals.id,
      workspaceId: taskProposals.workspaceId,
      agentId: taskProposals.agentId,
      sourceKind: taskProposals.sourceKind,
      routineRunId: taskProposals.routineRunId,
      targetKey: taskProposals.targetKey,
      importance: taskProposals.importance,
      turnId: taskProposals.turnId,
      topicId: taskProposals.topicId,
      conversationId: taskProposals.conversationId,
      sourceTs: taskProposals.sourceTs,
      state: taskProposals.state,
    })
    .from(taskProposals);

/** Another agent of the world's workspace. */
async function otherAgent(): Promise<string> {
  return fixtureAgent(db, {
    id: crypto.randomUUID(),
    workspaceId: world.workspaceId,
    managingTeamId: await fixtureTeam(db, world.workspaceId),
    slug: "other",
    name: "other",
  });
}

async function person(): Promise<string> {
  const [row] = await db
    .insert(users)
    .values({
      id: crypto.randomUUID(),
      email: `${crypto.randomUUID()}@x`,
      displayName: "A person",
    })
    .returning({ id: users.id });
  if (row === undefined) throw new Error("no user");
  return row.id;
}

describe("a look-around run's turn", () => {
  test("proposes one row of the session's agent and workspace, naming its run and target and no thread, and nothing else", async () => {
    const { routineId, runId } = await routineRun();
    const attemptId = crypto.randomUUID();
    await turn("running", attemptId, { kind: "routine", id: routineId });
    const call = callOf(attemptId);
    expect(await store().inLookAroundRun(call)).toBe(true);

    const opened = await store().propose(call, proposal());
    expect(opened.outcome).toBe("opened");
    expect(await rows()).toEqual([
      expect.objectContaining({
        workspaceId: world.workspaceId,
        agentId: world.agentId,
        sourceKind: "look_around",
        routineRunId: runId,
        targetKey: JSON.stringify([ISSUES.id, "number", 7]),
        importance: "high",
        turnId: null,
        topicId: null,
        conversationId: null,
        sourceTs: null,
        state: "open",
      }),
    ]);
    const [sources] = rowsOf<{ n: number }>(
      await db.execute(
        sql`SELECT count(*)::int AS n FROM task_proposal_sources`,
      ),
    );
    expect(sources?.n).toBe(0);

    // The same target, as a pull request of the same place, is open already.
    expect(
      await store().propose(
        call,
        proposal({ item: { kind: "pull_request", number: 7 } }),
      ),
    ).toEqual({ outcome: "skipped", reason: "open_proposal" });
    expect(await rows()).toHaveLength(1);
  });

  test("a place the routine does not watch, or an item no such place has, is refused and writes nothing", async () => {
    const { routineId } = await routineRun();
    const attemptId = crypto.randomUUID();
    await turn("running", attemptId, { kind: "routine", id: routineId });
    const call = callOf(attemptId);
    expect(
      await store().propose(call, proposal({ sourceId: "src-elsewhere" })),
    ).toEqual({ outcome: "refused", reason: "unknown_source" });
    expect(
      await store().propose(
        call,
        proposal({ sourceId: CI.id, item: { kind: "issue", number: 7 } }),
      ),
    ).toEqual({ outcome: "refused", reason: "item_not_of_source" });
    expect(await rows()).toEqual([]);
  });

  test("a change it reports later than now counts as now, so an early-expired proposal is not made again", async () => {
    const { routineId, runId } = await routineRun();
    const attemptId = crypto.randomUUID();
    await turn("running", attemptId, { kind: "routine", id: routineId });
    // Expired by a press before its time, so its expiry is still ahead.
    await db.insert(taskProposals).values({
      id: crypto.randomUUID() as TaskProposalId,
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      sourceKind: "look_around",
      routineRunId: runId,
      targetKey: JSON.stringify([ISSUES.id, "number", 7]) as never,
      draft: { goal: "g", doneWhen: "d", repository: null },
      state: "expired",
      openedAt: new Date(Date.now() - DAY),
      expiresAt: new Date(Date.now() + 3_600_000),
      endedAt: new Date(),
    });
    expect(
      await store().propose(
        callOf(attemptId),
        proposal({ changedAt: Date.now() + 2 * 3_600_000 }),
      ),
    ).toEqual({ outcome: "skipped", reason: "expired_without_change" });
    expect(await rows()).toHaveLength(1);
  });
});

describe("any other turn", () => {
  const refusedAndNothingWritten = async (attemptId: string) => {
    const call = callOf(attemptId);
    expect(await store().inLookAroundRun(call)).toBe(false);
    expect(await store().propose(call, proposal())).toEqual({
      outcome: "refused",
      reason: "not_look_around",
    });
    expect(await rows()).toEqual([]);
  };

  test("a task routine's run is refused", async () => {
    const { routineId } = await routineRun({ kind: "task", sources: null });
    const attemptId = crypto.randomUUID();
    await turn("running", attemptId, { kind: "routine", id: routineId });
    await refusedAndNothingWritten(attemptId);
  });

  test("a person's turn in the run's session is refused", async () => {
    await routineRun();
    const attemptId = crypto.randomUUID();
    await turn("running", attemptId, { kind: "user", id: await person() });
    await refusedAndNothingWritten(attemptId);
  });

  // The run's own session still answers what its latest run was for these.
  test.each([
    ["an API key's", "api_key", crypto.randomUUID()],
    ["a Slack bot's", "slack_bot", "B0OTHERBOT"],
  ])("%s turn in the run's session is refused", async (_name, kind, id) => {
    await routineRun();
    const attemptId = crypto.randomUUID();
    await turn("running", attemptId, { kind, id });
    await refusedAndNothingWritten(attemptId);
  });

  test("a turn another agent's look-around routine names is refused: the session's agent is the only one written for", async () => {
    const { routineId } = await routineRun({ agentId: await otherAgent() });
    const attemptId = crypto.randomUUID();
    await turn("running", attemptId, { kind: "routine", id: routineId });
    await refusedAndNothingWritten(attemptId);
  });

  test("between turns, and from another attempt than the one running the turn, it is refused", async () => {
    const { routineId } = await routineRun();
    const attemptId = crypto.randomUUID();
    await turn("completed", attemptId, { kind: "routine", id: routineId });
    await refusedAndNothingWritten(attemptId);
    await turn("running", attemptId, { kind: "routine", id: routineId });
    await refusedAndNothingWritten(crypto.randomUUID());
  });
});

/** A conversation proposal's own columns: its thread, its turn and message. */
async function conversationColumns() {
  const conversations = createPostgresConversationStore(db);
  const conversation = await conversations.findOrCreateConversation({
    kind: "channel",
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    teamId: "T1",
    channelId: "C1",
  });
  const topic = await conversations.findOrCreateThreadTopic(conversation.id, {
    teamId: "T1",
    channelId: "C1",
    threadTs: "100.000100",
  });
  const turnId = crypto.randomUUID() as ConversationTurnId;
  await db.execute(sql`
    INSERT INTO conversation_turns (id, workspace_id, agent_id,
      conversation_id, topic_id, origin, state, requester_kind, requester_id)
    VALUES (${turnId}::uuid, ${world.workspaceId}::uuid,
      ${world.agentId}::uuid, ${conversation.id}::uuid, ${topic.id}::uuid,
      'm2', 'running', 'agent', ${world.agentId})`);
  return {
    conversationId: conversation.id as ConversationId,
    topicId: topic.id as ConversationTopicId,
    turnId,
    sourceTs: "100.000100",
  };
}

describe("the row's shape by where it came from", () => {
  const insert = async (values: Partial<typeof taskProposals.$inferInsert>) => {
    await db.insert(taskProposals).values({
      id: crypto.randomUUID() as TaskProposalId,
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      draft: { goal: "g", doneWhen: "d", repository: null },
      state: "open",
      expiresAt: new Date(Date.now() + DAY),
      ...values,
    });
  };

  test("a conversation row keeps its turn, thread and message; a look-around row has none and names its run and target", async () => {
    const { runId } = await routineRun();
    // The default kind is a conversation's, which must name its turn.
    await expect(insert({})).rejects.toThrow();
    await expect(
      insert({
        sourceKind: "look_around",
        routineRunId: runId,
        targetKey: "x" as never,
        sourceTs: "1.2",
      }),
    ).rejects.toThrow();
    await expect(
      insert({ sourceKind: "look_around", routineRunId: runId }),
    ).rejects.toThrow();
    // A conversation row whole in its own columns names no run nor target.
    const conversation = await conversationColumns();
    await expect(
      insert({ ...conversation, targetKey: "x" as never }),
    ).rejects.toThrow();
    await expect(
      insert({ ...conversation, routineRunId: runId }),
    ).rejects.toThrow();
    await insert(conversation);
    await expect(
      insert({ sourceKind: "other" as never, routineRunId: runId }),
    ).rejects.toThrow();
    await insert({
      sourceKind: "look_around",
      routineRunId: runId,
      targetKey: "x" as never,
    });
    expect(await rows()).toHaveLength(2);
  });

  test("the expiry pass, which closes a thread's message, leaves a look-around row past its time alone", async () => {
    const { runId } = await routineRun();
    await insert({
      sourceKind: "look_around",
      routineRunId: runId,
      targetKey: "x" as never,
      openedAt: new Date(Date.now() - 2 * DAY),
      expiresAt: new Date(Date.now() - DAY),
    });
    expect(
      await createPostgresTaskProposalStore(db).expireDue({
        limit: 10,
        dryRun: false,
      }),
    ).toEqual({ expired: [] });
    expect((await rows())[0]?.state).toBe("open");
  });
});
