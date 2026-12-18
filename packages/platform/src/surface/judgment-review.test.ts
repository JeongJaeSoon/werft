import { describe, expect, test } from "bun:test";
import {
  type AuthorizationDecision,
  type ConversationJudgmentId,
  conversationJudgmentIdSchema,
} from "@werft-ai/contracts";
import { testCaller } from "@werft-ai/testkit/callers";
import { type Caller, SessionServiceError } from "../access-control/index.ts";
import {
  createJudgmentReviewService,
  type DroppedTallyRow,
  type JudgmentReviewItem,
  type JudgmentTallyRow,
  type ShadowSpeechTally,
  type TaskProposalTallyRow,
} from "./judgment-review.ts";

const WORKSPACE = "019a0000-0000-7000-8000-000000000011";
const AGENT = "019a0000-0000-7000-8000-000000000012";
const USER = "019a0000-0000-7000-8000-000000000013";
const TEAM = "T0REVIEW";
const NOW = new Date("2026-11-25T00:00:00.000Z");

const person: Caller = {
  ...testCaller(WORKSPACE),
  actor: {
    principal: { kind: "user", id: USER },
    userId: USER,
    workspaceId: WORKSPACE,
    apiKeyId: null,
  },
};
const judgmentId = (n: number): ConversationJudgmentId =>
  conversationJudgmentIdSchema.parse(
    `019a0000-0000-7000-8000-${String(n).padStart(12, "0")}`,
  );

const tally = (
  channelId: string,
  channelKind: JudgmentTallyRow["channelKind"],
  rest: Partial<JudgmentTallyRow> = {},
): JudgmentTallyRow => ({
  teamId: TEAM,
  channelId,
  channelKind,
  m1JudgmentsPerHour: channelKind === null ? null : 12,
  reason: "human_conversation",
  decision: "quiet",
  count: 1,
  ...rest,
});

const item = (n: number, channelId: string): JudgmentReviewItem => ({
  id: judgmentId(n),
  grade: "buffer_m1",
  teamId: TEAM,
  channelId,
  ts: `1764000000.00000${n}`,
  outcome: "judged",
  decision: "quiet",
  reason: "human_conversation",
  answer: null,
  proposal: null,
  judgedAt: NOW,
});

function service(options: {
  tallies: JudgmentTallyRow[];
  allow?: boolean;
  proposals?: TaskProposalTallyRow[];
  proposal?: JudgmentReviewItem["proposal"];
  dropped?: DroppedTallyRow[];
  speech?: ShadowSpeechTally;
}) {
  const listed: string[][] = [];
  const reasons: (string | undefined)[] = [];
  const answers: (string | undefined)[] = [];
  const proposalReads: unknown[] = [];
  const speechReads: unknown[] = [];
  const review = createJudgmentReviewService({
    authorization: {
      authorize: async () =>
        (options.allow === false
          ? { outcome: "deny", reason_code: "role", effective_scopes: [] }
          : {
              outcome: "allow",
              reason_code: "ok",
            }) as unknown as AuthorizationDecision,
    },
    store: {
      now: async () => NOW,
      tallies: async () => options.tallies,
      droppedTallies: async () => options.dropped ?? [],
      recent: async (input) => {
        listed.push(input.channels.map((channel) => channel.channelId));
        reasons.push(input.reason);
        answers.push(input.answer);
        return input.channels.map((channel, index) => ({
          ...item(index + 1, channel.channelId),
          proposal: options.proposal ?? null,
        }));
      },
      proposalTallies: async (input) => {
        proposalReads.push(input);
        return options.proposals ?? [];
      },
      shadowSpeech: async (input) => {
        speechReads.push(input);
        return options.speech ?? { speak: 0, speakCalled: 0, quietCalled: 0 };
      },
    },
  });
  return { review, listed, reasons, answers, proposalReads, speechReads };
}

