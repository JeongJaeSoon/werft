import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationId,
  type ConversationJudgmentId,
  type ConversationTopicId,
  type ConversationTurnId,
  conversationCallKeySchema,
  conversationIdSchema,
  conversationTurnIdSchema,
  parseSessionId,
  SLACK_NOTICE_MESSAGES,
  type SlackNoticeMessage,
  type TaskProposalId,
} from "@werft-ai/contracts";
import {
  ANSWER_RESUME_MS,
  type Caller,
  conversationCallReserve,
  createM1JudgmentRunner,
  hashConversationCallToken,
  type M1Judge,
  type M1Spoken,
  type M1Subject,
  PERSON_TURN_TAKE_MS,
  SecretKey,
  SURFACE_ROW_ERROR_CODE,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresAgentEmergencyStopStore } from "../agents/agent-emergency-stop.ts";
import { createPostgresWorkspaceEmergencyStopStore } from "../agents/workspace-emergency-stop.ts";
import { createPostgresConversationCalls } from "../conversations/conversation-call-store.ts";
import { createPostgresConversationReadToolStore } from "../conversations/conversation-read-tools.ts";
import { createPostgresConversationStore } from "../conversations/conversation-store.ts";
import { createPostgresConversationTurnQueue } from "../conversations/conversation-turn-queue.ts";
import { markWorkLate } from "../conversations/conversation-turns.ts";
import { createPostgresJudgmentBatchStore } from "../conversations/judgment-batches.ts";
import {
  holdBufferedInput,
  purgeJudgmentBuffer,
} from "../conversations/judgment-buffer.ts";
import { createPostgresTaskProposalStore } from "../conversations/task-proposals.ts";
import { saveBudgetLimit } from "../limits/budget-accounts.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import { memberTeams } from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { idOf, person } from "../testing/people.ts";
import { routineInput } from "../testing/routines.ts";
import {
  RELEASE_SPEC_SQL_COLUMNS,
  releaseSpecSqlValues,
} from "../testing/spec-pins.ts";
import { readPlatformMetrics } from "../usage/metrics-reader.ts";
import { ANSWER_START_MS } from "./answer-resumes.ts";
import { createPostgresBoundReplyStore } from "./bound-replies.ts";
import { createPostgresConversationHiding } from "./conversation-hiding.ts";
import { createPostgresConversationProposals } from "./conversation-proposals.ts";
import {
  conversationReplyDedupeKey,
  createPostgresConversationReplies,
} from "./conversation-replies.ts";
import { createPostgresConversationRoutes } from "./conversation-routes.ts";
import { createPostgresConversationTasks } from "./conversation-tasks.ts";
import { createPostgresJudgmentAnswers } from "./judgment-answers.ts";
import {
  createPostgresLookAroundPosts,
  lookAroundPostKey,
} from "./look-around-posts.ts";
import { createPostgresM1JudgmentStore } from "./m1-judgments.ts";
import { createPostgresConversationRoutineProposals } from "./routine-proposals.ts";
import { slackSessionInputParticipation } from "./session-input-participation.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import { createPostgresSlackSourceMarkStore } from "./slack-source-marks.ts";
import { createPostgresSurfaceBindingStore } from "./surface-bindings.ts";
import { createPostgresUnsureAnswerStore } from "./unsure-answers.ts";

const TEAM = "T0RESUME";
const CHANNEL = "C0RESUME";
const RELEASE = "rel-resume";
const SEC = 1_000;
const MIN = 60 * SEC;
const LIMITS = {
  model: "claude-haiku-4-5",
  maxTokens: 256,
  maxRequestBytes: 4_096,
};

let client: PGlite;
let db: Database;
let workspaceId: string;
let agentId: string;
let conversationId: ConversationId;
let topicId: ConversationTopicId;
let threadTs: string;
let installationId: string;
let slackAppId: string;
let bindingId: string;

const slackTs = (ms: number) =>
  `${Math.floor(ms / SEC)}.${String((ms % SEC) * 1_000).padStart(6, "0")}`;

