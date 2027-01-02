import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type {
  ConversationId,
  ConversationTopicId,
  ConversationTurnId,
  LookAroundSource,
  LookAroundTargetKey,
  TaskProposalId,
} from "@werft-ai/contracts";
import {
  type ChannelRoutineCreateInput,
  type ClaimedRoutine,
  LOOK_AROUND_CHANGE_UNREAD,
  type LookAroundProposalInput,
  lookAroundPart,
  lookAroundRunInput,
  type StoredSourceSet,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import {
  routineRuns,
  sessions,
  taskProposals,
  turns,
  users,
} from "../schema.ts";
import { emptiedColumns, TURN_SKELETON } from "../sessions/cleanup-skeleton.ts";
import { rowsOf } from "../statement-rows.ts";
import { createPostgresSlackSourceMarkStore } from "../surface/slack-source-marks.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import {
  type RoutineWorld,
  RUN_READER,
  routineInput,
  routineWorld,
} from "../testing/routines.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { createPostgresConversationStore } from "./conversation-store.ts";
import { insertHiddenConversation } from "./hidden-conversation-rows.ts";
import {
  createPostgresLookAroundProposals,
  lookAroundTargetOf,
  lookAroundTaskSeen,
} from "./look-around-proposals.ts";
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

/**
 * A routine (look-around on the world's agent unless told) with a run at the
 * session's first turn, opened at its time or by a person.
 */
async function routineRun(
  overrides: Partial<ChannelRoutineCreateInput> = {},
  opened: "at its time" | "by a person" = "at its time",
): Promise<{ routineId: string; runId: string }> {
  const store = createPostgresRoutineStore(db);
  const routine = await store.create(
    routineInput(world, {
      kind: "look_around",
      sources: [ISSUES, CI],
      ...overrides,
    }),
  );
  const runId =
    opened === "at its time"
      ? (await store.claim(startDue, { routineId: routine.id }))?.run?.id
      : await runByHand(routine.id);
  if (runId === undefined) throw new Error("no run");
  await store.attachRunSession(runId, {
    sessionId: world.sessionId,
    sessionTokensAtStart: 0,
    turnSequence: 1,
    noticeTs: null,
  });
  return { routineId: routine.id, runId };
}

async function runByHand(routineId: string): Promise<string | undefined> {
  const run = await createPostgresRoutineStore(db).runNowAudited(
    world.workspaceId,
    routineId,
    { block: null, marks: [] },
    {
      principal: { ownerId: world.workspaceId },
      receiptId: crypto.randomUUID(),
      teamChangedAt: null,
    },
  );
  return typeof run === "object" && run !== null && "runId" in run
    ? run.runId
    : undefined;
}