describe("who sees M1's shadow records (a1/S3)", () => {
  test("counts add up per channel: judgments, speak, and reasons most first", async () => {
    const { review } = service({
      tallies: [
        tally("C0PUBLIC", "public_channel", { count: 2 }),
        tally("C0PUBLIC", "public_channel", {
          reason: "needs_agent",
          decision: "speak",
          count: 3,
        }),
        tally("C0PUBLIC", "public_channel", {
          reason: "rate_limited",
          count: 1,
        }),
      ],
    });
    const read = await review.getSlackJudgments(person, AGENT);
    expect(read.window_days).toBe(7);
    expect(read.since).toBe("2026-11-18T00:00:00.000Z");
    expect(read.channels).toEqual([
      {
        slack_team_id: TEAM,
        channel_id: "C0PUBLIC",
        channel_kind: "public_channel",
        m1_judgments_per_hour: 12,
        judgments: 6,
        speak: 3,
        reasons: [
          { reason: "needs_agent", count: 3 },
          { reason: "human_conversation", count: 2 },
          { reason: "rate_limited", count: 1 },
        ],
        unlistened_dropped: 0,
        unjudged_dropped: 0,
      },
    ]);
    // A link and codes only: no text of any message.
    expect(read.recent).toEqual([
      {
        id: judgmentId(1),
        grade: "buffer_m1",
        slack_team_id: TEAM,
        channel_id: "C0PUBLIC",
        ts: "1764000000.000001",
        url: "https://slack.com/archives/C0PUBLIC/p1764000000000001",
        outcome: "judged",
        decision: "quiet",
        reason: "human_conversation",
        answer: null,
        proposal: null,
        judged_at: NOW.toISOString(),
      },
    ]);
    expect(read.proposals).toEqual({ count: 0, results: [] });
  });

  test("posts dropped as listening stopped or with no judgment join their channel's row, and a channel with no judgment in the window gets a row of its own", async () => {
    const { review, listed } = service({
      tallies: [tally("C0PUBLIC", "public_channel", { count: 2 })],
      dropped: [
        {
          teamId: TEAM,
          channelId: "C0PUBLIC",
          channelKind: "public_channel",
          m1JudgmentsPerHour: 12,
          unlistened: 4,
          unjudged: 6,
        },
        {
          teamId: TEAM,
          channelId: "C0QUIET",
          channelKind: null,
          m1JudgmentsPerHour: null,
          unlistened: 3,
          unjudged: 0,
        },
      ],
    });
    const read = await review.getSlackJudgments(person, AGENT);
    expect(read.channels).toEqual([
      {
        slack_team_id: TEAM,
        channel_id: "C0PUBLIC",
        channel_kind: "public_channel",
        m1_judgments_per_hour: 12,
        judgments: 2,
        speak: 0,
        reasons: [{ reason: "human_conversation", count: 2 }],
        unlistened_dropped: 4,
        unjudged_dropped: 6,
      },
      {
        slack_team_id: TEAM,
        channel_id: "C0QUIET",
        channel_kind: null,
        m1_judgments_per_hour: null,
        judgments: 0,
        speak: 0,
        reasons: [],
        unlistened_dropped: 3,
        unjudged_dropped: 0,
      },
    ]);
    expect(listed).toEqual([["C0PUBLIC", "C0QUIET"]]);
  });

  test("a proposing judgment carries its proposal and result; the window's proposals are counted by result, most first", async () => {
    const { review, proposalReads } = service({
      tallies: [tally("C0PUBLIC", "public_channel")],
      proposal: {
        effect: "proposed",
        state: "started",
        taskClosedReason: "failed",
        unanswered: false,
      },
      proposals: [
        { state: "open", taskClosedReason: null, unanswered: true, count: 1 },
        {
          state: "started",
          taskClosedReason: null,
          unanswered: false,
          count: 1,
        },
        {
          state: "started",
          taskClosedReason: "completed",
          unanswered: false,
          count: 2,
        },
        {
          state: "started",
          taskClosedReason: "abandoned",
          unanswered: false,
          count: 1,
        },
        {
          state: "expired",
          taskClosedReason: null,
          unanswered: false,
          count: 2,
        },
        {
          state: "expired",
          taskClosedReason: null,
          unanswered: true,
          count: 1,
        },
        {
          state: "withdrawn",
          taskClosedReason: null,
          unanswered: true,
          count: 1,
        },
      ],
    });
    const read = await review.getSlackJudgments(person, AGENT);
    expect(read.recent.map((row) => row.proposal)).toEqual([
      { effect: "proposed", state: "started", result: "failed" },
    ]);
    expect(read.proposals).toEqual({
      count: 9,
      results: [
        { result: "started", count: 2 },
        { result: "expired", count: 2 },
        { result: "completed", count: 2 },
        { result: "ignored", count: 1 },
      ],
    });
    expect(proposalReads).toEqual([
      {
        workspaceId: WORKSPACE,
        agentId: AGENT,
        since: new Date("2026-11-18T00:00:00.000Z"),
      },
    ]);
  });

  test("the results run from the most counted to the least, whatever order the store gave them in", async () => {
    const { review } = service({
      tallies: [tally("C0PUBLIC", "public_channel")],
      proposals: [
        {
          state: "started",
          taskClosedReason: "failed",
          unanswered: false,
          count: 1,
        },
        {
          state: "expired",
          taskClosedReason: null,
          unanswered: false,
          count: 5,
        },
        {
          state: "started",
          taskClosedReason: "completed",
          unanswered: false,
          count: 3,
        },
        {
          state: "started",
          taskClosedReason: null,
          unanswered: false,
          count: 2,
        },
      ],
    });
    const read = await review.getSlackJudgments(person, AGENT);
    expect(read.proposals?.results).toEqual([
      { result: "expired", count: 5 },
      { result: "completed", count: 3 },
      { result: "started", count: 2 },
      { result: "failed", count: 1 },
    ]);
  });

  test("the shadow speech counts are the store's, over the window's judgments a day old, each given a day to be called", async () => {
    const { review, speechReads } = service({
      tallies: [tally("C0PUBLIC", "public_channel")],
      speech: { speak: 12, speakCalled: 3, quietCalled: 2 },
    });
    const read = await review.getSlackJudgments(person, AGENT);
    expect(read.shadow_speech).toEqual({
      settled_before: "2026-11-24T00:00:00.000Z",
      speak: 12,
      speak_called: 3,
      quiet_called: 2,
    });
    expect(speechReads).toEqual([
      {
        workspaceId: WORKSPACE,
        agentId: AGENT,
        since: new Date("2026-11-18T00:00:00.000Z"),
        settledBefore: new Date("2026-11-24T00:00:00.000Z"),
        calledWithinMs: 86_400_000,
      },
    ]);
  });

  test("a reason narrows the list only: the store is asked for it, the counts stay whole", async () => {
    const { review, reasons } = service({
      tallies: [
        tally("C0PUBLIC", "public_channel", { count: 2 }),
        tally("C0PUBLIC", "public_channel", {
          reason: "needs_agent",
          decision: "speak",
          count: 3,
        }),
      ],
    });
    const all = await review.getSlackJudgments(person, AGENT);
    const narrowed = await review.getSlackJudgments(person, AGENT, {
      reason: "needs_agent",
    });
    expect(reasons).toEqual([undefined, "needs_agent"]);
    expect(narrowed.channels).toEqual(all.channels);
  });

  test("an answer narrows the list only, with or without a reason, and a row carries its answer", async () => {
    const { review, reasons, answers } = service({
      tallies: [tally("C0PUBLIC", "public_channel", { count: 2 })],
    });
    const all = await review.getSlackJudgments(person, AGENT);
    const narrowed = await review.getSlackJudgments(person, AGENT, {
      answer: "no_reply",
    });
    await review.getSlackJudgments(person, AGENT, {
      reason: "needs_agent",
      answer: "replied",
    });
    expect(answers).toEqual([undefined, "no_reply", "replied"]);
    expect(reasons).toEqual([undefined, undefined, "needs_agent"]);
    expect(narrowed.channels).toEqual(all.channels);
    expect(all.recent.map((row) => row.answer)).toEqual([null]);
  });

  test("a private channel's counts, list and links are read like a public one's", async () => {
    const { review, listed } = service({
      tallies: [
        tally("C0PUBLIC", "public_channel"),
        tally("G0PRIVATE", "private_channel", { count: 4 }),
        tally("C0UNBOUND", null, { count: 2 }),
      ],
    });
    const read = await review.getSlackJudgments(person, AGENT);
    expect(read.channels.map((channel) => channel.channel_id)).toEqual([
      "G0PRIVATE",
      "C0UNBOUND",
      "C0PUBLIC",
    ]);
    expect(read.channels[0]?.channel_kind).toBe("private_channel");
    expect(listed).toEqual([["G0PRIVATE", "C0UNBOUND", "C0PUBLIC"]]);
    expect(read.recent.map((entry) => entry.url)).toContain(
      "https://slack.com/archives/G0PRIVATE/p1764000000000001",
    );
  });

  test("a caller with no person behind it, but the permission, reads it too", async () => {
    const { review } = service({
      tallies: [tally("G0PRIVATE", "private_channel")],
    });
    const read = await review.getSlackJudgments(testCaller(WORKSPACE), AGENT);
    expect(read.channels.map((channel) => channel.channel_id)).toEqual([
      "G0PRIVATE",
    ]);
  });

  test("no response field holds a message body", async () => {
    const { review } = service({
      tallies: [tally("G0PRIVATE", "private_channel")],
    });
    const read = await review.getSlackJudgments(person, AGENT);
    const keys = new Set<string>();
    const walk = (value: unknown) => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value !== null && typeof value === "object")
        for (const [key, inner] of Object.entries(value)) {
          keys.add(key);
          walk(inner);
        }
    };
    walk(read);
    for (const key of keys)
      expect(key).not.toMatch(/^(text|body|message|content|blocks)$/);
  });

  test("a caller the policy refuses gets FORBIDDEN and nothing is read", async () => {
    const { review, listed, proposalReads, speechReads } = service({
      tallies: [tally("C0PUBLIC", "public_channel")],
      allow: false,
      proposals: [
        { state: "open", taskClosedReason: null, unanswered: true, count: 1 },
      ],
    });
    const refused = await review
      .getSlackJudgments(person, AGENT)
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(SessionServiceError);
    expect((refused as SessionServiceError).code).toBe("FORBIDDEN");
    expect(listed).toEqual([]);
    expect(proposalReads).toEqual([]);
    expect(speechReads).toEqual([]);
  });
});