beforeEach(async () => {
  client = await migratedPGlite();
  // Only the rows these paths read; foreign keys are not what is under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  workspaceId = randomUUID();
  agentId = randomUUID();
  const teamId = randomUUID();
  await db
    .insert(memberTeams)
    .values({ id: teamId, workspaceId, name: "team" });
  await fixtureAgent(db, {
    id: agentId,
    workspaceId,
    managingTeamId: teamId,
    slug: "agent",
    name: "agent",
    conversationRollout: "on",
  });
  await client.query(
    "UPDATE agents SET status = 'active', active_release_id = $2, activation_revision = 1 WHERE id = $1",
    [agentId, RELEASE],
  );
  await client.query(
    `INSERT INTO agent_releases (id, agent_id, version_id, card_sha256,
       repository_id, runtime_config_snapshot, effective_tools, policy_pins,
       ${RELEASE_SPEC_SQL_COLUMNS})
     VALUES ($1, $2, $3, $4, 'sample-app', '{}', '{}', '{}', ${releaseSpecSqlValues()})`,
    [RELEASE, agentId, randomUUID(), "a".repeat(64)],
  );
  await saveBudgetLimit(
    db,
    workspaceId,
    { kind: "agent", agentId },
    { costUsd: conversationCallReserve(LIMITS).costUsd * 100 },
  );
  installationId = randomUUID();
  slackAppId = randomUUID();
  bindingId = randomUUID();
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id, bot_user_id) VALUES ($1, $2, 'A0RESUME', $3, 'UBOT')",
    [installationId, workspaceId, TEAM],
  );
  await client.query(
    "INSERT INTO slack_apps (id, workspace_id, kind, state, redirect_url, app_id, client_id, agent_id) VALUES ($1, $2, 'agent', 'created', 'https://console.example/slack', 'A0RESUME', 'client', $3)",
    [slackAppId, workspaceId, agentId],
  );
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
      installation_id, external_surface_id, surface_kind, mode, listen,
      ceiling_actions, ceiling_disclosure, status, external_shared_at)
     VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'on', 'free',
      '{}', 'full', 'ready', now())`,
    [bindingId, workspaceId, agentId, installationId, CHANNEL],
  );
  const conversations = createPostgresConversationStore(db);
  conversationId = conversationIdSchema.parse(
    (
      await conversations.findOrCreateConversation({
        kind: "channel",
        workspaceId,
        agentId,
        teamId: TEAM,
        channelId: CHANNEL,
      })
    ).id,
  );
  threadTs = slackTs(Date.now() - 60 * MIN);
  topicId = await topicOf(threadTs);
}, 60_000);

afterEach(async () => {
  await client.close();
});

const topicOf = async (ts: string) =>
  (
    await createPostgresConversationStore(db).findOrCreateThreadTopic(
      conversationId,
      { teamId: TEAM, channelId: CHANNEL, threadTs: ts },
    )
  ).id as ConversationTopicId;

/** A person's unmentioned post, held: a reply of the thread, or overheard. */
async function posted(
  body: string,
  options: { overheard?: boolean; at?: number } = {},
): Promise<string> {
  const ts = slackTs(options.at ?? Date.now());
  const topic = options.overheard === true ? await topicOf(ts) : topicId;
  const held = await db.transaction((tx) =>
    holdBufferedInput(
      tx,
      { workspaceId, agentId, teamId: TEAM },
      {
        topicId: topic,
        channelId: CHANNEL,
        ts,
        buffered: { body, slackUserId: "U0PERSON" },
        ...(options.overheard === true
          ? {}
          : { judgment: "m1_engaged" as const }),
      },
    ),
  );
  expect(held.outcome).toBe("held");
  return ts;
}

/** The thread's first message mentioned the agent, and a session took it. */
const agentCalledInThread = () =>
  client.query(
    "INSERT INTO conversation_engagements (workspace_id, agent_id, team_id, channel_id, ts, kind, session_id) VALUES ($1, $2, $3, $4, $5, 'mention', $6)",
    [workspaceId, agentId, TEAM, CHANNEL, threadTs, randomUUID()],
  );

/** `unread`: no answer of the model could be read. */
type Verdict = "speak" | "quiet" | "start" | "unread";

/**
 * The runner over the real stores. Its judge speaks (or as `verdicts` say) to
 * the newest post it reads; its speaker writes and queues the turn as the
 * api's does, unless `die` says where its server goes down. `ahead` moves the
 * clock what is due is read by.
 */
function serverOf(
  options: {
    die?: "before_turn" | "before_queue";
    proposal?: TaskProposalId;
  } = {},
) {
  const store = createPostgresM1JudgmentStore(db);
  const batches = createPostgresJudgmentBatchStore(db);
  const secret = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");
  const queue = createPostgresConversationTurnQueue(db, secret);
  const read: string[][] = [];
  const turns: { turnId: ConversationTurnId; body: string }[] = [];
  const started: string[] = [];
  const server = {
    ahead: 0,
    die: options.die,
    /** What happens while its judge's call is out. */
    judging: undefined as (() => Promise<void>) | undefined,
    verdicts: [] as Verdict[],
    read,
    turns,
    started,
    async pass() {
      await createM1JudgmentRunner({
        batches: {
          ...batches,
          closeNext: (line) => batches.closeNext({ ...line, now: at() }),
        },
        store: {
          ...store,
          resumeAnswers: () => store.resumeAnswers({ now: at() }),
        },
        judge,
        speaker: { speak },
        proposals: {
          async start(reply) {
            if (server.die !== undefined) throw new Error("the server died");
            const result = await createPostgresTaskProposalStore(
              db,
            ).startAtomic({
              proposalId: reply.proposalId,
              agentId,
              starter: randomUUID(),
              replyTs: reply.reply.ts,
            } as never);
            started.push(result.outcome);
            return "started";
          },
          recordStart: async () => {
            throw new Error("the server died");
          },
        },
        logger: { info: () => {}, warn: () => {} },
      }).runOnce();
    },
  };
  const at = () => new Date(Date.now() + server.ahead);
  const judge: M1Judge = {
    namingBots: async () => null,
    judge: async (subject: M1Subject) => {
      read.push(subject.posts.map((post) => post.body));
      await server.judging?.();
      const verdict = server.verdicts.shift() ?? "speak";
      const target = subject.posts.at(-1);
      return {
        record: {
          verdict:
            verdict === "quiet"
              ? {
                  outcome: "judged",
                  decision: "quiet",
                  reason: "human_conversation",
                }
              : verdict === "unread"
                ? { outcome: "failed", decision: "quiet", reason: "malformed" }
                : {
                    outcome: "judged",
                    decision: "speak",
                    reason: "needs_agent",
                  },
          refs: subject.posts.map((post) => post.ts),
          sources: { keys: [], overflow: false },
          releaseId: null,
          callKey: conversationCallKeySchema.parse(`${subject.key}:m1`),
          attempts: 1,
          summary: null,
          target:
            verdict === "quiet" || verdict === "unread"
              ? null
              : (target?.ts ?? null),
          ...(verdict === "start"
            ? { taskReplyKind: "start", proposalId: options.proposal }
            : {}),
        },
        left: [],
        modelCalled: true,
        ...(verdict === "unread" ? { unread: true } : {}),
      } as Awaited<ReturnType<M1Judge["judge"]>>;
    },
    catchUp: async () => ({
      outcome: "not_caught_up",
      reason: "no_active_settings",
    }),
  };
  const speak = async (spoken: M1Spoken) => {
    if (server.die === "before_turn") throw new Error("the server died");
    const turnId = conversationTurnIdSchema.parse(randomUUID());
    const permit = randomBytes(16).toString("hex");
    const issued = await createPostgresConversationCalls(
      db,
    ).issueUnsolicitedTurnAtomic({
      judgmentId: spoken.judgmentId,
      turnId,
      tokenHash: hashConversationCallToken(permit),
      workspaceId,
      agentId,
      conversationId,
      topicId: spoken.target.topicId,
      teamId: TEAM,
      channelId: CHANNEL,
      sources: [spoken.target.ts],
      releaseId: null,
      connectionId: "conn-messages",
      path: "/v1/messages",
      ...LIMITS,
      callKey: conversationCallKeySchema.parse(`${turnId}:m2`),
      ttlMs: 180_000,
    });
    if (issued.outcome !== "issued") return;
    if (server.die === "before_queue") {
      turns.push({ turnId, body: "" });
      throw new Error("the server died");
    }
    const now = new Date();
    await queue.enqueue(
      {
        turn_id: turnId,
        scope: {
          workspace_id: workspaceId,
          agent_id: agentId,
          conversation_id: conversationId,
          topic_id: spoken.target.topicId,
        },
        model: LIMITS.model,
        provider: {
          kind: "anthropic",
          endpoint: "https://api.anthropic.com",
          auth: { kind: "egress_token", token: permit },
        },
        call: { max_tokens: LIMITS.maxTokens },
        input: { id: randomUUID(), text: spoken.target.body },
        fresh_input: { id: randomUUID(), text: spoken.target.body },
      },
      {
        inputId: spoken.target.inputId,
        attempt: 1,
        priorityClass: "engaged",
        requester: { kind: "agent", id: agentId },
        takeBy: new Date(now.getTime() + PERSON_TURN_TAKE_MS),
        now,
      },
    );
    turns.push({ turnId, body: spoken.target.body });
  };
  return server;
}

const marks = () => createPostgresSlackSourceMarkStore(db);
const markOf = (ts: string) => ({
  workspaceId,
  teamId: TEAM,
  channelId: CHANNEL,
  ts,
  at: new Date(),
});
const judgments = async () =>
  (
    await client.query<{
      grade: string;
      decision: string | null;
      answer: string | null;
      answer_resume: string | null;
      due: boolean;
    }>(
      `SELECT grade, decision, answer, answer_resume,
         answer_due_at IS NOT NULL AS due
       FROM conversation_judgments ORDER BY created_at, id`,
    )
  ).rows;
const heldTexts = async () =>
  (
    await client.query<{ body: string }>(
      "SELECT body FROM conversation_inputs WHERE body IS NOT NULL",
    )
  ).rows.map((row) => row.body);

/** A server that decided to answer and went down before it began to. */
async function diedBeforeAnswering(
  body: string,
  options: Parameters<typeof posted>[1] = {},
) {
  const ts = await posted(body, options);
  const server = serverOf({ die: "before_turn" });
  if (options.overheard === true) server.ahead = 20 * SEC;
  await server.pass();
  expect(server.turns).toEqual([]);
  expect(await heldTexts()).toEqual([body]);
  server.die = undefined;
  server.read.length = 0;
  return { ts, server };
}

describe("an answer decided on whose server went down before it began", () => {
  test("is left alone for a minute, then judged again and given once, by a server started since", async () => {
    await diedBeforeAnswering("can anyone look at the deploy?");
    const server = serverOf();
    await server.pass();
    expect(server.read).toEqual([]);
    server.ahead = ANSWER_START_MS + SEC;
    await server.pass();
    await server.pass();
    expect(server.read).toEqual([["can anyone look at the deploy?"]]);
    expect(server.turns.map((turn) => turn.body)).toEqual([
      "can anyone look at the deploy?",
    ]);
    expect(await heldTexts()).toEqual([]);
    expect(await judgments()).toMatchObject([
      { decision: "speak", answer_resume: "judged_again", due: false },
    ]);
  });

  test("one given though its judgment could not be read is gone on with too", async () => {
    await agentCalledInThread();
    await posted("and on Friday?");
    const server = serverOf({ die: "before_turn" });
    server.verdicts.push("unread");
    await server.pass();
    expect(await judgments()).toMatchObject([{ decision: "speak", due: true }]);
    server.die = undefined;
    server.ahead = ANSWER_START_MS + SEC;
    await server.pass();
    expect(server.turns.map((turn) => turn.body)).toEqual(["and on Friday?"]);
  });

  test("one that answered older posts too is timed by the reply it answers, and waits as that reply alone", async () => {
    await diedBeforeAnswering("can anyone look at the deploy?");
    await client.query(
      "UPDATE conversation_judgments SET refs = ARRAY[$1, target_ts]",
      [slackTs(Date.now() - 20 * MIN)],
    );
    const server = serverOf();
    server.ahead = ANSWER_START_MS + SEC;
    await server.pass();
    await server.pass();
    expect(server.turns.map((turn) => turn.body)).toEqual([
      "can anyone look at the deploy?",
    ]);
    const { rows } = await client.query<{ refs: string[]; target: string }>(
      "SELECT refs, target_ts AS target FROM conversation_judgments",
    );
    expect(rows.map((row) => row.refs)).toEqual(rows.map((r) => [r.target]));
  });

  test("an overheard post goes back to its channel's next batch and is answered once", async () => {
    const { server } = await diedBeforeAnswering("where is the deploy doc?", {
      overheard: true,
    });
    server.ahead = ANSWER_START_MS + SEC;
    await server.pass();
    await server.pass();
    expect(server.read).toEqual([["where is the deploy doc?"]]);
    expect(server.turns).toHaveLength(1);
    expect(await heldTexts()).toEqual([]);
    expect(await judgments()).toMatchObject([
      { answer: "not_started", answer_resume: "judged_again", due: false },
      { answer: null, answer_resume: null, due: false },
    ]);
  });

  test("a turn written but never queued is let go once ended, and one more is made", async () => {
    await posted("can anyone look at the deploy?");
    const server = serverOf({ die: "before_queue" });
    await server.pass();
    server.die = undefined;
    server.ahead = ANSWER_START_MS + SEC;
    // Its permit is still out: whoever ends the turn lets the answer go.
    await server.pass();
    expect(server.turns).toHaveLength(1);
    const [lost] = server.turns;
    if (lost === undefined) throw new Error("no turn was written");
    expect(
      await createPostgresJudgmentAnswers(db).ended(lost.turnId, false),
    ).toBe(false);
    await server.pass();
    await server.pass();
    expect(server.turns.map((turn) => turn.body)).toEqual([
      "",
      "can anyone look at the deploy?",
    ]);
  });

  test("a turn that was queued is not made again, though its server went down right after", async () => {
    await posted("can anyone look at the deploy?");
    const server = serverOf();
    await server.pass();
    expect(server.turns).toHaveLength(1);
    // As if the server had not come to say so.
    await client.query(
      "UPDATE conversation_judgments SET answer_due_at = now()",
    );
    server.ahead = ANSWER_START_MS + SEC;
    await server.pass();
    expect(server.turns).toHaveLength(1);
    expect(await judgments()).toMatchObject([
      { answer_resume: null, due: false },
    ]);
  });

  test("two servers at once go on with it once", async () => {
    await diedBeforeAnswering("can anyone look at the deploy?");
    const servers = [serverOf(), serverOf(), serverOf()];
    for (const server of servers) server.ahead = ANSWER_START_MS + SEC;
    await Promise.all(servers.map((server) => server.pass()));
    expect(servers.flatMap((server) => server.turns)).toHaveLength(1);
  });

  test("a slow server's answer that comes after another put the post back leaves it to be judged", async () => {
    await diedBeforeAnswering("deploy?");
    const store = createPostgresM1JudgmentStore(db);
    const { rows } = await client.query<{ id: ConversationJudgmentId }>(
      "SELECT id FROM conversation_judgments",
    );
    await store.resumeAnswers({
      now: new Date(Date.now() + ANSWER_START_MS + SEC),
    });
    for (const { id } of rows) await store.answerStarted(id);
    expect(await heldTexts()).toEqual(["deploy?"]);
    const server = serverOf();
    await server.pass();
    expect(server.turns).toHaveLength(1);
  });

  test("past ten minutes of the post it is given up, its text gone", async () => {
    for (const overheard of [false, true]) {
      const { server } = await diedBeforeAnswering("deploy?", { overheard });
      server.ahead = ANSWER_RESUME_MS + SEC;
      await server.pass();
      expect(server.read).toEqual([]);
      expect(server.turns).toEqual([]);
      expect(await heldTexts()).toEqual([]);
    }
    expect(await judgments()).toMatchObject([
      { answer: "not_started", answer_resume: "too_late", due: false },
      { answer: "not_started", answer_resume: "too_late", due: false },
    ]);
    // Counted by what became of them.
    const { answersResumed } = await readPlatformMetrics(db, {
      budget: null,
      buckets: [1],
      storageLimitBytes: null,
    });
    expect(answersResumed).toEqual({
      judged_again: 0,
      too_late: 2,
      source_deleted: 0,
      text_gone: 0,
      sent_again: 0,
      unconfirmed: 0,
      stopped: 0,
    });
  });

  test("a reply put back to be judged is given up too once its ten minutes pass", async () => {
    await diedBeforeAnswering("deploy?");
    const store = createPostgresM1JudgmentStore(db);
    const soon = new Date(Date.now() + ANSWER_START_MS + SEC);
    expect(await store.resumeAnswers({ now: soon })).toEqual({
      judged_again: 1,
    });
    const late = new Date(Date.now() + ANSWER_RESUME_MS + SEC);
    expect(await store.claimReplies({ now: late })).toEqual([]);
    expect(await heldTexts()).toEqual([]);
    expect(await judgments()).toMatchObject([
      { decision: "quiet", answer_resume: "too_late", due: false },
    ]);
  });

  test("a deleted post is not answered", async () => {
    const { ts, server } = await diedBeforeAnswering("deploy?");
    await marks().markDeleted(markOf(ts));
    server.ahead = ANSWER_START_MS + SEC;
    await server.pass();
    expect(server.read).toEqual([]);
    expect(await judgments()).toMatchObject([
      { answer: "source_deleted", answer_resume: "source_deleted", due: false },
    ]);
  });

  test("an edited post is judged on its new text, and what that judgment says holds", async () => {
    const { ts, server } = await diedBeforeAnswering("deploy?");
    await marks().markEdited(markOf(ts), "never mind, found it");
    server.ahead = ANSWER_START_MS + SEC;
    server.verdicts.push("quiet");
    await server.pass();
    await server.pass();
    expect(server.read).toEqual([["never mind, found it"]]);
    expect(server.turns).toEqual([]);
    expect(await heldTexts()).toEqual([]);
  });

  test("the channel talked on since: it is judged with what came after, in the order posted", async () => {
    const { server } = await diedBeforeAnswering("deploy?", {
      overheard: true,
    });
    await posted("it is done, thanks", { overheard: true });
    server.ahead = ANSWER_START_MS + SEC;
    server.verdicts.push("quiet");
    await server.pass();
    await server.pass();
    expect(server.read).toEqual([["deploy?", "it is done, thanks"]]);
    expect(server.turns).toEqual([]);
    expect(await heldTexts()).toEqual([]);
  });

  test("a channel the agent no longer listens to keeps no text to go on with", async () => {
    const { server } = await diedBeforeAnswering("deploy?");
    await client.query("UPDATE surface_bindings SET mode = 'off'");
    await purgeJudgmentBuffer(db, { limit: 100, dryRun: false });
    server.ahead = ANSWER_START_MS + SEC;
    await server.pass();
    expect(server.read).toEqual([]);
    expect(await judgments()).toMatchObject([
      { answer: "not_started", answer_resume: "text_gone", due: false },
    ]);
  });

  test("the switch lowered since: nothing is said", async () => {
    const { server } = await diedBeforeAnswering("deploy?");
    await client.query("UPDATE agents SET conversation_rollout = 'shadow'");
    server.ahead = ANSWER_START_MS + SEC;
    await server.pass();
    await server.pass();
    expect(server.turns).toEqual([]);
    expect(await heldTexts()).toEqual([]);
  });

  test("its text outlives the buffer's time while its answer is due", async () => {
    await diedBeforeAnswering("deploy?");
    await purgeJudgmentBuffer(db, {
      limit: 100,
      dryRun: false,
      now: new Date(Date.now() + 11 * MIN),
    });
    expect(await heldTexts()).toEqual(["deploy?"]);
  });

  test("a reply held for work is left to the work while it is open, and judged again once it is closed", async () => {
    await diedBeforeAnswering("and the changelog?");
    const work = randomUUID();
    await client.query(
      `INSERT INTO sessions (id, owner_id, repo_url, branch, admission_state)
       VALUES ($1, $2, 'https://github.com/acme/app.git', 'main', 'active')`,
      [work, workspaceId],
    );
    await client.query(
      `UPDATE conversation_judgments SET grade = 'm1_to_task',
         work_session_id = $1, rule_decision = 'reply',
         rule_reason = 'default_reply'`,
      [work],
    );
    const store = createPostgresM1JudgmentStore(db);
    const now = new Date(Date.now() + ANSWER_START_MS + SEC);
    expect(await store.resumeAnswers({ now })).toEqual({});
    expect(await heldTexts()).toEqual(["and the changelog?"]);
    expect(await judgments()).toMatchObject([{ due: false }]);

    await client.query("UPDATE sessions SET admission_state = 'closed'");
    await client.query(
      "UPDATE conversation_judgments SET answer_due_at = now()",
    );
    expect(await store.resumeAnswers({ now })).toEqual({ judged_again: 1 });
    expect(await heldTexts()).toEqual(["and the changelog?"]);
  });
});

const outbox = () => createPostgresSlackOutboxStore(db);
const claimed = async () =>
  (await outbox().claim({ limit: 10, leaseMs: 60_000 }))[0];

/** A post's unasked turn, ended with an answer that is not queued yet. */
async function answered(body = "deploy?") {
  await posted(body);
  const server = serverOf();
  await server.pass();
  const turnId = server.turns[0]?.turnId;
  if (turnId === undefined) throw new Error("no turn");
  await client.query(
    `UPDATE conversation_turn_queue SET state = 'ended', ended_at = now(),
       outcome = '{"outcome":"done"}', turn_nonce = NULL,
       turn_ciphertext = NULL WHERE turn_id = $1`,
    [turnId],
  );
  await client.query(
    `UPDATE conversation_turns SET state = 'decided', decision = 'reply',
       decision_reason = 'asked', answer_text = 'It is in the wiki.',
       ended_at = now() WHERE id = $1`,
    [turnId],
  );
  return turnId;
}

const queueAnswer = (turnId: ConversationTurnId) =>
  outbox().enqueue({
    workspaceId,
    agentId,
    appId: slackAppId,
    installationId,
    kind: "conversation_reply",
    channelId: CHANNEL,
    threadTs,
    surfaceUserId: null,
    sessionLinkId: null,
    sessionId: null,
    body: { text: "It is in the wiki." },
    dedupeKey: conversationReplyDedupeKey(turnId),
    sources: null,
    conversationTurnId: turnId,
  });

/** An answer whose send is under way. */
async function sending() {
  await queueAnswer(await answered());
  const claim = await claimed();
  if (claim === undefined) throw new Error("nothing to send");
  expect(await outbox().beginSend(claim)).not.toBe(false);
  return claim;
}

describe("an unasked answer Slack never confirmed", () => {
  /** Its answer sent once, Slack's word on it lost; looked up from now on. */
  async function unconfirmed() {
    const claim = await sending();
    await outbox().settle(claim, { status: "uncertain", errorCode: "timeout" });
    const store = createPostgresUnsureAnswerStore(db);
    // Slack may still post it.
    expect(await store.due(10)).toEqual([]);
    await client.query("UPDATE slack_outbox SET next_attempt_at = now()");
    const [answer] = await store.due(10);
    if (answer === undefined) throw new Error("not looked up");
    return { store, answer };
  }

  test("found missing in Slack goes out once more; a second look at the same send changes nothing", async () => {
    const { store, answer } = await unconfirmed();
    expect(answer).toMatchObject({
      appId: slackAppId,
      botUserId: "UBOT",
      channelId: CHANNEL,
      threadTs,
      late: false,
    });
    await store.settle(answer, "not_sent");
    const again = await claimed();
    expect(again?.id).toBe(answer.outboxId);
    if (again === undefined) throw new Error("nothing to send");
    await outbox().beginSend(again);
    await outbox().settle(again, { status: "uncertain", errorCode: "timeout" });
    await store.settle(answer, "not_sent");
    expect(await claimed()).toBeUndefined();
    expect(await judgments()).toMatchObject([{ answer_resume: "sent_again" }]);
  });

  test("not to be told is never sent again", async () => {
    const { store, answer } = await unconfirmed();
    await store.settle(answer, "unconfirmed");
    expect(await claimed()).toBeUndefined();
    expect(await store.due(10)).toEqual([]);
    expect(await judgments()).toMatchObject([{ answer_resume: "unconfirmed" }]);
  });

  test("past ten minutes of the post it is late, and in time before", async () => {
    const { store } = await unconfirmed();
    const agedTo = (ms: number) =>
      client.query(
        `UPDATE conversation_judgments SET refs = ARRAY[$1::text],
           target_ts = $1`,
        [slackTs(Date.now() - ms)],
      );
    await agedTo(ANSWER_RESUME_MS - 30 * SEC);
    expect(await store.due(10)).toMatchObject([{ late: false }]);
    await agedTo(ANSWER_RESUME_MS + SEC);
    expect(await store.due(10)).toMatchObject([{ late: true }]);
  });

  test("a channel turned off since gets it no more", async () => {
    const { store, answer } = await unconfirmed();
    await client.query("UPDATE surface_bindings SET mode = 'off'");
    await store.settle(answer, "not_sent");
    expect(await claimed()).toBeUndefined();
    await client.query("UPDATE surface_bindings SET mode = 'on'");
    expect(await store.due(10)).toEqual([]);
    expect(await claimed()).toBeUndefined();
    expect(await judgments()).toMatchObject([{ answer_resume: "unconfirmed" }]);
  });
});

/** An owner's stop, and the end of it, of one of the three kinds. */
type Stop = { stop(): Promise<unknown>; end(): Promise<unknown> };

/** What a stop is asked of; each kind reads its own part. */
type StopTarget = { workspaceId: string; agentId: string; bindingId: string };

const STOPS: Record<string, (admin: Caller, target: StopTarget) => Stop> = {
  "the agent": (principal, { workspaceId, agentId }) => {
    const input = { principal, workspaceId, agentId, reason: "a leak" };
    const store = createPostgresAgentEmergencyStopStore(db);
    return { stop: () => store.stop(input), end: () => store.reenable(input) };
  },
  "the workspace": (principal, { workspaceId }) => {
    const input = {
      principal,
      workspaceId,
      actorUserId: idOf(principal),
      reason: "a leak",
    };
    const store = createPostgresWorkspaceEmergencyStopStore(db);
    return { stop: () => store.stop(input), end: () => store.reenable(input) };
  },
  "the channel": (principal, target) => {
    const input = { principal, ...target, reason: "a leak" };
    const store = createPostgresSurfaceBindingStore(db);
    return {
      stop: () => store.emergencyStop(input),
      end: () => store.endEmergencyStop(input),
    };
  },
};

/** What the thread of a task each kind cancelled is told. */
const CANCELLED: Record<string, SlackNoticeMessage> = {
  "the agent": "taskAgentStopped",
  "the workspace": "taskWorkspaceStopped",
  "the channel": "taskChannelStopped",
};

/**
 * A reply M1 spoke to that was left to open work, its unasked turn not begun
 * (`null`) or not made. `closeWork` ends that work and asks for the reply to
 * be judged again, as the Slack handler does; `after` is what came of it.
 */
async function leftToWork(answer: null | "not_started") {
  const { ts } = await diedBeforeAnswering("and the changelog?");
  const work = randomUUID();
  await client.query(
    `INSERT INTO sessions (id, owner_id, repo_url, branch, admission_state)
     VALUES ($1, $2, 'https://github.com/acme/app.git', 'main', 'active')`,
    [work, workspaceId],
  );
  await client.query(
    `UPDATE conversation_judgments SET grade = 'm1_to_task',
       work_session_id = $1, rule_decision = 'reply',
       rule_reason = 'default_reply', answer = $2, answer_due_at = NULL`,
    [work, answer],
  );
  return {
    async closeWork() {
      await client.query("UPDATE sessions SET admission_state = 'closed'");
      return createPostgresBoundReplyStore(db).answerAgain({
        agentId,
        teamId: TEAM,
        channelId: CHANNEL,
        ts,
      });
    },
    async after() {
      const server = serverOf();
      server.ahead = ANSWER_START_MS + SEC;
      await server.pass();
      await server.pass();
      return { read: server.read, turns: server.turns.length };
    },
  };
}

const GIVEN_UP = [
  [null, "while it holds"],
  [null, "once it has ended"],
  ["not_started", "while it holds"],
  ["not_started", "once it has ended"],
] as const;

/** A reply left to work that ends during or after `halt` stays given up. */
async function staysGivenUp(
  halt: { stop(): Promise<unknown>; end(): Promise<unknown> },
  answer: (typeof GIVEN_UP)[number][0],
  when: (typeof GIVEN_UP)[number][1],
) {
  const reply = await leftToWork(answer);
  await halt.stop();
  const records = await judgments();
  expect(records).toMatchObject([
    { answer: "not_started", answer_resume: "stopped", due: false },
  ]);
  if (when === "once it has ended") await halt.end();
  expect(await reply.closeWork()).toBe(false);
  expect(await reply.after()).toEqual({ read: [], turns: 0 });
  if (when === "while it holds") await halt.end();
  expect(await reply.closeWork()).toBe(false);
  expect(await reply.after()).toEqual({ read: [], turns: 0 });
  expect(await judgments()).toEqual(records);
}

test.each([null, "not_started"] as const)(
  "a reply left to work (its answer %p) is judged again and answered once the work is closed",
  async (answer) => {
    const reply = await leftToWork(answer);
    expect(await reply.closeWork()).toBe(true);
    expect(await reply.after()).toEqual({
      read: [["and the changelog?"]],
      turns: 1,
    });
  },
);

test.each(GIVEN_UP)(
  "hiding its conversation gives up a reply left to work (its answer %p), the work closed %s",
  async (answer, when) => {
    await client.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
      [workspaceId, `ws-${workspaceId.slice(0, 8)}`],
    );
    const owner = await person(db, workspaceId, "owner");
    await client.query(
      "UPDATE workspaces SET primary_owner_user_id = $2 WHERE id = $1",
      [workspaceId, idOf(owner)],
    );
    const hiding = createPostgresConversationHiding(db, "disabled");
    const act = () => ({
      workspaceId,
      userId: idOf(owner),
      viewer: {
        userId: idOf(owner),
        apiKeyId: null,
        keyAgentId: null,
        agentIds: [agentId],
        privateChannels: [],
      },
      all: true,
      principal: owner,
      receiptId: randomUUID(),
    });
    let hiddenId = "";
    await staysGivenUp(
      {
        async stop() {
          const done = await hiding.hide({
            ...act(),
            ref: { by: "id", id: topicId },
            reason: "sensitive",
            keep: [],
          });
          if (done.outcome !== "hidden") throw new Error(done.outcome);
          hiddenId = done.hiddenId;
        },
        async end() {
          expect(await hiding.restore({ hiddenId, ...act() })).toEqual({
            outcome: "done",
          });
        },
      },
      answer,
      when,
    );
  },
);

const taskSecret = () =>
  SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");
const tasks = () => createPostgresConversationTasks(db, taskSecret());
const routes = () => createPostgresConversationRoutes(db, taskSecret());

const always = test;
/** In place of `test`: the case is another kind's to try. */
const untried = Object.assign(() => {}, {
  each: () => () => {},
}) as unknown as typeof test;

describe.each(Object.keys(STOPS))("an emergency stop of %s", (kind) => {
  // The workspace's stop is read where the agent's is (emergency-stop-hold.ts)
  // and ends the same things by calls of its own, one case for each of those.
  const test = kind === "the workspace" ? untried : always;
  // What no stop has a part in.
  const once = kind === "the agent" ? always : untried;
  let halt: { stop(): Promise<void>; end(): Promise<void> };

  /** The stop of `target`, by an owner of its workspace. */
  async function haltOf(
    target: StopTarget,
    of: string = kind,
  ): Promise<typeof halt> {
    await client.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws') ON CONFLICT DO NOTHING",
      [target.workspaceId, `ws-${target.workspaceId.slice(0, 8)}`],
    );
    const made = STOPS[of]?.(
      await person(db, target.workspaceId, "owner"),
      target,
    );
    if (made === undefined) throw new Error("no such stop");
    return {
      async stop() {
        expect(await made.stop()).toMatchObject({ outcome: "stopped" });
      },
      async end() {
        expect(["reenabled", "ended"]).toContain(
          ((await made.end()) as { outcome: string }).outcome,
        );
      },
    };
  }

  beforeEach(async () => {
    halt = await haltOf({ workspaceId, agentId, bindingId });
  });

  /** What is left to send or look up, but the stop's own line. */
  async function toSend() {
    await client.query("UPDATE slack_outbox SET next_attempt_at = NULL");
    const looked = await createPostgresUnsureAnswerStore(db).due(10);
    const claims = await outbox().claim({ limit: 10, leaseMs: 60_000 });
    return [
      ...looked.map(() => "looked up"),
      ...claims.map((claim) => claim.kind),
    ].filter((kind) => kind !== "emergency_stop_notice");
  }

  /** Nothing goes out while it holds, nor once it has ended. */
  async function nothingGoesOut() {
    expect(await toSend()).toEqual([]);
    await halt.end();
    expect(await toSend()).toEqual([]);
  }

  test("lets go of an answer waiting to be sent", async () => {
    await queueAnswer(await answered());
    await halt.stop();
    await nothingGoesOut();
  });

  always.each(["before it", "as it comes"])(
    "lets go of an answer whose work threw %s, which holds back no later post of its thread",
    async (when) => {
      await queueAnswer(await answered());
      const claim = await claimed();
      if (claim === undefined) throw new Error("nothing to send");
      if (when === "as it comes") await halt.stop();
      const settled = await outbox().settle(claim, {
        status: "pending",
        errorCode: SURFACE_ROW_ERROR_CODE,
        retryInMs: 30 * SEC,
      });
      expect(settled).toBe(when === "before it");
      if (when === "before it") await halt.stop();
      await nothingGoesOut();
      await outbox().enqueue({
        workspaceId,
        agentId,
        appId: slackAppId,
        installationId,
        kind: "reply",
        channelId: CHANNEL,
        threadTs,
        surfaceUserId: null,
        sessionLinkId: null,
        sessionId: null,
        body: { text: "On Friday." },
        dedupeKey: "after-the-stop",
        sources: null,
      });
      expect(await toSend()).toEqual(["reply"]);
    },
  );

  test("lets go of an answer not queued yet", async () => {
    const turnId = await answered();
    await halt.stop();
    const post = () =>
      createPostgresConversationReplies(
        db,
        outbox(),
        { propose: () => Promise.reject(new Error("no proposal")) },
        { propose: () => Promise.reject(new Error("no proposal")) },
      ).post(turnId);
    expect(await post()).toBe("none");
    await halt.end();
    expect(await post()).toBe("none");
    // Its proposal, had it decided on one, is not made either.
    await client.query(
      "UPDATE conversation_turns SET decision = 'propose_routine', routine_draft = '{}' WHERE id = $1",
      [turnId],
    );
    expect(await post()).toBe("none");
    expect(await toSend()).toEqual([]);
  });

  test("lets go of an answer whose row is written beside it", async () => {
    const turnId = await answered();
    await halt.stop();
    await queueAnswer(turnId);
    await nothingGoesOut();
    // As the drain ends what no longer goes.
    await outbox().closeUnaddressed();
    expect(
      (
        await client.query(
          "SELECT status FROM slack_outbox WHERE kind = 'conversation_reply'",
        )
      ).rows,
    ).toEqual([{ status: "failed" }]);
  });

  /** The answer of `turnId`, its cards made by the stores themselves. */
  const postOf = (
    turnId: ConversationTurnId,
    beforeCard: () => Promise<void> = async () => {},
  ) => {
    const open = { openForMs: async () => 60 * MIN };
    const cards = createPostgresConversationProposals(db, open);
    const routines = createPostgresConversationRoutineProposals(db, open);
    return createPostgresConversationReplies(
      db,
      outbox(),
      {
        propose: async (id) => {
          await beforeCard();
          return cards.propose(id);
        },
      },
      {
        propose: async (id) => {
          await beforeCard();
          return routines.propose(id);
        },
      },
    ).post(turnId);
  };

  /** A turn ended on the proposal, asked for by a mention of a person. */
  async function proposing(decision: string): Promise<ConversationTurnId> {
    const turnId = await answered();
    if (decision === "propose_task") {
      await client.query(
        "UPDATE conversation_turns SET decision = 'propose_task', task_draft = $2::jsonb WHERE id = $1",
        [
          turnId,
          JSON.stringify({ goal: "fix", doneWhen: "CI", repository: null }),
        ],
      );
      return turnId;
    }
    await client.query(
      `UPDATE conversation_turns SET decision = 'propose_routine',
         requester_kind = 'user', requester_id = $2, routine_draft = $3::jsonb
       WHERE id = $1`,
      [
        turnId,
        randomUUID(),
        JSON.stringify({
          name: "Nightly report",
          instructions: "Sum up the day's failed builds.",
          schedule: { kind: "daily", time: "09:00" },
          timeZone: "Asia/Seoul",
          runTokenMax: 50_000,
        }),
      ],
    );
    await client.query(
      "INSERT INTO conversation_engagements (workspace_id, agent_id, team_id, channel_id, ts, kind, conversation_turn_id) VALUES ($1, $2, $3, $4, $5, 'mention', $6)",
      [workspaceId, agentId, TEAM, CHANNEL, slackTs(Date.now()), turnId],
    );
    return turnId;
  }
  const opened = async () =>
    (
      await client.query<{ n: number }>(
        `SELECT ((SELECT count(*) FROM task_proposals)
           + (SELECT count(*) FROM routine_proposals))::int AS n`,
      )
    ).rows[0]?.n;

  describe.each(["propose_task", "propose_routine"])("%s", (decision) => {
    once("its card goes out when nothing is stopped", async () => {
      expect(await postOf(await proposing(decision))).toBe("enqueued");
      expect(await toSend()).toHaveLength(1);
      expect(await opened()).toBe(1);
    });

    test("no card is made once it is stopped", async () => {
      const turnId = await proposing(decision);
      expect(await postOf(turnId, halt.stop)).toBe("none");
      await nothingGoesOut();
      expect(await postOf(turnId)).toBe("none");
      expect(await toSend()).toEqual([]);
      expect(await opened()).toBe(0);
    });
  });

  test("lets go of an answer of the web whose thread is made after it", async () => {
    const turnId = await answered();
    await client.query("DELETE FROM conversation_judgments");
    await client.query(
      `UPDATE conversation_turns SET slack_installation_id = NULL,
         requester_kind = 'user', requester_id = $2 WHERE id = $1`,
      [turnId, randomUUID()],
    );
    const placed = (team: string | null, ts: string | null) =>
      client.query(
        `UPDATE conversation_topics SET slack_team_id = $2,
           slack_channel_id = $3, slack_thread_ts = $4 WHERE id = $1`,
        [topicId, team, team === null ? null : CHANNEL, ts],
      );
    await placed(null, null);
    await halt.stop();
    await placed(TEAM, slackTs(Date.now()));
    expect(await postOf(turnId)).toBe("none");
    await nothingGoesOut();
    expect(await postOf(turnId)).toBe("none");
    expect(await toSend()).toEqual([]);
  });

  const effectOf = async (turnId: ConversationTurnId) =>
    (
      await client.query<{ task_effect: string | null }>(
        "SELECT task_effect FROM conversation_turns WHERE id = $1",
        [turnId],
      )
    ).rows[0]?.task_effect;

  test.each([
    ["spawn_task", "failed"],
    ["spawn_task", "refused"],
    ["route_to_task", "failed"],
    ["route_to_task", "refused"],
  ] as const)(
    "a %s not started when it came stays unstarted, %s, and its thread is told in the asker's language",
    async (decision, effect) => {
      const turnId = await asked(decision);
      await halt.stop();
      const end = async () => {
        if (decision === "spawn_task") {
          const store = tasks();
          const task = await store.pending(turnId);
          expect(task).toMatchObject({ stopped: true });
          return store.settle(
            task as NonNullable<typeof task>,
            { effect },
            effect === "refused" ? { message: "taskNoRight" } : null,
          );
        }
        const store = routes();
        const route = await store.pending(turnId);
        expect(route).toMatchObject({ stopped: true });
        return store.settle(
          route as NonNullable<typeof route>,
          effect,
          effect === "refused" ? "routeNoRight" : null,
          null,
        );
      };
      expect(await end()).toBe(true);
      expect(await effectOf(turnId)).toBe(effect);
      // Told while it is still stopped, beside the channel's own line.
      const claims = await outbox().claim({ limit: 10, leaseMs: 60_000 });
      expect(
        claims
          .filter((claim) => claim.threadTs !== "")
          .map(({ kind: sent, channelId, threadTs: at, body }) => [
            sent,
            channelId,
            at,
            body.text,
          ]),
      ).toEqual([
        [
          "emergency_stop_notice",
          CHANNEL,
          threadTs,
          SLACK_NOTICE_MESSAGES.ja[CANCELLED[kind] ?? "taskFailed"],
        ],
      ]);
      await halt.end();
      expect(await toSend()).toEqual([]);
    },
  );

  /** Ends what the turn asked for as not done, as the pass after a stop does. */
  async function settleCancelled(turnId: ConversationTurnId) {
    const task = await tasks().pending(turnId);
    if (task !== null) {
      return tasks().settle(task, { effect: "failed" }, null);
    }
    const route = await routes().pending(turnId);
    if (route === null) throw new Error("nothing to settle");
    return routes().settle(route, "failed", null, null);
  }

  /** Sends what waits: where each post went, and the text it went with. */
  async function sent() {
    const out: [string, string][] = [];
    for (const claim of await outbox().claim({ limit: 10, leaseMs: 60_000 })) {
      const begun = await outbox().beginSend(claim);
      if (typeof begun === "string" || begun === false) continue;
      out.push([
        claim.threadTs,
        (begun === true ? undefined : begun.text) ?? claim.body.text,
      ]);
      await outbox().settle(claim, {
        status: "sent",
        slackTs: slackTs(Date.now()),
      });
    }
    return out;
  }
  const inThread = (posts: [string, string][]) =>
    posts.filter(([at]) => at !== "");
  const cancelledLine = () =>
    SLACK_NOTICE_MESSAGES.ja[CANCELLED[kind] ?? "taskFailed"];

  always.each(Object.keys(STOPS))(
    "the line of a task it cancelled, not sent yet, goes out once as written while a later stop of %s holds",
    async (next) => {
      const turnId = await asked("spawn_task");
      await halt.stop();
      expect(await settleCancelled(turnId)).toBe(true);
      const following = await haltOf({ workspaceId, agentId, bindingId }, next);
      // One of the same kind holds until it is turned on again.
      if (next === kind) await halt.end();
      await following.stop();
      if (next !== kind) await halt.end();
      expect(inThread(await sent())).toEqual([[threadTs, cancelledLine()]]);
      await following.end();
      expect(await sent()).toEqual([]);
    },
  );

  test("a thread is told once of all its requests it cancelled, and again only by a stop after that line", async () => {
    const both = [await asked("spawn_task"), await asked("route_to_task")];
    await halt.stop();
    for (const turnId of both) {
      expect(await settleCancelled(turnId)).toBe(true);
    }
    expect(inThread(await sent())).toEqual([[threadTs, cancelledLine()]]);
    await halt.end();
    const later = [await asked("spawn_task")];
    await halt.stop();
    await settleCancelled(later[0] as ConversationTurnId);
    // Stopped once more before that line went.
    await halt.end();
    later.push(await asked("route_to_task"));
    await halt.stop();
    await settleCancelled(later[1] as ConversationTurnId);
    expect(inThread(await sent())).toEqual([[threadTs, cancelledLine()]]);
  });

  test.each([
    [
      "ko",
      "에이전트가 잠시 멈춰 있어서 이 부탁을 끝내지 못했어요. 지금은 다시 쓸 수 있으니, 필요하면 다시 말해 주세요.",
    ],
    [
      "en",
      "The agent was stopped for a while, so it didn't finish this request. It's available again now. If you still need this, just ask again.",
    ],
    [
      "ja",
      "エージェントが一時停止していたため、このご依頼を完了できませんでした。現在は再び利用できます。必要であれば、もう一度お声がけください。",
    ],
  ])(
    "sent after it has ended, the thread's line says in %s that the agent can be asked again, and nothing starts by itself",
    async (locale, text) => {
      const turnId = await asked("spawn_task");
      await client.query(
        "UPDATE users SET locale = $1 WHERE id = (SELECT requester_id::uuid FROM conversation_turns WHERE id = $2)",
        [locale, turnId],
      );
      const turnsNow = async () =>
        (await client.query("SELECT id FROM conversation_turns ORDER BY id"))
          .rows;
      const before = await turnsNow();
      await halt.stop();
      await settleCancelled(turnId);
      await halt.end();
      // The channel's own line does not go: nothing is stopped any more.
      expect(await sent()).toEqual([[threadTs, text]]);
      expect(await tasks().pending(turnId)).toBeNull();
      await serverOf().pass();
      expect(await turnsNow()).toEqual(before);
      expect(await sent()).toEqual([]);
    },
  );

  test("the channel's own line goes out late while it holds, and not once it has ended", async () => {
    const own =
      kind === "the channel"
        ? [["", expect.stringMatching(/멈췄어요|stopped|停止/)]]
        : [];
    await halt.stop();
    await client.query(
      "UPDATE slack_outbox SET created_at = now() - interval '1 day'",
    );
    expect(await sent()).toEqual(own as never);
    await halt.end();
    await halt.stop();
    await halt.end();
    expect(await sent()).toEqual([]);
    // Ended for good: a stop that comes later does not bring it back.
    await halt.stop();
    expect(await sent()).toEqual(own as never);
  });

  test("a task whose session was made before it is kept as opened, with no line", async () => {
    const turnId = await asked("spawn_task");
    await halt.stop();
    const store = tasks();
    const task = await store.pending(turnId);
    if (task === null) throw new Error("no task");
    const sessionId = parseSessionId(randomUUID());
    expect(
      await store.settle(task, { effect: "opened", sessionId }, null),
    ).toBe(true);
    expect(await effectOf(turnId)).toBe("opened");
    const claims = await outbox().claim({ limit: 10, leaseMs: 60_000 });
    expect(claims.filter((claim) => claim.threadTs !== "")).toEqual([]);
  });

  test.each([
    "it cancelled, under way as it came and went,",
    "was told of as late meanwhile",
  ])("a start or a hand-off of what %s is refused", async (ended) => {
    const spawning = await asked("spawn_task");
    const routing = await asked("route_to_task");
    const linkId = randomUUID();
    const { rows } = await client.query<{ ts: string }>(
      `INSERT INTO session_links (id, workspace_id, owner_id, installation_id,
         surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts,
         agent_id, release_id)
       SELECT $1, workspace_id, 'owner', $2, $3, 'C:' || ts, channel_id, ts, ts,
         agent_id, $4
       FROM conversation_engagements WHERE conversation_turn_id = $5
       RETURNING opened_by_ts AS ts`,
      [linkId, installationId, bindingId, RELEASE, spawning],
    );
    const begun = () =>
      db.transaction(async (tx) => ({
        start: await slackSessionInputParticipation.startRefused(tx, {
          workspaceId,
          releaseId: RELEASE,
          task: { threadLinkId: linkId },
          from: {
            place: { team_id: TEAM, channel_id: CHANNEL, ts: rows[0]?.ts },
            carriesSources: false,
            part: {},
          } as never,
        }),
        handOffEnded: await slackSessionInputParticipation.handedOnEnded(tx, {
          conversationTurnId: routing,
        } as never),
      }));
    expect(await begun()).toEqual({ start: null, handOffEnded: false });
    if (ended.startsWith("it cancelled")) {
      await halt.stop();
      await halt.end();
    } else {
      for (const turnId of [spawning, routing]) {
        expect(await markWorkLate(db, turnId, async () => false)).toBe(true);
      }
    }
    expect(await begun()).toEqual({ start: "conflict", handOffEnded: true });
  });

  test("a task asked for again after it is started as any other", async () => {
    await asked("spawn_task");
    await halt.stop();
    await halt.end();
    expect(await tasks().pending(await asked("spawn_task"))).toMatchObject({
      stopped: false,
    });
  });

  /** What a mention asked for, decided on and not done yet. */
  async function asked(decision: "spawn_task" | "route_to_task") {
    const turnId = await answered();
    const asker = idOf(await person(db, workspaceId, "member"));
    await client.query("UPDATE users SET locale = 'ja' WHERE id = $1", [asker]);
    await client.query(
      `UPDATE conversation_turns SET decision = $2, requester_kind = 'user',
         requester_id = $3, task_draft = $4::jsonb, routed_session_id = $5
       WHERE id = $1`,
      [
        turnId,
        decision,
        asker,
        decision === "spawn_task"
          ? JSON.stringify({ goal: "fix", doneWhen: "CI", repository: null })
          : null,
        decision === "spawn_task" ? null : randomUUID(),
      ],
    );
    await client.query(
      "INSERT INTO conversation_engagements (workspace_id, agent_id, team_id, channel_id, ts, kind, conversation_turn_id) VALUES ($1, $2, $3, $4, $5, 'mention', $6)",
      [
        workspaceId,
        agentId,
        TEAM,
        CHANNEL,
        `${Math.floor(Date.now() / SEC)}.${randomInt(1e6).toString().padStart(6, "0")}`,
        turnId,
      ],
    );
    return turnId;
  }

  const lookAroundCards = () => createPostgresLookAroundPosts(db)(10);

  /**
   * What a look-around run proposed, `count` of it, to go up in CHANNEL: its
   * routine's own, or, of one that read another channel, the agent's home.
   */
  async function lookedAround(
    options: { count?: number; home?: boolean; state?: "open" | "ended" } = {},
  ): Promise<string> {
    const runId = randomUUID();
    const routine = await createPostgresRoutineStore(db).create(
      routineInput(
        { workspaceId, agentId, installationId, sessionId: "" },
        {
          kind: "look_around",
          sources: [{ id: "s", kind: "issues", repositoryId: randomUUID() }],
          channelId: options.home === true ? "C0ROUTINE" : CHANNEL,
        },
      ),
    );
    const state = options.state ?? "ended";
    await client.query(
      // Judged already, so that its proposals wait for nothing but a stop.
      `INSERT INTO routine_runs (id, routine_id, scheduled_at, state, ended_at,
         place_reads)
       VALUES ($1, $2, now(), $3, CASE WHEN $3 = 'open' THEN NULL ELSE now() END,
         '[]')`,
      [runId, routine.id, state],
    );
    if (options.home === true) {
      await client.query("UPDATE surface_bindings SET home = true");
      await client.query(
        `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
           installation_id, external_surface_id, surface_kind, mode, home,
           ceiling_actions, ceiling_disclosure)
         SELECT gen_random_uuid(), $1, $2, 'slack', $3, channel,
           'public_channel', 'on', false, '{}', 'summary'
         FROM unnest(ARRAY['C0ROUTINE', 'C0READ']) channel`,
        [workspaceId, agentId, installationId],
      );
      await client.query(
        "INSERT INTO look_around_channels (run_id, source_id, channel_id) VALUES ($1, $2, 'C0READ')",
        [runId, randomUUID()],
      );
    }
    for (let n = 0; n < (options.count ?? 1); n += 1) {
      const id = randomUUID();
      await client.query(
        `INSERT INTO task_proposals (id, workspace_id, agent_id, source_kind,
           routine_run_id, target_key, draft, state, opened_at, expires_at)
         VALUES ($1, $2, $3, 'look_around', $4, $5, $6, 'open', now(),
           now() + interval '1 day')`,
        [
          id,
          workspaceId,
          agentId,
          runId,
          `issue:${id}`,
          {
            goal: "fix",
            doneWhen: "CI",
            repository: null,
            offer: "Fix it",
            changes: true,
          },
        ],
      );
    }
    return runId;
  }

  describe.each(["its routine's", "the home"])(
    "what a look-around proposed in %s channel",
    (channel) => {
      const home = channel === "the home";

      once("goes up when nothing is stopped", async () => {
        await lookedAround({ home });
        await lookAroundCards();
        expect(await toSend()).toEqual(["look_around_proposal"]);
      });

      test("does not once it is stopped", async () => {
        await lookedAround({ home });
        await halt.stop();
        await lookAroundCards();
        await nothingGoesOut();
        await lookAroundCards();
        expect(await toSend()).toEqual([]);
      });

      test("does not when the next look for cards comes after it has ended", async () => {
        await lookedAround({ home });
        await halt.stop();
        await halt.end();
        await lookAroundCards();
        expect(await toSend()).toEqual([]);
      });

      test("does not with its card written and not sent", async () => {
        await lookedAround({ home });
        await lookAroundCards();
        await halt.stop();
        await nothingGoesOut();
        await lookAroundCards();
        expect(await toSend()).toEqual([]);
      });

      test("does not under a post sent before it", async () => {
        const runId = await lookedAround({ home, count: 2 });
        await lookAroundCards();
        await client.query(
          "UPDATE slack_outbox SET status = 'sent', slack_ts = '1.000001' WHERE dedupe_key = $1",
          [lookAroundPostKey(runId)],
        );
        await halt.stop();
        await lookAroundCards();
        await nothingGoesOut();
        await lookAroundCards();
        expect(await toSend()).toEqual([]);
      });
    },
  );

  always("lets go of what a look-around still running proposed", async () => {
    const runId = await lookedAround({ state: "open" });
    await halt.stop();
    await halt.end();
    await client.query(
      "UPDATE routine_runs SET state = 'ended', ended_at = now() WHERE id = $1",
      [runId],
    );
    await lookAroundCards();
    expect(await toSend()).toEqual([]);
  });

  always(
    "leaves what is said elsewhere",
    async () => {
      const elsewhere = { workspaceId, agentId, bindingId };
      if (kind === "the workspace") elsewhere.workspaceId = randomUUID();
      if (kind === "the agent") {
        elsewhere.agentId = randomUUID();
        await fixtureAgent(db, {
          id: elsewhere.agentId,
          workspaceId,
          managingTeamId: randomUUID(),
          slug: "other",
          name: "other",
          status: "active",
        });
      }
      if (kind === "the channel") {
        elsewhere.bindingId = randomUUID();
        await client.query(
          `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
          installation_id, external_surface_id, surface_kind, mode, listen,
          ceiling_actions, ceiling_disclosure, status, external_shared_at)
         VALUES ($1, $2, $3, 'slack', $4, 'C0OTHER', 'public_channel', 'on',
          'free', '{}', 'full', 'ready', now())`,
          [elsewhere.bindingId, workspaceId, agentId, installationId],
        );
      }
      const other = await haltOf(elsewhere);
      await diedBeforeAnswering("is it down?");
      const unwritten = await answered("deploy?");
      await queueAnswer(await answered("and the changelog?"));
      const spawning = await asked("spawn_task");
      const routing = await asked("route_to_task");
      await lookedAround();
      await posted("who is on call?");
      await posted("where is the doc?", { overheard: true });

      await other.stop();

      expect(await tasks().pending(spawning)).toMatchObject({ stopped: false });
      expect(await routes().pending(routing)).toMatchObject({ stopped: false });
      await lookAroundCards();
      expect(await toSend()).toEqual([
        "conversation_reply",
        "look_around_proposal",
      ]);

      const kept = ["is it down?", "where is the doc?", "who is on call?"];
      expect((await heldTexts()).sort()).toEqual(kept);
      expect(
        (await judgments()).filter((row) => row.answer_resume !== null),
      ).toEqual([]);
      expect(await postOf(unwritten)).toBe("enqueued");
      expect(await toSend()).toEqual(["conversation_reply"]);
      const server = serverOf();
      server.ahead = ANSWER_START_MS + SEC;
      await server.pass();
      await server.pass();
      expect(server.turns.map((turn) => turn.body).sort()).toEqual(kept);
    },
    15_000,
  );

  test("lets go of an answer Slack never confirmed", async () => {
    const claim = await sending();
    await outbox().settle(claim, { status: "uncertain", errorCode: "timeout" });
    await client.query("UPDATE slack_outbox SET next_attempt_at = NULL");
    const store = createPostgresUnsureAnswerStore(db);
    const [answer] = await store.due(10);
    if (answer === undefined) throw new Error("not looked up");
    await halt.stop();
    // A look begun before the stop ends after it.
    await store.settle(answer, "not_sent");
    expect(await toSend()).toEqual([]);
    await halt.end();
    await store.settle(answer, "not_sent");
    expect(await toSend()).toEqual([]);
    expect(await judgments()).toMatchObject([{ answer_resume: "stopped" }]);
  });

  test("lets go of an answer put back to be sent again", async () => {
    const claim = await sending();
    await outbox().settle(claim, { status: "uncertain", errorCode: "timeout" });
    await client.query("UPDATE slack_outbox SET next_attempt_at = NULL");
    const store = createPostgresUnsureAnswerStore(db);
    const [answer] = await store.due(10);
    if (answer === undefined) throw new Error("not looked up");
    await store.settle(answer, "not_sent");
    await halt.stop();
    await nothingGoesOut();
  });

  test.each(["uncertain", "lease", "pending"])(
    "lets go of an answer whose send under way ends after it (%s)",
    async (ends) => {
      const claim = await sending();
      await halt.stop();
      if (ends === "uncertain") {
        await outbox().settle(claim, {
          status: "uncertain",
          errorCode: "timeout",
        });
      } else if (ends === "pending") {
        await outbox().settle(claim, {
          status: "pending",
          errorCode: "rate_limited",
          retryInMs: 0,
        });
      } else {
        await client.query(
          "UPDATE slack_outbox SET lease_expires_at = now() WHERE status = 'sending'",
        );
        expect(await outbox().expireSending()).toHaveLength(1);
      }
      await nothingGoesOut();
    },
  );

  always(
    "lets go of an answer decided on and not started, and answers what is posted after it",
    async () => {
      const { server } = await diedBeforeAnswering("deploy?");
      await halt.stop();
      expect(await heldTexts()).toEqual([]);
      server.ahead = ANSWER_START_MS + SEC;
      await server.pass();
      await halt.end();
      await server.pass();
      expect(server.read).toEqual([]);
      expect(server.turns).toEqual([]);
      expect(await judgments()).toMatchObject([
        { answer: "not_started", answer_resume: "stopped", due: false },
      ]);
      // The thread's topic went with its last post, as the receive path finds.
      topicId = await topicOf(threadTs);
      await posted("and now?");
      await server.pass();
      expect(server.turns.map((turn) => turn.body)).toEqual(["and now?"]);
    },
  );

  test("lets go of an answer to a reply whose judgment could not be read", async () => {
    await agentCalledInThread();
    await posted("and on Friday?");
    const server = serverOf({ die: "before_turn" });
    server.verdicts.push("unread");
    await server.pass();
    expect(await judgments()).toMatchObject([{ decision: "speak", due: true }]);
    server.die = undefined;
    await halt.stop();
    await halt.end();
    server.ahead = ANSWER_START_MS + SEC;
    await server.pass();
    expect(server.turns).toEqual([]);
    expect(await judgments()).toMatchObject([
      { answer: "not_started", answer_resume: "stopped", due: false },
    ]);
  });

  test("lets go of an overheard post it had decided to answer", async () => {
    const { server } = await diedBeforeAnswering("where is the doc?", {
      overheard: true,
    });
    await halt.stop();
    await halt.end();
    server.ahead = ANSWER_START_MS + SEC;
    await server.pass();
    expect(server.read).toEqual([]);
    expect(server.turns).toEqual([]);
    expect(await heldTexts()).toEqual([]);
  });

  test("lets go of an overheard post not judged yet, which a later turn still reads in Slack", async () => {
    const ts = await posted("where is the doc?", { overheard: true });
    await halt.stop();
    expect(await heldTexts()).toEqual([]);
    const server = serverOf();
    server.ahead = 20 * SEC;
    await server.pass();
    await halt.end();
    await server.pass();
    // Past the time a catch-up takes what was left behind.
    server.ahead = 30 * MIN;
    await server.pass();
    expect(server.read).toEqual([]);
    expect(server.turns).toEqual([]);
    expect(await judgments()).toEqual([]);
    // What a turn's read of the thread withholds, and whose words it hears.
    const place = { teamId: TEAM, channelId: CHANNEL, ts };
    expect(
      await createPostgresConversationReadToolStore(db).withheldAmong(
        workspaceId,
        [place],
      ),
    ).toEqual([]);
    expect(
      (
        await client.query(
          "SELECT author_id FROM slack_post_authors WHERE ts = $1",
          [ts],
        )
      ).rows,
    ).toEqual([{ author_id: "U0PERSON" }]);
    expect(
      (
        await client.query<{ count: string }>(
          "SELECT unlistened_count::text AS count FROM judgment_channel_tallies",
        )
      ).rows,
    ).toEqual([{ count: "1" }]);

    server.ahead = 20 * SEC;
    await posted("and now?", { overheard: true });
    await server.pass();
    expect(server.read).toEqual([["and now?"]]);
    expect(server.turns.map((turn) => turn.body)).toEqual(["and now?"]);
  });

  always(
    "lets go of an overheard post being judged as it is stopped and turned on again",
    async () => {
      await posted("where is the doc?", { overheard: true });
      const server = serverOf();
      server.ahead = 20 * SEC;
      server.judging = async () => {
        await halt.stop();
        await halt.end();
      };
      await server.pass();
      server.judging = undefined;
      server.ahead = 30 * MIN;
      await server.pass();
      expect(server.read).toEqual([["where is the doc?"]]);
      expect(server.turns).toEqual([]);
      expect(await judgments()).toEqual([]);
    },
  );

  test("holds no overheard post whose receipt was under way as it was stopped", async () => {
    await halt.stop();
    const ts = slackTs(Date.now());
    const topic = await topicOf(ts);
    const held = await db.transaction((tx) =>
      holdBufferedInput(
        tx,
        { workspaceId, agentId, teamId: TEAM },
        {
          topicId: topic,
          channelId: CHANNEL,
          ts,
          buffered: { body: "where is the doc?", slackUserId: "U0PERSON" },
        },
      ),
    );
    expect(held.outcome).toBe("not_held");
    expect(await heldTexts()).toEqual([]);
  });

  test("lets go of a turn written and never queued", async () => {
    await posted("deploy?");
    const server = serverOf({ die: "before_queue" });
    await server.pass();
    const [lost] = server.turns;
    if (lost === undefined) throw new Error("no turn was written");
    server.die = undefined;
    await halt.stop();
    await halt.end();
    await createPostgresJudgmentAnswers(db).ended(lost.turnId, false);
    server.ahead = ANSWER_START_MS + SEC;
    server.read.length = 0;
    await server.pass();
    expect(server.read).toEqual([]);
    expect(server.turns).toHaveLength(1);
  });

  test("lets go of a reply waiting for its judgment", async () => {
    await posted("deploy?");
    await halt.stop();
    expect(await heldTexts()).toEqual([]);
    const server = serverOf();
    await server.pass();
    await halt.end();
    await server.pass();
    expect(server.read).toEqual([]);
    expect(server.turns).toEqual([]);
  });

  test("lets go of a reply being judged as it is stopped and turned on again", async () => {
    await posted("deploy?");
    const server = serverOf();
    server.judging = async () => {
      await halt.stop();
      await halt.end();
    };
    await server.pass();
    server.judging = undefined;
    await server.pass();
    expect(server.read).toEqual([["deploy?"]]);
    expect(server.turns).toEqual([]);
  });

  test.each(GIVEN_UP)(
    "gives up a reply left to work (its answer %p), the work closed %s",
    (answer, when) => staysGivenUp(halt, answer, when),
  );

  test("leaves a reply to work going on to its work", async () => {
    await posted("and the changelog?");
    const work = randomUUID();
    await client.query(
      `UPDATE conversation_judgments SET grade = 'm1_to_task',
         work_session_id = $1, rule_decision = 'reply',
         rule_reason = 'default_reply'`,
      [work],
    );
    await halt.stop();
    await halt.end();
    const server = serverOf();
    await server.pass();
    expect(server.read).toEqual([]);
    expect(await judgments()).toMatchObject([
      { grade: "m1_to_task", decision: "quiet", due: false },
    ]);
  });
});

describe("a reply that was to start its thread's proposal", () => {
  async function proposed(): Promise<TaskProposalId> {
    const proposalId = randomUUID() as TaskProposalId;
    const turnId = randomUUID() as ConversationTurnId;
    await client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id,
         conversation_id, topic_id, origin, state, requester_kind, requester_id)
       VALUES ($1, $2, $3, $4, $5, 'm2', 'running', 'agent', $6)`,
      [turnId, workspaceId, agentId, conversationId, topicId, agentId],
    );
    const opened = await createPostgresTaskProposalStore(db).openAtomic({
      proposalId,
      workspaceId,
      agentId,
      conversationId,
      topicId,
      turnId,
      sourceTs: threadTs,
      draft: { goal: "fix the flaky test", doneWhen: "CI", repository: null },
      openForMs: 60 * MIN,
      skip: () => null,
    });
    expect(opened.outcome).toBe("opened");
    return proposalId;
  }
  const states = async () =>
    (
      await client.query<{ state: string }>("SELECT state FROM task_proposals")
    ).rows.map((row) => row.state);

  test("starts it within ten minutes, once, though what came of it was never written", async () => {
    const proposal = await proposed();
    await posted("go ahead");
    const server = serverOf({ die: "before_turn", proposal });
    server.verdicts.push("start", "start", "start");
    await server.pass();
    expect(await states()).toEqual(["open"]);
    server.die = undefined;
    server.ahead = ANSWER_START_MS + SEC;
    await server.pass();
    expect(await states()).toEqual(["started"]);
    server.ahead = 2 * (ANSWER_START_MS + SEC);
    await server.pass();
    expect(server.started).toEqual(["started"]);
    expect(await judgments()).toMatchObject([{ due: false }]);
  });

  test("past ten minutes leaves the proposal open, for its [Start]", async () => {
    const proposal = await proposed();
    await posted("go ahead");
    const server = serverOf({ die: "before_turn", proposal });
    server.verdicts.push("start");
    await server.pass();
    server.die = undefined;
    server.ahead = ANSWER_RESUME_MS + SEC;
    await server.pass();
    expect(server.started).toEqual([]);
    expect(await states()).toEqual(["open"]);
    expect(await judgments()).toMatchObject([
      { answer: "not_started", answer_resume: "too_late", due: false },
    ]);
  });
});