async function turn(
  status: "queued" | "running" | "completed",
  attemptId: string | null,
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

const proposeTask = () =>
  lookAroundPart({
    store: store(),
    readTarget: async () => "open",
    readChange: async () => LOOK_AROUND_CHANGE_UNREAD,
    logger: { warn: () => {} },
  }).tools?.[0];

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
  change: { at: Date.now() - 60_000, undated: "" },
  draft: {
    goal: "fix the flaky test",
    doneWhen: "CI is green",
    repository: null,
  },
  importance: "high",
  targetState: null,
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

  // An engine asks for its tools once, as it starts: before the turn runs.
  test("the tool is listed while the run's first turn still waits, and not for a session another input opened", async () => {
    const offered = () => proposeTask()?.availableTo?.(callOf("att-new"));
    const { routineId } = await routineRun();
    await turn("queued", null, { kind: "routine", id: routineId });
    expect(await offered()).toBe(true);
    await turn("queued", null, { kind: "user", id: await person() });
    expect(await offered()).toBe(false);
    const task = await routineRun({ kind: "task", sources: null });
    await turn("queued", null, { kind: "routine", id: task.routineId });
    expect(await offered()).toBe(false);
  });

  // The model knows only what its run's words say, so every word of them is
  // tried as the place's id.
  test("opens a proposal with a value its run's own words give", async () => {
    const issues = { ...ISSUES, id: crypto.randomUUID() };
    const { routineId } = await routineRun({ sources: [issues] });
    const attemptId = crypto.randomUUID();
    await turn("running", attemptId, { kind: "routine", id: routineId });
    const routine = await createPostgresRoutineStore(db).find(
      world.workspaceId,
      routineId,
    );
    if (routine === null) throw new Error("no routine");
    const tool = proposeTask();
    const words = lookAroundRunInput(routine, []).split(/[\s:,.]+/);
    expect(words).toContain(tool?.name ?? "");
    const answers: string[] = [];
    for (const source_id of new Set(words.filter(Boolean))) {
      const { content } = (await tool?.call(
        {
          source_id,
          item: { kind: "issue", number: 7 },
          changed_at: new Date().toISOString(),
          offer: "The deploy test is flaky; may I look into it?",
          changes: false,
          goal: "fix the flaky test",
          done_when: "CI is green",
        },
        callOf(attemptId),
      )) as { content: { text: string }[] };
      answers.push(content[0]?.text ?? "");
    }
    expect(
      answers.filter((answer) => answer.startsWith("Proposed.")),
    ).toHaveLength(1);
    expect(await rows()).toHaveLength(1);
  });

  describe("a post of a channel it watches", () => {
    const POST = "1766500000.000100";
    const SUPPORT: LookAroundSource = {
      id: crypto.randomUUID(),
      kind: "channel",
      channelId: "C0SUPPORT",
    };
    const answerOf = async (
      attemptId: string,
      args: Record<string, unknown>,
    ) => {
      const { content } = (await proposeTask()?.call(
        {
          source_id: SUPPORT.id,
          item: { kind: "message", ts: POST },
          changed_at: new Date().toISOString(),
          offer: "The login page fails; may I look into it?",
          changes: false,
          goal: "find why the login page fails",
          done_when: "the cause is named",
          ...args,
        },
        callOf(attemptId),
      )) as { content: { text: string }[] };
      return content[0]?.text ?? "";
    };
    const watching = async () => {
      const { routineId } = await routineRun({ sources: [SUPPORT] });
      const attemptId = crypto.randomUUID();
      await turn("running", attemptId, { kind: "routine", id: routineId });
      const [{ team_id: teamId } = { team_id: "" }] = rowsOf<{
        team_id: string;
      }>(await db.execute(sql`SELECT team_id FROM slack_installations`));
      return { attemptId, teamId };
    };
    const slackDeleted = (teamId: string) =>
      createPostgresSlackSourceMarkStore(db).markDeleted({
        workspaceId: world.workspaceId,
        teamId,
        channelId: SUPPORT.channelId,
        ts: POST,
        at: new Date(),
      });
    /** The proposal's card as Slack took it, in the routine's channel. */
    const cardUp = async (id: TaskProposalId, teamId: string) => {
      await createPostgresConversationStore(db).findOrCreateConversation({
        kind: "channel",
        workspaceId: world.workspaceId,
        agentId: world.agentId,
        teamId,
        channelId: "C1",
      });
      await db.execute(sql`
        INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
          installation_id, kind, channel_id, thread_ts, body, dedupe_key,
          status, slack_ts)
        SELECT gen_random_uuid(), ${world.workspaceId}::uuid, a.agent_id, a.id,
          ${world.installationId}::uuid, 'look_around_proposal', 'C1', '',
          '{"text":"x"}', ${`look_around_proposal:${id}`}, 'sent',
          '100.000300'
        FROM slack_apps a WHERE a.agent_id = ${world.agentId}::uuid`);
    };
    const states = () =>
      db
        .select({
          state: taskProposals.state,
          reason: taskProposals.withdrawnReason,
        })
        .from(taskProposals);

    test("is proposed by the id and ts its run's words give, kept, and there to be started from its card", async () => {
      const { attemptId, teamId } = await watching();
      // Its run's session rests on another post of the channel as well.
      const post = (ts: string) => ({
        team_id: teamId,
        channel_id: SUPPORT.channelId,
        ts,
      });
      const other = post("1766500000.000200");
      await db
        .update(turns)
        .set({ sources: { direct: [other], inherited: [] } })
        .where(eq(turns.sessionId, world.sessionId as never));
      const words = lookAroundRunInput(
        { instructions: "look", sources: [SUPPORT] },
        [],
        [
          {
            runId: crypto.randomUUID(),
            sourceId: SUPPORT.id,
            channelId: SUPPORT.channelId,
            name: "support",
            state: "read",
            reason: null,
            attempt: 1,
            turnId: null,
            posts: 1,
            findings: [{ text: "The login page fails.", posts: [POST] }],
            createdAt: Date.now(),
            changedAt: Date.now(),
          },
        ],
      );
      const given = {
        source_id: /^- (\S+): the Slack channel/m.exec(words)?.[1],
        item: { kind: "message", ts: /\(ts ([\d.]+):/.exec(words)?.[1] },
      };
      expect(await answerOf(attemptId, given)).toStartWith("Proposed.");
      const [kept] = await rows();
      expect(kept).toMatchObject({
        sourceKind: "look_around",
        targetKey: JSON.stringify([SUPPORT.id, "message", POST]),
        state: "open",
      });
      // The same post is one item: it is not proposed twice.
      expect(await answerOf(attemptId, {})).not.toStartWith("Proposed.");
      expect(await rows()).toHaveLength(1);

      if (kept === undefined) throw new Error("no proposal");
      await cardUp(kept.id, teamId);
      expect(
        await createPostgresTaskProposalStore(db).startable({
          proposalId: kept.id,
          agentId: world.agentId,
        }),
      ).toMatchObject({
        proposalId: kept.id,
        state: "open",
        offered: "The login page fails; may I look into it?",
        draft: { goal: "find why the login page fails" },
        sources: { direct: [other, post(POST)], inherited: [] },
        sourcesOverflow: false,
        lookAround: { withdrawnReason: null },
      });
    });

    test("once its run's session is purged, a proposal whose run had sources is read as holding more than it lists, and one whose run had none as before", async () => {
      const { attemptId, teamId } = await watching();
      expect(await answerOf(attemptId, {})).toStartWith("Proposed.");
      const [kept] = await rows();
      if (kept === undefined) throw new Error("no proposal");
      await cardUp(kept.id, teamId);
      const post = { team_id: teamId, channel_id: SUPPORT.channelId, ts: POST };
      const purgedFrom = async (sources: StoredSourceSet | null) => {
        await db
          .update(turns)
          .set({ sources })
          .where(eq(turns.sessionId, world.sessionId as never));
        await db.execute(sql`
          UPDATE turns SET ${emptiedColumns(TURN_SKELETON)}
          WHERE session_id = ${world.sessionId}::uuid`);
        return createPostgresTaskProposalStore(db).startable({
          proposalId: kept.id,
          agentId: world.agentId,
        });
      };
      expect(await purgedFrom(null)).toMatchObject({
        sources: { direct: [post], inherited: [] },
        sourcesOverflow: false,
        lookAround: { runPurged: false },
      });
      await seedSessionCleanup(db, {
        sessionId: world.sessionId,
        workspaceId: world.workspaceId,
        state: "purged",
      });
      expect(await purgedFrom({ direct: [post], inherited: [] })).toMatchObject(
        {
          sources: { direct: [post], inherited: [], overflow: true },
          sourcesOverflow: true,
          lookAround: { runPurged: true },
        },
      );
    });

    test("is refused once Slack deleted it, and one deleted later takes its proposal back", async () => {
      const { attemptId, teamId } = await watching();
      expect(await answerOf(attemptId, {})).toStartWith("Proposed.");
      await slackDeleted(teamId);
      await createPostgresTaskProposalStore(db).withdrawOfSource({
        workspaceId: world.workspaceId,
        teamId,
        channelId: SUPPORT.channelId,
        ts: POST,
      });
      expect(await states()).toEqual([
        { state: "withdrawn", reason: "target_gone" },
      ]);
      expect(await answerOf(attemptId, {})).toContain("was deleted since");
      expect(await states()).toHaveLength(1);
      // Another post of the channel is there still.
      expect(
        await answerOf(attemptId, {
          item: { kind: "message", ts: "1766500000.000200" },
        }),
      ).toStartWith("Proposed.");
    });

    test("is refused in the same words once an owner hid its thread", async () => {
      const { attemptId, teamId } = await watching();
      await insertHiddenConversation(db, {
        id: crypto.randomUUID(),
        workspaceId: world.workspaceId,
        sessionId: null,
        topicId: crypto.randomUUID(),
        thread: { teamId, channelId: SUPPORT.channelId, threadTs: POST },
        reason: "mistake",
        userId: null,
        saw: false,
        at: new Date(),
      });
      expect(await answerOf(attemptId, {})).toContain("was deleted since");
      expect(await states()).toEqual([]);
    });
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

  test.each(["at its time", "by a person"] as const)(
    "a change it reports later than now counts as now, so a run opened %s does not make an early-expired proposal again",
    async (opened) => {
      const { routineId, runId } = await routineRun({}, opened);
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
          proposal({
            change: { at: Date.now() + 2 * 3_600_000, undated: "" },
          }),
        ),
      ).toEqual({ outcome: "skipped", reason: "expired_without_change" });
      expect(await rows()).toHaveLength(1);
    },
  );
});

