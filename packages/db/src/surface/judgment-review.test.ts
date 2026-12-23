import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  ConversationViewer,
  StoredTaskProposal,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresJudgmentReviewStore } from "./judgment-review.ts";

let client: PGlite;
let db: Database;

const WORKSPACE = "00000000-0000-4000-8000-0000000000c3";
const AGENT = "00000000-0000-4000-8000-0000000001c3";
const OTHER_AGENT = "00000000-0000-4000-8000-0000000002c3";
const TEAM = "T0REVIEW";
const INSTALL = randomUUID();
const READER = randomUUID();

/** The conversation of each `agent:channel` a test names. */
const conversations = new Map<string, string>();
async function conversation(channel: string, agent = AGENT) {
  const key = `${agent}:${channel}`;
  const known = conversations.get(key);
  if (known !== undefined) return known;
  const id = randomUUID();
  conversations.set(key, id);
  await client.query(
    `INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id)
     VALUES ($1, $2, $3, 'channel', $4, $5)`,
    [id, WORKSPACE, agent, TEAM, channel],
  );
  return id;
}

/** AGENT's judgments, to a person who sees all but the channels in `hidden`. */
const seen = (...hidden: string[]) => ({
  workspaceId: WORKSPACE,
  agentId: AGENT,
  viewer: {
    userId: READER,
    agentIds: [AGENT, OTHER_AGENT],
    presentIn: [...conversations]
      .filter(([key]) => !hidden.some((channel) => key.endsWith(channel)))
      .map(([, id]) => id),
  },
});