describe("any other turn", () => {
  const refusedAndNothingWritten = async (attemptId: string) => {
    const call = callOf(attemptId);
    expect(await store().lookAroundRun(call)).toBeNull();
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

  // The tool stays listed in a session a run opened, so only the refusal of
  // the running turn keeps a person's words from writing a proposal there.
  test("a person's later turn in a session a look-around run opened is refused, though the tool is listed", async () => {
    const { routineId } = await routineRun();
    await turn("completed", crypto.randomUUID(), {
      kind: "routine",
      id: routineId,
    });
    const [first] = await db
      .select()
      .from(turns)
      .where(and(eq(turns.sessionId, world.sessionId), eq(turns.sequence, 1)));
    if (first === undefined) throw new Error("no turn");
    const { id: _id, ...copied } = first;
    const attemptId = crypto.randomUUID();
    await db.insert(turns).values({
      ...copied,
      sequence: 2,
      status: "running",
      attemptId,
      requesterKind: "user",
      requesterId: await person(),
    });
    expect(await proposeTask()?.availableTo?.(callOf(attemptId))).toBe(true);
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
async function conversationColumns(threadTs = "100.000100") {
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
    threadTs,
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
    sourceTs: threadTs,
  };
}

describe("a proposal of the agent's about the same thing, open in the channel", () => {
  const issue = { sourceId: "", item: { kind: "issue", number: 7 } as const };
  /** Another routine of the agent's, on the same issues under its own id. */
  const lookAround = async (
    overrides: Partial<ChannelRoutineCreateInput> = {},
    input: Partial<LookAroundProposalInput> = {},
  ) => {
    const id = crypto.randomUUID();
    const { routineId } = await routineRun({
      sources: [{ id, kind: "issues", repositoryId: REPO }],
      ...overrides,
    });
    const attemptId = crypto.randomUUID();
    await turn("running", attemptId, { kind: "routine", id: routineId });
    const outcome = await store().propose(
      callOf(attemptId),
      proposal({ ...issue, sourceId: id, ...input }),
    );
    // The next routine's run is of the same session's turn.
    await db.update(routineRuns).set({ sessionId: null });
    return outcome;
  };
  const inThread = async (
    goal: string,
    { at = "100.000100", repository = REPO as string | null } = {},
  ) => {
    const columns = await conversationColumns(at);
    const { turnId, topicId, conversationId, sourceTs } = columns;
    const proposalId = crypto.randomUUID() as TaskProposalId;
    const outcome = await createPostgresTaskProposalStore(db).openAtomic({
      proposalId,
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      conversationId,
      topicId,
      turnId,
      sourceTs,
      draft: { goal, doneWhen: "d", repository },
      openForMs: DAY,
      skip: () => null,
    });
    return { outcome, topicId };
  };
  const already = { outcome: "skipped", reason: "open_proposal" } as const;
  const opened = expect.objectContaining({ outcome: "opened" });

  test("keeps another routine from proposing it, until it ends", async () => {
    expect(await lookAround()).toEqual(opened);
    expect(await lookAround()).toEqual(already);
    expect(
      await lookAround({}, { item: { kind: "issue", number: 8 } }),
    ).toEqual(opened);
    await db
      .update(taskProposals)
      .set({ state: "withdrawn", endedAt: new Date() });
    expect(await lookAround()).toEqual(opened);
  });

  test("is not told of from another channel", async () => {
    expect(await lookAround({ channelId: "C2" })).toEqual(opened);
    expect(await lookAround()).toEqual(opened);
  });

  test("[보안] of a routine told of a package update, is told of in the agent's home channel alone", async () => {
    await db.execute(sql`
      INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
        installation_id, external_surface_id, surface_kind, mode, home,
        ceiling_actions, ceiling_disclosure)
      VALUES (gen_random_uuid(), ${world.workspaceId}, ${world.agentId},
        'slack', ${world.installationId}, 'C0HOME', 'public_channel', 'on',
        true, '{}', 'summary')`);
    expect(await lookAround()).toEqual(opened);
    await db.update(schema.routines).set({
      toldUpdates: [
        { work_id: crypto.randomUUID(), channel_ids: [], told_words: true },
      ],
    });
    expect(await lookAround({ channelId: "C0HOME" })).toEqual(already);
    expect(await lookAround()).toEqual(opened);
  });

  test("made in a thread, keeps a look-around from proposing it", async () => {
    expect((await inThread("Fix #7")).outcome).toEqual(opened);
    expect(await lookAround()).toEqual(already);
    expect(
      await lookAround({}, { item: { kind: "issue", number: 8 } }),
    ).toEqual(opened);
  });

  test("made by a look-around or in another thread, keeps a thread from proposing it", async () => {
    expect(await lookAround()).toEqual(opened);
    expect((await inThread("Fix #7")).outcome).toEqual(already);
    expect((await inThread("Fix #8")).outcome).toEqual(opened);
    const later = { at: "200.000100" };
    expect((await inThread("Fix #8", later)).outcome).toEqual(already);
    expect(
      (await inThread("Fix #8", { ...later, repository: "docs" })).outcome,
    ).toEqual(opened);
  });

  test("[보안] is not told of once an owner hid its thread, or one a look-around read it from", async () => {
    const hide = (
      topicId: string,
      thread: Parameters<typeof insertHiddenConversation>[1]["thread"],
    ) =>
      insertHiddenConversation(db, {
        id: crypto.randomUUID(),
        workspaceId: world.workspaceId,
        sessionId: null,
        topicId,
        thread,
        reason: "mistake",
        userId: null,
        saw: false,
        at: new Date(),
      });
    await hide((await inThread("Fix #7")).topicId, null);
    expect(await lookAround()).toEqual(opened);
    const place = { teamId: "T1", channelId: "C1" };
    await db.execute(sql`
      INSERT INTO task_proposal_sources
        (proposal_id, workspace_id, team_id, channel_id, ts)
      SELECT id, workspace_id, ${place.teamId}, ${place.channelId}, '300.000100'
      FROM task_proposals WHERE source_kind = 'look_around'`);
    expect(await lookAround()).toEqual(already);
    await hide(crypto.randomUUID(), { ...place, threadTs: "300.000100" });
    expect(await lookAround()).toEqual(opened);
  });
});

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

  test("the expiry pass closes a look-around row past its time, naming its run for the ignored count", async () => {
    const { runId } = await routineRun();
    await insert({
      sourceKind: "look_around",
      routineRunId: runId,
      targetKey: "x" as never,
      openedAt: new Date(Date.now() - 2 * DAY),
      expiresAt: new Date(Date.now() - DAY),
    });
    const { expired } = await createPostgresTaskProposalStore(db).expireDue({
      limit: 10,
      dryRun: false,
    });
    expect(expired).toEqual([
      expect.objectContaining({ routineRunId: runId, turnId: null }),
    ]);
    expect((await rows())[0]?.state).toBe("expired");
  });
});

describe("a look-around proposal's target, read again", () => {
  const target = (n: number) =>
    JSON.stringify([ISSUES.id, "number", n]) as LookAroundTargetKey;
  /** A run of another look-around routine of the world's agent. */
  const otherRun = async () => {
    const store = createPostgresRoutineStore(db);
    const routine = await store.create(
      routineInput(world, { kind: "look_around", sources: [ISSUES] }),
    );
    const claim = await store.claim(startDue, { routineId: routine.id });
    if (claim?.run == null) throw new Error("no run");
    return { routineId: routine.id, runId: claim.run.id };
  };
  const insert = async (
    runId: string,
    n: number,
    values: Partial<typeof taskProposals.$inferInsert> = {},
  ) => {
    const id = crypto.randomUUID() as TaskProposalId;
    await db.insert(taskProposals).values({
      id,
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      sourceKind: "look_around",
      routineRunId: runId,
      targetKey: target(n) as never,
      draft: { goal: "g", doneWhen: "d", repository: null },
      state: "open",
      expiresAt: new Date(Date.now() + DAY),
      ...values,
    });
    return id;
  };
  const stateOf = async (id: string) =>
    (await rows()).find((row) => row.id === id)?.state;

  test("a proposal keeps its target's state as read when proposed, and the run names its routine and places", async () => {
    const { routineId, runId } = await routineRun();
    const attemptId = crypto.randomUUID();
    await turn("running", attemptId, { kind: "routine", id: routineId });
    const call = callOf(attemptId);
    expect(await store().lookAroundRun(call)).toMatchObject({
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      routineId,
      sources: [ISSUES, CI],
    });
    await store().propose(call, proposal({ targetState: "closed" }));
    const [row] = rowsOf<{ target_state: string | null }>(
      await db.execute(sql`SELECT target_state FROM task_proposals`),
    );
    expect(row?.target_state).toBe("closed");
    // Only a look-around row may hold one, and only open or closed.
    const conversation = await conversationColumns();
    await expect(
      db
        .insert(taskProposals)
        .values({
          id: crypto.randomUUID() as TaskProposalId,
          workspaceId: world.workspaceId,
          agentId: world.agentId,
          draft: { goal: "g", doneWhen: "d", repository: null },
          state: "open",
          expiresAt: new Date(Date.now() + DAY),
          ...conversation,
          targetState: "open",
        })
        .execute(),
    ).rejects.toThrow();
    await expect(
      insert(runId, 9, { targetState: "merged" as never }),
    ).rejects.toThrow();
  });

  test("one withdrawn for its target does not hold back a new proposal of that target", async () => {
    const { routineId, runId } = await routineRun();
    const old = await insert(runId, 7);
    expect(
      await store().withdrawForTarget(
        { workspaceId: world.workspaceId, routineId },
        { proposalId: old, reason: "target_closed" },
      ),
    ).toBe(true);
    const attemptId = crypto.randomUUID();
    await turn("running", attemptId, { kind: "routine", id: routineId });
    expect((await store().propose(callOf(attemptId), proposal())).outcome).toBe(
      "opened",
    );
  });

  test("one a person started holds back a new proposal of that target while its task is open, whatever changes, and once it closed until a change after the start", async () => {
    const { routineId, runId } = await routineRun();
    const startedAt = Date.now() - 3_600_000;
    const { sessionId } = await newPartitionedSession(db, "started-task");
    await insert(runId, 7, {
      state: "started",
      startedByUserId: await person(),
      startedAt: new Date(startedAt),
      startedSessionId: sessionId,
    });
    const attemptId = crypto.randomUUID();
    await turn("running", attemptId, { kind: "routine", id: routineId });
    const again = (at: number) =>
      store().propose(
        callOf(attemptId),
        proposal({ change: { at, undated: "" } }),
      );
    expect(await again(startedAt + 1)).toEqual({
      outcome: "skipped",
      reason: "open_work",
    });
    await db
      .update(sessions)
      .set({ admissionState: "closed" })
      .where(eq(sessions.id, sessionId));
    expect(await again(startedAt - 1)).toEqual({
      outcome: "skipped",
      reason: "started_without_change",
    });
    expect((await again(startedAt + 1)).outcome).toBe("opened");
  });

  test("one ignored with a change of no certain time is proposed again once that change is another, and not while it is the same", async () => {
    const { routineId } = await routineRun();
    const attemptId = crypto.randomUUID();
    await turn("running", attemptId, { kind: "routine", id: routineId });
    const propose = (undated: string) =>
      store().propose(
        callOf(attemptId),
        proposal({ change: { at: 0, undated } }),
      );
    const ignore = () =>
      db
        .update(taskProposals)
        .set({
          state: "expired",
          openedAt: new Date(Date.now() - DAY),
          expiresAt: new Date(Date.now() - 60_000),
          endedAt: new Date(),
        })
        .where(eq(taskProposals.state, "open"));
    const same = {
      outcome: "skipped",
      reason: "expired_without_change",
    } as const;
    expect((await propose("one")).outcome).toBe("opened");
    await ignore();
    expect(await propose("one")).toEqual(same);
    expect((await propose("two")).outcome).toBe("opened");
    // One ignored before the mark was kept says nothing of it.
    await ignore();
    await db.update(taskProposals).set({ undatedChanges: null });
    expect((await propose("two")).outcome).toBe("opened");
  });

  test("one proposed before whose change could not be read is left to the next run, which opens whatever its marks; a first one is proposed", async () => {
    const { routineId, runId } = await routineRun();
    const marks = [{ sourceId: ISSUES.id, mark: "same" }];
    await db
      .update(routineRuns)
      .set({ marks, placeReads: [] })
      .where(eq(routineRuns.id, runId));
    await insert(runId, 7, {
      state: "expired",
      openedAt: new Date(Date.now() - DAY),
      expiresAt: new Date(Date.now() - 60_000),
      endedAt: new Date(),
    });
    const attemptId = crypto.randomUUID();
    await turn("running", attemptId, { kind: "routine", id: routineId });
    const propose = (number: number) =>
      store().propose(
        callOf(attemptId),
        proposal({
          item: { kind: "issue", number },
          change: LOOK_AROUND_CHANGE_UNREAD,
        }),
      );
    expect((await propose(8)).outcome).toBe("opened");
    const runs = createPostgresRoutineStore(db);
    const unread = async () =>
      (await runs.runPage(routineId, { viewer: RUN_READER, size: 1 })).runs[0]
        ?.proposals.unread;
    expect(await unread()).toBe(0);
    // Asked twice in one run, it is one target.
    for (let i = 0; i < 2; i += 1) {
      expect(await propose(7)).toEqual({
        outcome: "skipped",
        reason: "change_unread",
      });
    }
    expect(await unread()).toBe(1);
    await runs.finishRun(runId, "ended");
    expect(await runs.lastMarks(routineId)).toBeNull();
    await db
      .update(routineRuns)
      .set({ unreadTargets: [] })
      .where(eq(routineRuns.id, runId));
    expect(await runs.lastMarks(routineId)).toEqual(marks);
  });

  test("one pressed whose task never opened does not hold back a new proposal of that target", async () => {
    const { routineId, runId } = await routineRun();
    await insert(runId, 7, {
      state: "started",
      startedByUserId: await person(),
      startedAt: new Date(),
    });
    const attemptId = crypto.randomUUID();
    await turn("running", attemptId, { kind: "routine", id: routineId });
    expect((await store().propose(callOf(attemptId), proposal())).outcome).toBe(
      "opened",
    );
  });

  test("a call looks at a few of its routine's other open proposals, the longest unlooked-at first, and the next call at the rest", async () => {
    const { routineId, runId } = await routineRun();
    const routine = { workspaceId: world.workspaceId, routineId };
    const hour = 3_600_000;
    const a = await insert(runId, 1, {
      openedAt: new Date(Date.now() - 3 * hour),
      targetState: "open",
    });
    const b = await insert(runId, 2, {
      openedAt: new Date(Date.now() - 2 * hour),
    });
    const c = await insert(runId, 3, { openedAt: new Date(Date.now() - hour) });
    const self = await insert(runId, 4);
    await insert(runId, 5, { state: "expired", endedAt: new Date() });
    // Another routine's proposal of the same target, and another workspace's
    // ask, are not this routine's.
    const other = await otherRun();
    await insert(other.runId, 1);

    const first = await store().targetsDue(routine, { limit: 2, except: self });
    expect(first).toEqual([
      { proposalId: a, target: target(1), proposedState: "open" },
      { proposalId: b, target: target(2), proposedState: null },
    ]);
    const second = await store().targetsDue(routine, {
      limit: 2,
      except: self,
    });
    expect(second.map((d) => d.proposalId)).toEqual([c, a]);
    expect(
      await store().targetsDue(
        { workspaceId: crypto.randomUUID(), routineId },
        { limit: 5, except: self },
      ),
    ).toEqual([]);
  });

  test("a withdrawal for a target takes only an open proposal of that routine, in that workspace", async () => {
    const { routineId, runId } = await routineRun();
    const routine = { workspaceId: world.workspaceId, routineId };
    const open = await insert(runId, 1);
    const started = await insert(runId, 2, {
      state: "started",
      startedAt: new Date(),
      startedByUserId: await person(),
    });
    const other = await otherRun();
    const theirs = await insert(other.runId, 1);
    const take = (proposalId: TaskProposalId, on = routine) =>
      store().withdrawForTarget(on, { proposalId, reason: "target_gone" });

    expect(await take(theirs)).toBe(false);
    expect(
      await take(open, { workspaceId: crypto.randomUUID(), routineId }),
    ).toBe(false);
    expect(await take(started)).toBe(false);
    expect(await take(open)).toBe(true);
    expect(await take(open)).toBe(false);
    expect([
      await stateOf(open),
      await stateOf(started),
      await stateOf(theirs),
    ]).toEqual(["withdrawn", "started", "open"]);
    const [why] = rowsOf<{ withdrawn_reason: string }>(
      await db.execute(
        sql`SELECT withdrawn_reason FROM task_proposals WHERE id = ${open}::uuid`,
      ),
    );
    expect(why?.withdrawn_reason).toBe("target_gone");
  });

  test("a press withdraws only the agent's own open look-around proposal, once", async () => {
    const { runId } = await routineRun();
    const id = await insert(runId, 1);
    const proposals = createPostgresTaskProposalStore(db);
    const press = (agentId: string) =>
      proposals.withdrawForTarget({
        proposalId: id,
        agentId,
        reason: "target_closed",
      });
    expect(await press(await otherAgent())).toBe(false);
    expect(await press(world.agentId)).toBe(true);
    expect(await press(world.agentId)).toBe(false);
  });

  test("a press reads its target with the routine's places now and its state when proposed; another agent's reads none", async () => {
    const { runId } = await routineRun();
    const id = await insert(runId, 3, { targetState: "open" });
    expect(
      await lookAroundTargetOf(db, { proposalId: id, agentId: world.agentId }),
    ).toEqual({
      scope: {
        workspaceId: world.workspaceId,
        agentId: world.agentId,
        sources: [ISSUES, CI],
      },
      target: target(3),
      proposedState: "open",
    });
    expect(
      await lookAroundTargetOf(db, {
        proposalId: id,
        agentId: await otherAgent(),
      }),
    ).toBeNull();
  });

  test("a past task is one of the agent's sessions in its workspace", async () => {
    const seen = (workspaceId: string, agentId: string) =>
      lookAroundTaskSeen(db, workspaceId, agentId, world.sessionId);
    expect(await seen(world.workspaceId, world.agentId)).toBe(true);
    expect(await seen(crypto.randomUUID(), world.agentId)).toBe(false);
    expect(await seen(world.workspaceId, await otherAgent())).toBe(false);
    expect(
      await lookAroundTaskSeen(
        db,
        world.workspaceId,
        world.agentId,
        crypto.randomUUID(),
      ),
    ).toBe(false);
  });
});