beforeEach(async () => {
  conversations.clear();
  client = await migratedPGlite();
  // Only the rows the review reads; foreign keys are not what is under test.
  await client.exec("SET session_replication_role = replica");
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0REVIEW', $3)",
    [INSTALL, WORKSPACE, TEAM],
  );
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

async function judgment(row: {
  channel: string;
  outcome: "judged" | "not_called" | null;
  decision?: "speak" | "quiet";
  reason?: string;
  answer?: string;
  refs?: string[];
  agent?: string;
  judgedAgo?: string;
  /** An exact instant, in place of `judgedAgo`. */
  judgedAt?: Date;
  turnId?: string;
  /** A speak's message, for one with no answer; else the last ref's. */
  target?: string;
}) {
  await client.query(
    `INSERT INTO conversation_judgments (id, workspace_id, agent_id,
      conversation_id, grade, slack_team_id, slack_channel_id, refs,
      prompt_version, outcome, decision, reason, judged_at, rule_decision,
      rule_reason, target_ts, answer, turn_id)
     VALUES ($1, $2, $3, $4, $12, $5, $6, $7, 1, $8, $9, $10,
      CASE WHEN $8::text IS NULL THEN NULL
        ELSE COALESCE($18::timestamptz, now() - $11::interval) END,
      $13, $14, $15, $16, $17)`,
    [
      randomUUID(),
      WORKSPACE,
      row.agent ?? AGENT,
      await conversation(row.channel, row.agent),
      TEAM,
      row.channel,
      row.refs ?? ["100.000001"],
      row.outcome,
      row.outcome === null ? null : (row.decision ?? "quiet"),
      row.outcome === null ? null : (row.reason ?? "human_conversation"),
      row.judgedAgo ?? "1 hour",
      // A batch's is written judged; one still waiting is a reply's.
      row.outcome === null ? "m1_engaged" : "buffer_m1",
      row.outcome === null ? "none" : null,
      row.outcome === null ? "stray_reply" : null,
      // An answer needs a target among the refs and a judged speak.
      row.target ??
        (row.answer === undefined ? null : (row.refs ?? ["100.000001"]).at(-1)),
      row.answer ?? null,
      row.turnId ?? null,
      row.judgedAt ?? null,
    ],
  );
}

/**
 * An unasked turn that decided to propose, with `effect`, and its proposal
 * in `state` when one was posted; a started one's task closed `closed` when
 * given, open when null, or still `closing` when `closing` is set.
 * `replies` names a release that records replies: none came, or a person
 * answered; unnamed, an older release's row.
 */
async function proposingTurn(
  effect: string,
  proposal?: {
    state: string;
    closed?: string | null;
    closing?: boolean;
    replies?: "none" | "answered";
  },
) {
  const turnId = randomUUID();
  const conversationId = randomUUID();
  const topicId = randomUUID();
  await client.query(
    `INSERT INTO conversation_turns (id, workspace_id, agent_id,
      conversation_id, topic_id, origin, state, requester_kind, requester_id,
      decision, task_draft, answer_text, task_effect, ended_at)
     VALUES ($1, $2, $3, $4, $5, 'm2', 'decided', 'agent', $7, 'propose_task',
      '{"goal":"g","done_when":"d"}'::jsonb, 'words', $6, now())`,
    [turnId, WORKSPACE, AGENT, conversationId, topicId, effect, AGENT],
  );
  if (proposal === undefined) return turnId;
  let sessionId: string | null = null;
  if (proposal.closed !== undefined) {
    sessionId = randomUUID();
    await client.query(
      `INSERT INTO sessions (id, workspace_id, owner_id, repository_mode,
        admission_state, task_closed_reason)
       VALUES ($1, $2, 'owner', 'none', $3, $4)`,
      [
        sessionId,
        WORKSPACE,
        proposal.closed === null
          ? "active"
          : proposal.closing
            ? "closing"
            : "closed",
        proposal.closed,
      ],
    );
  }
  const started = proposal.state === "started";
  const ended = proposal.state === "expired" || proposal.state === "withdrawn";
  await client.query(
    `INSERT INTO task_proposals (id, workspace_id, agent_id, conversation_id,
      topic_id, turn_id, source_ts, draft, state, opened_at, expires_at,
      started_by_user_id, started_at, started_session_id, ended_at,
      replies_recorded, first_reply_at)
     VALUES ($1, $2, $3, $4, $5, $6, '100.000001',
      '{"goal":"g","done_when":"d"}'::jsonb, $7, now() - interval '2 hours',
      now() + interval '22 hours', $8, $9, $10, $11, $12,
      CASE WHEN $13 THEN now() - interval '1 hour' END)`,
    [
      randomUUID(),
      WORKSPACE,
      AGENT,
      conversationId,
      topicId,
      turnId,
      proposal.state,
      started ? randomUUID() : null,
      started ? new Date() : null,
      sessionId,
      ended ? new Date() : null,
      proposal.replies !== undefined,
      proposal.replies === "answered",
    ],
  );
  return turnId;
}

async function binding(channel: string, kind: string, cap?: number) {
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
      installation_id, external_surface_id, surface_kind, mode, listen,
      ceiling_actions, ceiling_disclosure, status, m1_judgments_per_hour)
     VALUES ($1, $2, $3, 'slack', $4, $5, $6, 'on', 'free', '{}', 'full',
      'ready', $7)`,
    [randomUUID(), WORKSPACE, AGENT, INSTALL, channel, kind, cap ?? 12],
  );
}

const since = () => new Date(Date.now() - 7 * 86_400_000);

test("the tallies are the judged rows of the window, per channel, reason and decision", async () => {
  await binding("C0PUBLIC", "public_channel", 5);
  await binding("G0PRIVATE", "private_channel");
  await judgment({
    channel: "C0PUBLIC",
    outcome: "judged",
    decision: "speak",
    reason: "needs_agent",
  });
  await judgment({
    channel: "C0PUBLIC",
    outcome: "judged",
    decision: "speak",
    reason: "needs_agent",
  });
  await judgment({ channel: "C0PUBLIC", outcome: "judged" });
  await judgment({
    channel: "C0PUBLIC",
    outcome: "not_called",
    reason: "rate_limited",
  });
  await judgment({ channel: "G0PRIVATE", outcome: "judged" });
  await judgment({
    channel: "C0LOOSE",
    outcome: "not_called",
    reason: "budget_refused",
  });
  // Not counted: waiting for its judge, past the window, another agent's.
  await judgment({ channel: "C0PUBLIC", outcome: null });
  await judgment({
    channel: "C0PUBLIC",
    outcome: "judged",
    judgedAgo: "8 days",
  });
  await judgment({
    channel: "C0PUBLIC",
    outcome: "judged",
    agent: OTHER_AGENT,
  });
  const store = createPostgresJudgmentReviewStore(db);
  const rows = await store.tallies({
    ...seen(),
    since: since(),
  });
  const sorted = [...rows].sort((a, b) =>
    `${a.channelId}${a.reason}`.localeCompare(`${b.channelId}${b.reason}`),
  );
  expect(sorted).toEqual([
    {
      teamId: TEAM,
      channelId: "C0LOOSE",
      channelKind: null,
      m1JudgmentsPerHour: null,
      reason: "budget_refused",
      decision: "quiet",
      count: 1,
    },
    {
      teamId: TEAM,
      channelId: "C0PUBLIC",
      channelKind: "public_channel",
      m1JudgmentsPerHour: 5,
      reason: "human_conversation",
      decision: "quiet",
      count: 1,
    },
    {
      teamId: TEAM,
      channelId: "C0PUBLIC",
      channelKind: "public_channel",
      m1JudgmentsPerHour: 5,
      reason: "needs_agent",
      decision: "speak",
      count: 2,
    },
    {
      teamId: TEAM,
      channelId: "C0PUBLIC",
      channelKind: "public_channel",
      m1JudgmentsPerHour: 5,
      reason: "rate_limited",
      decision: "quiet",
      count: 1,
    },
    {
      teamId: TEAM,
      channelId: "G0PRIVATE",
      channelKind: "private_channel",
      m1JudgmentsPerHour: 12,
      reason: "human_conversation",
      decision: "quiet",
      count: 1,
    },
  ]);
  // The SQL count agrees with the rows the window holds.
  const total = await client.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM conversation_judgments WHERE agent_id = $1 AND outcome IS NOT NULL AND judged_at > now() - interval '7 days'",
    [AGENT],
  );
  expect(rows.reduce((sum, row) => sum + row.count, 0)).toBe(
    total.rows[0]?.n ?? -1,
  );
});

test("the recent list is newest first, each with the last message's ts", async () => {
  await judgment({
    channel: "C0PUBLIC",
    outcome: "judged",
    refs: ["100.000001", "100.000009"],
    judgedAgo: "2 hours",
  });
  await judgment({
    channel: "C0PUBLIC",
    outcome: "not_called",
    reason: "budget_refused",
    refs: ["100.000010"],
    judgedAgo: "1 hour",
  });
  const store = createPostgresJudgmentReviewStore(db);
  const items = await store.recent({
    ...seen(),
    since: since(),
    limit: 50,
  });
  expect(items.map((item) => [item.ts, item.outcome, item.reason])).toEqual([
    ["100.000010", "not_called", "budget_refused"],
    ["100.000009", "judged", "human_conversation"],
  ]);
  expect(Object.keys(items[0] ?? {}).sort()).toEqual([
    "answer",
    "channelId",
    "decision",
    "grade",
    "id",
    "judgedAt",
    "outcome",
    "proposal",
    "reason",
    "teamId",
    "ts",
  ]);
  expect(items.map((item) => item.proposal)).toEqual([null, null]);
});

test("no row and no count of any read tells of a channel the viewer may not see", async () => {
  await binding("C0PUBLIC", "public_channel");
  await binding("G0PRIVATE", "private_channel");
  const settled = new Date(Date.now() - 2 * DAY_MS);
  for (const channel of ["C0PUBLIC", "G0PRIVATE", "C0UNKNOWN"]) {
    await judgment({
      channel,
      outcome: "judged",
      decision: "speak",
      reason: "needs_agent",
      answer: "no_reply",
      turnId: await proposingTurn("proposed", { state: "expired" }),
    });
    await shadowSpeak("600.000001", settled, channel);
    await droppedTally(channel, 1, 1);
  }
  const store = createPostgresJudgmentReviewStore(db);
  const read = async (viewer: ConversationViewer) => {
    const input = { ...speechWindow(), viewer };
    const channels = (rows: { channelId: string }[]) =>
      [...new Set(rows.map((row) => row.channelId))].sort();
    return {
      tallies: channels(await store.tallies(input)),
      dropped: channels(await store.droppedTallies(input)),
      recent: channels(await store.recent({ ...input, limit: 50 })),
      proposals: (await store.proposalTallies(input))[0]?.count ?? 0,
      speak: (await store.shadowSpeech(input)).speak,
    };
  };
  const only = (...channels: string[]) => ({
    tallies: channels,
    dropped: channels,
    recent: channels,
    proposals: channels.length,
    speak: channels.length,
  });
  const { viewer } = seen();
  expect(await read({ ...viewer, presentIn: [] })).toEqual(only("C0PUBLIC"));
  expect(
    await read({ ...viewer, presentIn: [await conversation("G0PRIVATE")] }),
  ).toEqual(only("C0PUBLIC", "G0PRIVATE"));
  expect(await read({ ...viewer, agentIds: [], presentIn: [] })).toEqual(
    only(),
  );
  expect(await read({ ...viewer, userId: null })).toEqual(only());
});

test("a judgment whose turn proposed carries the proposal, its state and the started task's close; the window's proposals are tallied by both", async () => {
  const at = (ago: string, turnId: string, ts: string) =>
    judgment({
      channel: "C0PUBLIC",
      outcome: "judged",
      decision: "speak",
      reason: "needs_agent",
      answer: "no_reply",
      refs: [ts],
      judgedAgo: ago,
      turnId,
    });
  await at("6 hours", await proposingTurn("open_work"), "100.000001");
  await at(
    "5 hours",
    await proposingTurn("proposed", { state: "open" }),
    "100.000002",
  );
  await at(
    "4 hours",
    await proposingTurn("proposed", { state: "started" }),
    "100.000003",
  );
  await at(
    "3 hours",
    await proposingTurn("proposed", { state: "started", closed: null }),
    "100.000004",
  );
  await at(
    "2 hours",
    await proposingTurn("proposed", { state: "started", closed: "failed" }),
    "100.000005",
  );
  await at(
    "1 hour",
    await proposingTurn("proposed", { state: "expired" }),
    "100.000006",
  );
  // Expired under a release that records replies: no person wrote, then one
  // did.
  await at(
    "30 minutes",
    await proposingTurn("proposed", { state: "expired", replies: "none" }),
    "100.000009",
  );
  await at(
    "20 minutes",
    await proposingTurn("proposed", { state: "expired", replies: "answered" }),
    "100.000010",
  );
  // Outside the window: listed nowhere, counted nowhere.
  await at(
    "8 days",
    await proposingTurn("proposed", { state: "expired" }),
    "100.000007",
  );
  // A judgment with no turn has no proposal.
  await judgment({
    channel: "C0PUBLIC",
    outcome: "judged",
    refs: ["100.000008"],
  });
  const store = createPostgresJudgmentReviewStore(db);
  const input = { ...seen(), since: since() };
  const items = await store.recent({ ...input, limit: 50 });
  const proposed = (
    state: StoredTaskProposal["state"],
    taskClosedReason: StoredTaskProposal["taskClosedReason"],
    unanswered = false,
  ): StoredTaskProposal => ({
    effect: "proposed",
    state,
    taskClosedReason,
    unanswered,
  });
  expect(items.map((item) => [item.ts, item.proposal])).toEqual([
    ["100.000010", proposed("expired", null)],
    ["100.000009", proposed("expired", null, true)],
    ["100.000008", null],
    ["100.000006", proposed("expired", null)],
    ["100.000005", proposed("started", "failed")],
    ["100.000004", proposed("started", null)],
    ["100.000003", proposed("started", null)],
    ["100.000002", proposed("open", null)],
    [
      "100.000001",
      {
        effect: "open_work",
        state: null,
        taskClosedReason: null,
        unanswered: false,
      },
    ],
  ]);
  const tallies = await store.proposalTallies(input);
  expect(
    [...tallies].sort((a, b) =>
      `${a.state}${a.taskClosedReason}${a.unanswered}`.localeCompare(
        `${b.state}${b.taskClosedReason}${b.unanswered}`,
      ),
    ),
  ).toEqual([
    { state: "expired", taskClosedReason: null, unanswered: false, count: 2 },
    { state: "expired", taskClosedReason: null, unanswered: true, count: 1 },
    { state: "open", taskClosedReason: null, unanswered: false, count: 1 },
    {
      state: "started",
      taskClosedReason: "failed",
      unanswered: false,
      count: 1,
    },
    { state: "started", taskClosedReason: null, unanswered: false, count: 2 },
  ]);
  // Another agent's window holds none of them.
  expect(
    await store.proposalTallies({ ...input, agentId: OTHER_AGENT }),
  ).toEqual([]);
});

test("a started proposal whose task is closing reads that task's close like a closed one's", async () => {
  const at = async (
    ts: string,
    closed: string,
    closing: boolean,
  ): Promise<void> =>
    judgment({
      channel: "C0PUBLIC",
      outcome: "judged",
      decision: "speak",
      reason: "needs_agent",
      answer: "no_reply",
      refs: [ts],
      turnId: await proposingTurn("proposed", {
        state: "started",
        closed,
        closing,
      }),
    });
  await at("100.000001", "failed", true);
  await at("100.000002", "failed", false);
  await at("100.000003", "completed", true);
  const store = createPostgresJudgmentReviewStore(db);
  const tallies = await store.proposalTallies({
    ...seen(),
    since: since(),
  });
  expect(
    [...tallies].sort((a, b) =>
      `${a.taskClosedReason}`.localeCompare(`${b.taskClosedReason}`),
    ),
  ).toEqual([
    {
      state: "started",
      taskClosedReason: "completed",
      unanswered: false,
      count: 1,
    },
    {
      state: "started",
      taskClosedReason: "failed",
      unanswered: false,
      count: 2,
    },
  ]);
});

test("the window is open at its start: a record judged exactly at `since` is outside, one a millisecond later inside", async () => {
  const edge = new Date("2026-12-01T00:00:00.000Z");
  for (const [ts, judgedAt] of [
    ["100.000001", edge],
    ["100.000002", new Date(edge.getTime() + 1)],
  ] as const) {
    await judgment({
      channel: "C0PUBLIC",
      outcome: "judged",
      decision: "speak",
      reason: "needs_agent",
      answer: "no_reply",
      refs: [ts],
      judgedAt,
      turnId: await proposingTurn("proposed", { state: "expired" }),
    });
  }
  const store = createPostgresJudgmentReviewStore(db);
  const input = { ...seen(), since: edge };
  expect((await store.tallies(input)).map((row) => row.count)).toEqual([1]);
  expect(
    (await store.recent({ ...input, limit: 50 })).map((item) => item.ts),
  ).toEqual(["100.000002"]);
  expect(await store.proposalTallies(input)).toEqual([
    { state: "expired", taskClosedReason: null, unanswered: false, count: 1 },
  ]);
});

test("a voided record is neither counted nor listed: it has no result", async () => {
  await judgment({ channel: "C0VOID", outcome: "judged" });
  await client.query(
    `INSERT INTO conversation_judgments (id, workspace_id, agent_id,
      conversation_id, grade, slack_team_id, slack_channel_id, refs,
      prompt_version, outcome, reason, judged_at)
     VALUES ($1, $2, $3, $4, 'buffer_m1', $5, 'C0VOID', '{}', 1, 'voided',
      'voided_by_delete', now())`,
    [randomUUID(), WORKSPACE, AGENT, await conversation("C0VOID"), TEAM],
  );
  const store = createPostgresJudgmentReviewStore(db);
  const input = { ...seen(), since: since() };
  expect(
    (await store.tallies(input)).map((row) => [row.reason, row.count]),
  ).toEqual([["human_conversation", 1]]);
  expect(
    (
      await store.recent({
        ...input,
        // The newer voided row takes no place in the list's limit.
        limit: 1,
      })
    ).map((item) => item.outcome),
  ).toEqual(["judged"]);
});

test("recent with a reason is that reason's records only, newest first, inside the same limit", async () => {
  for (const [reason, ago] of [
    ["human_conversation", "4 hours"],
    ["needs_agent", "3 hours"],
    ["human_conversation", "2 hours"],
    ["unclear", "90 minutes"],
    ["human_conversation", "1 hour"],
  ] as const) {
    await judgment({
      channel: "C0PUBLIC",
      outcome: "judged",
      reason,
      judgedAgo: ago,
    });
  }
  // A channel the reader may not see.
  await judgment({ channel: "C0OTHER", outcome: "judged" });
  const store = createPostgresJudgmentReviewStore(db);
  const input = {
    ...seen("C0OTHER"),
    since: since(),
  };
  const ago = (items: { judgedAt: Date }[]) =>
    items.map((item) =>
      Math.round((Date.now() - item.judgedAt.getTime()) / 3_600_000),
    );
  const filtered = await store.recent({
    ...input,
    reason: "human_conversation",
    limit: 50,
  });
  expect(filtered.map((item) => item.reason)).toEqual([
    "human_conversation",
    "human_conversation",
    "human_conversation",
  ]);
  expect(ago(filtered)).toEqual([1, 2, 4]);
  // The limit counts the filtered records, not the unfiltered ones.
  expect(
    ago(
      await store.recent({ ...input, reason: "human_conversation", limit: 2 }),
    ),
  ).toEqual([1, 2]);
  expect(
    (await store.recent({ ...input, reason: "needs_agent", limit: 50 })).length,
  ).toBe(1);
  expect(
    await store.recent({ ...input, reason: "rate_limited", limit: 50 }),
  ).toEqual([]);
  // No reason: every record of the channel, as before.
  expect((await store.recent({ ...input, limit: 50 })).length).toBe(5);
});

test("recent with an answer is that answer's records only, alone or with a reason, newest first inside the limit", async () => {
  for (const [reason, answer, ago] of [
    ["needs_agent", "replied", "4 hours"],
    ["needs_agent", "no_reply", "3 hours"],
    ["needs_agent", "replied", "2 hours"],
    ["unclear", "replied", "90 minutes"],
    ["needs_agent", "replied", "1 hour"],
  ] as const) {
    await judgment({
      channel: "C0PUBLIC",
      outcome: "judged",
      decision: "speak",
      reason,
      answer,
      judgedAgo: ago,
    });
  }
  // A quiet record has no answer, and neither has a speak of a shadow rollout.
  await judgment({
    channel: "C0PUBLIC",
    outcome: "judged",
    judgedAgo: "30 minutes",
  });
  await judgment({
    channel: "C0PUBLIC",
    outcome: "judged",
    decision: "speak",
    judgedAgo: "20 minutes",
  });
  const store = createPostgresJudgmentReviewStore(db);
  const input = {
    ...seen("C0OTHER"),
    since: since(),
  };
  const hours = (items: { judgedAt: Date }[]) =>
    items.map((item) =>
      Math.round((Date.now() - item.judgedAt.getTime()) / 3_600_000),
    );
  const replied = await store.recent({
    ...input,
    answer: "replied",
    limit: 50,
  });
  expect(replied.map((item) => item.answer)).toEqual([
    "replied",
    "replied",
    "replied",
    "replied",
  ]);
  expect(hours(replied)).toEqual([1, 2, 2, 4]);
  // The limit counts the filtered records, not the unfiltered ones.
  expect(
    hours(await store.recent({ ...input, answer: "replied", limit: 2 })),
  ).toEqual([1, 2]);
  expect(
    (
      await store.recent({
        ...input,
        answer: "replied",
        reason: "unclear",
        limit: 50,
      })
    ).length,
  ).toBe(1);
  expect(
    (await store.recent({ ...input, answer: "no_reply", limit: 50 })).map(
      (item) => item.answer,
    ),
  ).toEqual(["no_reply"]);
  expect(
    await store.recent({ ...input, answer: "not_started", limit: 50 }),
  ).toEqual([]);
  // No answer: every record, the unanswered ones with a null.
  const every = await store.recent({ ...input, limit: 50 });
  expect(every.length).toBe(7);
  expect(every.filter((item) => item.answer === null).length).toBe(2);
});

async function droppedTally(
  channel: string,
  unlistened: number,
  unjudged: number,
  agent = AGENT,
) {
  await conversation(channel, agent);
  await client.query(
    `INSERT INTO judgment_channel_tallies (workspace_id, agent_id,
       slack_team_id, slack_channel_id, unlistened_count, unjudged_count,
       updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, now() - interval '30 days')`,
    [WORKSPACE, agent, TEAM, channel, unlistened, unjudged],
  );
}

test("the dropped tallies are the agent's channels with any of either kind, with their channel's kind, whatever their age", async () => {
  await binding("C0PUBLIC", "public_channel", 5);
  await droppedTally("C0PUBLIC", 4, 2);
  await droppedTally("C0GONE", 1, 0);
  await droppedTally("C0DISK", 0, 8);
  // Not read: none dropped either way (only other tallies), another agent's.
  await droppedTally("C0NONE", 0, 0);
  await droppedTally("C0PUBLIC", 9, 9, OTHER_AGENT);
  const store = createPostgresJudgmentReviewStore(db);
  const rows = await store.droppedTallies(seen());
  expect(
    [...rows].sort((a, b) => a.channelId.localeCompare(b.channelId)),
  ).toEqual([
    {
      teamId: TEAM,
      channelId: "C0DISK",
      channelKind: null,
      m1JudgmentsPerHour: null,
      unlistened: 0,
      unjudged: 8,
    },
    {
      teamId: TEAM,
      channelId: "C0GONE",
      channelKind: null,
      m1JudgmentsPerHour: null,
      unlistened: 1,
      unjudged: 0,
    },
    {
      teamId: TEAM,
      channelId: "C0PUBLIC",
      channelKind: "public_channel",
      m1JudgmentsPerHour: 5,
      unlistened: 4,
      unjudged: 2,
    },
  ]);
});

const DAY_MS = 86_400_000;
let mentionCount = 0;

/**
 * A person's mention of the agent at `at` in the thread `thread` starts: by
 * a conversation turn (`turn`), or by the path before the layer, which a
 * shadow rollout keeps, as a session's input (`session`).
 */
async function mention(m: {
  channel: string;
  thread: string;
  at: Date;
  path: "turn" | "session";
  agent?: string;
  kind?: "mention" | "reply";
}) {
  const agent = m.agent ?? AGENT;
  const topicId = randomUUID();
  mentionCount += 1;
  const ts = `400.${String(mentionCount).padStart(6, "0")}`;
  await client.query(
    `INSERT INTO conversation_topics (id, workspace_id, agent_id,
      conversation_id, conversation_kind, slack_team_id, slack_channel_id,
      slack_thread_ts)
     VALUES ($1, $2, $3, $4, 'channel', $5, $6, $7)`,
    [topicId, WORKSPACE, agent, randomUUID(), TEAM, m.channel, m.thread],
  );
  let turnId: string | null = null;
  let sessionId: string | null = null;
  if (m.path === "turn") {
    turnId = randomUUID();
    await client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id,
        conversation_id, topic_id, origin, state, requester_kind, requester_id)
       VALUES ($1, $2, $3, $4, $5, 'm2', 'running', 'user', $6)`,
      [turnId, WORKSPACE, agent, randomUUID(), topicId, randomUUID()],
    );
  } else {
    sessionId = randomUUID();
    await client.query(
      `INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
        seq, slack_team_id, slack_channel_id, slack_ts, requester_kind,
        requester_id, turn_id)
       VALUES ($1, $2, $3, $4, 1, $5, $6, $7, 'user', $8, 1)`,
      [
        randomUUID(),
        WORKSPACE,
        agent,
        topicId,
        TEAM,
        m.channel,
        ts,
        randomUUID(),
      ],
    );
  }
  await client.query(
    `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
      channel_id, ts, kind, conversation_turn_id, session_id, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      WORKSPACE,
      agent,
      TEAM,
      m.channel,
      ts,
      m.kind ?? "mention",
      turnId,
      sessionId,
      m.at,
    ],
  );
}

const speechWindow = () => ({
  ...seen(),
  since: since(),
  settledBefore: new Date(Date.now() - DAY_MS),
  calledWithinMs: DAY_MS,
});

/** A speak under the shadow rollout: its message named, no turn, no answer. */
const shadowSpeak = (target: string, judgedAt: Date, channel = "C0PUBLIC") =>
  judgment({
    channel,
    outcome: "judged",
    decision: "speak",
    reason: "needs_agent",
    refs: [target],
    target,
    judgedAt,
  });

test("a shadow speak counts as called when a person mentions the agent in the thread its message starts, by a turn or by a session", async () => {
  const judged = new Date(Date.now() - 3 * DAY_MS);
  const later = new Date(judged.getTime() + 3_600_000);
  await shadowSpeak("200.000001", judged);
  await mention({
    channel: "C0PUBLIC",
    thread: "200.000001",
    at: later,
    path: "turn",
  });
  await shadowSpeak("200.000002", judged);
  await mention({
    channel: "C0PUBLIC",
    thread: "200.000002",
    at: later,
    path: "session",
  });
  // Nobody called; a mention in another thread; the same thread's ts in
  // another channel; another agent's mention; a reply, not a call.
  await shadowSpeak("200.000003", judged);
  await shadowSpeak("200.000004", judged);
  await mention({
    channel: "C0PUBLIC",
    thread: "200.000099",
    at: later,
    path: "turn",
  });
  await shadowSpeak("200.000005", judged);
  await mention({
    channel: "C0OTHER",
    thread: "200.000005",
    at: later,
    path: "turn",
  });
  await shadowSpeak("200.000006", judged);
  await mention({
    channel: "C0PUBLIC",
    thread: "200.000006",
    at: later,
    path: "turn",
    agent: OTHER_AGENT,
  });
  await shadowSpeak("200.000007", judged);
  await mention({
    channel: "C0PUBLIC",
    thread: "200.000007",
    at: later,
    path: "session",
    kind: "reply",
  });
  const store = createPostgresJudgmentReviewStore(db);
  expect(await store.shadowSpeech(speechWindow())).toEqual({
    speak: 7,
    speakCalled: 2,
    quietCalled: 0,
  });
});

test("a shadow speak over several messages opens the thread of its target only, not of the other messages it read", async () => {
  const judged = new Date(Date.now() - 3 * DAY_MS);
  const later = new Date(judged.getTime() + 3_600_000);
  const speak = (refs: string[], target: string) =>
    judgment({
      channel: "C0PUBLIC",
      outcome: "judged",
      decision: "speak",
      reason: "needs_agent",
      refs,
      target,
      judgedAt: judged,
    });
  // A mention in a thread the speak read but did not answer is not its call.
  await speak(["210.000001", "210.000002"], "210.000002");
  await mention({
    channel: "C0PUBLIC",
    thread: "210.000001",
    at: later,
    path: "turn",
  });
  // The same shape, called in the thread of its target.
  await speak(["210.000011", "210.000012"], "210.000012");
  await mention({
    channel: "C0PUBLIC",
    thread: "210.000012",
    at: later,
    path: "turn",
  });
  const store = createPostgresJudgmentReviewStore(db);
  expect(await store.shadowSpeech(speechWindow())).toEqual({
    speak: 2,
    speakCalled: 1,
    quietCalled: 0,
  });
});

test("a mention counts only after the judgment and up to a day after it, that instant included", async () => {
  const judged = new Date(Date.now() - 3 * DAY_MS);
  const at = (ms: number) => new Date(judged.getTime() + ms);
  for (const [target, offset] of [
    ["200.000011", DAY_MS],
    ["200.000012", DAY_MS + 1],
    ["200.000013", 0],
    ["200.000014", -60_000],
  ] as const) {
    await shadowSpeak(target, judged);
    await mention({
      channel: "C0PUBLIC",
      thread: target,
      at: at(offset),
      path: "turn",
    });
  }
  const store = createPostgresJudgmentReviewStore(db);
  expect(await store.shadowSpeech(speechWindow())).toEqual({
    speak: 4,
    speakCalled: 1,
    quietCalled: 0,
  });
});

test("a quiet judgment counts as called when a person mentions the agent in a thread one of its messages starts", async () => {
  const judged = new Date(Date.now() - 2 * DAY_MS);
  const later = new Date(judged.getTime() + 3_600_000);
  await judgment({
    channel: "C0PUBLIC",
    outcome: "judged",
    refs: ["300.000001", "300.000002"],
    judgedAt: judged,
  });
  await mention({
    channel: "C0PUBLIC",
    thread: "300.000002",
    at: later,
    path: "session",
  });
  await judgment({
    channel: "C0PUBLIC",
    outcome: "judged",
    refs: ["300.000003"],
    judgedAt: judged,
  });
  // Not judged by the model: no judgment to weigh, called or not.
  await judgment({
    channel: "C0PUBLIC",
    outcome: "not_called",
    reason: "budget_refused",
    refs: ["300.000004"],
    judgedAt: judged,
  });
  await mention({
    channel: "C0PUBLIC",
    thread: "300.000004",
    at: later,
    path: "session",
  });
  const store = createPostgresJudgmentReviewStore(db);
  expect(await store.shadowSpeech(speechWindow())).toEqual({
    speak: 0,
    speakCalled: 0,
    quietCalled: 1,
  });
});

test("a speak the rollout on acted on, one not settled a day, and one before the window are not counted", async () => {
  const judged = new Date(Date.now() - 3 * DAY_MS);
  const later = new Date(judged.getTime() + 3_600_000);
  const called = (thread: string, at = later) =>
    mention({ channel: "C0PUBLIC", thread, at, path: "turn" });
  // On: its turn was made, or why none was is written.
  await judgment({
    channel: "C0PUBLIC",
    outcome: "judged",
    decision: "speak",
    reason: "needs_agent",
    answer: "replied",
    refs: ["500.000001"],
    turnId: randomUUID(),
    judgedAt: judged,
  });
  await called("500.000001");
  await judgment({
    channel: "C0PUBLIC",
    outcome: "judged",
    decision: "speak",
    reason: "needs_agent",
    answer: "not_started",
    refs: ["500.000002"],
    judgedAt: judged,
  });
  await called("500.000002");
  // On, its turn queued and not ended: a turn, no answer yet.
  await judgment({
    channel: "C0PUBLIC",
    outcome: "judged",
    decision: "speak",
    reason: "needs_agent",
    refs: ["500.000006"],
    target: "500.000006",
    turnId: randomUUID(),
    judgedAt: judged,
  });
  await called("500.000006");
  await shadowSpeak("500.000003", new Date(Date.now() - 3_600_000));
  await called("500.000003", new Date(Date.now() - 60_000));
  await shadowSpeak("500.000004", new Date(Date.now() - 8 * DAY_MS));
  await called("500.000004", new Date(Date.now() - 8 * DAY_MS + 3_600_000));
  // The one that counts, so the store is seen to count at all.
  await shadowSpeak("500.000005", judged);
  const store = createPostgresJudgmentReviewStore(db);
  expect(await store.shadowSpeech(speechWindow())).toEqual({
    speak: 1,
    speakCalled: 0,
    quietCalled: 0,
  });
  // Another agent's window holds none of them.
  expect(
    await store.shadowSpeech({ ...speechWindow(), agentId: OTHER_AGENT }),
  ).toEqual({ speak: 0, speakCalled: 0, quietCalled: 0 });
});
