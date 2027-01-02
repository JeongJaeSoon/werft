import { describe, expect, test } from "bun:test";
import { type RoutineLocalTime, slackWerftWord } from "@werft-ai/contracts";
import type {
  SurfaceCardClaim,
  SurfaceCardProposal,
  SurfaceCardRendered,
  SurfaceCardSettleStore,
  SurfaceCardStanding,
  SurfaceRoutineProposalCard,
} from "@werft-ai/platform";
import { settleSlackCards } from "./slack-card-settle.ts";
import {
  slackEndedRoutineProposalMessage,
  slackExpiredRoutineProposalMessage,
  slackRoutineDraftOf,
  slackStartedRoutineProposalMessage,
} from "./slack-routine-proposal.ts";

// A routine draft's card is a card the settle pass redraws: once its
// proposal expired, or once someone turned it on, its draft stays and the
// [Start] goes, the AI line still naming the person who asked.

const WORDS = "Here is the routine you asked for.";
const CARD: SurfaceRoutineProposalCard = {
  id: crypto.randomUUID(),
  name: "Nightly report",
  instructions: "Sum up the day's failed builds.",
  schedule: { kind: "daily", time: "09:00" as RoutineLocalTime },
  time_zone: "Asia/Seoul",
  next_run_at: "2026-12-18T00:00:00.000Z",
  thread_ts: null,
  on_count: 1,
  runs_within_day: 1,
  run_token_max: null,
};
const ASKED_LINE = {
  type: "context",
  elements: [
    {
      type: "plain_text",
      text: "AI 에이전트 · Werft · Ada Lovelace 님 요청",
      emoji: false,
    },
  ],
};

const claimOf = (): SurfaceCardClaim => ({
  id: crypto.randomUUID(),
  claimToken: crypto.randomUUID(),
  workspaceId: crypto.randomUUID(),
  appId: "slack-app-1",
  sessionId: null,
  channelId: "C0ROOM1",
  messageTs: "1700000000.000300",
  dedupeKey: `routine_proposal:${crypto.randomUUID()}`,
  body: {
    text: WORDS,
    locale: "ko",
    requested_by: "Ada Lovelace",
    routine_proposal: CARD,
  },
  kind: "routine_proposal",
  surfaceUserId: null,
  rendered: null,
  uncertainRev: 0,
  uncertain: false,
  inherited: false,
  attempts: 0,
  // The claim's own line names no one for a row of this key.
  aiLabel: { requestedBy: null },
});

/** One pass over the card, its proposal read as `proposal`. */
const settleWith = (proposal: SurfaceCardProposal | null) =>
  settle(claimOf(), { proposal: async () => proposal });

const settle = async (
  claim: SurfaceCardClaim,
  reads: Partial<SurfaceCardSettleStore>,
) => {
  const calls: unknown[][] = [];
  const batches = [[claim], []];
  const store = {
    expireInflight: async () => 0,
    markDue: async () => 0,
    claim: async () => batches.shift() ?? [],
    ...reads,
    turnWaits: async () => {
      throw new Error("a routine draft's card is not a turn's notice");
    },
    beginSend: async () => new Date(0),
    finish: async (
      _fence: unknown,
      sent: { rendered: SurfaceCardRendered },
    ) => {
      calls.push(["finish", sent.rendered]);
      return true;
    },
    skip: async () => {
      calls.push(["skip"]);
      return true;
    },
    uncertain: async () => {},
    defer: async () => true,
    abandon: async (_fence: unknown, error: string) => {
      calls.push(["abandon", error]);
      return true;
    },
  } as unknown as SurfaceCardSettleStore;
  await settleSlackCards({
    store,
    slack: {
      updateMessage: async (_token: string, input: unknown) => {
        calls.push(["updateMessage", input]);
      },
    } as never,
    botToken: async () => "test-credential",
    logger: { info: () => {}, warn: () => {} },
    consoleOrigin: null,
    batchSize: 10,
    deadline: 1_000,
    now: () => 0,
  });
  return calls;
};

const drawn = {
  locale: "ko" as const,
  text: WORDS,
  draft: slackRoutineDraftOf(CARD),
};
const hasStart = (blocks: unknown[]) =>
  JSON.stringify(blocks).includes("routine_proposal.start");

describe("a routine draft's card in the card settle pass", () => {
  test("once expired it is drawn again as its draft that closed, with no [Start]", async () => {
    const calls = await settleWith({
      state: "expired",
      sessionId: null,
      starterSlackUserId: null,
    });
    const expired = slackExpiredRoutineProposalMessage(drawn);
    expect(calls).toEqual([
      [
        "updateMessage",
        {
          channelId: "C0ROOM1",
          ts: "1700000000.000300",
          text: `${expired.text}\n\nAI 에이전트 · Werft`,
          blocks: [...expired.blocks, ASKED_LINE],
        },
      ],
      ["finish", "expired"],
    ]);
    expect(hasStart(expired.blocks)).toBe(false);
  });

  test("once turned on it names who did, with no [Start]", async () => {
    const calls = await settleWith({
      state: "started",
      sessionId: null,
      starterSlackUserId: "U0STARTER",
    });
    const started = slackStartedRoutineProposalMessage({
      ...drawn,
      starterSlackUserId: "U0STARTER",
    });
    expect(calls).toEqual([
      [
        "updateMessage",
        expect.objectContaining({ blocks: [...started.blocks, ASKED_LINE] }),
      ],
      ["finish", "started"],
    ]);
    expect(JSON.stringify(started.blocks)).toContain("<@U0STARTER>");
    expect(hasStart(started.blocks)).toBe(false);
  });

  test("once its agent is deleted it says the routine ended, and names no one", async () => {
    const calls = await settleWith({
      state: "started",
      sessionId: null,
      starterSlackUserId: "U0STARTER",
      agentDeleted: true,
    });
    const ended = slackEndedRoutineProposalMessage(drawn);
    expect(calls).toEqual([
      [
        "updateMessage",
        expect.objectContaining({ blocks: [...ended.blocks, ASKED_LINE] }),
      ],
      ["finish", "ended"],
    ]);
    const words = JSON.stringify(ended.blocks);
    expect(words).toContain(
      "에이전트가 삭제되어 이 루틴은 더 실행되지 않습니다.",
    );
    expect(words).not.toContain("U0STARTER");
    expect(hasStart(ended.blocks)).toBe(false);
  });

  test.each([
    [
      "still open",
      { state: "open", sessionId: null, starterSlackUserId: null },
    ],
    ["gone", null],
  ] as const)("%s it is left as Slack shows it", async (_, proposal) => {
    expect(await settleWith(proposal as SurfaceCardProposal | null)).toEqual([
      ["skip"],
    ]);
  });
});

describe("a paused routine's line in the card settle pass", () => {
  const settled = async (now: SurfaceCardStanding) => {
    const calls = await settle(
      {
        ...claimOf(),
        dedupeKey: `routine-paused:${crypto.randomUUID()}`,
        kind: "routine_notice",
        body: {
          tells: "routinePausedIgnored",
          text: WORDS,
          locale: "ko",
          resume_routine_id: crypto.randomUUID(),
        },
      },
      { standing: async () => now },
    );
    expect(calls.at(-1)).toEqual(["finish", now.standing]);
    return JSON.stringify(calls[0]);
  };

  test("once turned back on, it says when", async () => {
    const at = Math.floor(Date.UTC(2026, 11, 18, 3, 20) / 1000);
    expect(await settled({ standing: "went_on", resumedAt: at })).toContain(
      `<!date^${at}^`,
    );
  });

  test("where it is not known when, it names no time", async () => {
    const said = await settled({ standing: "went_on" });
    expect(said).toContain(slackWerftWord("ko", "wentOn"));
    expect(said).not.toContain("<!date^");
  });
});

describe("the card of a change asked for in words, in the card settle pass", () => {
  const { id, name, instructions, schedule, time_zone } = CARD;
  const words = { name, instructions, schedule, time_zone };
  const settled = async (done?: boolean) => {
    const calls = await settle(
      {
        ...claimOf(),
        dedupeKey: `routine_card:${id}`,
        kind: "routine_notice",
        body: {
          text: WORDS,
          locale: "ko",
          routine_card: {
            id,
            act: "change",
            version: 2,
            before: words,
            after: { ...words, name: "Evening report" },
            channel_id: null,
            in_thread: true,
            ...(done && { done: { by: null } }),
          },
        },
      },
      {},
    );
    return { said: JSON.stringify(calls[0]), mark: calls.at(-1) };
  };

  test("is drawn as its row has it now, and once done with no button", async () => {
    const open = await settled();
    expect(open.said).toContain("Evening report");
    expect(open.said).toContain('"type":"actions"');
    expect(open.mark).toEqual(["finish", "card:2:open"]);

    const done = await settled(true);
    expect(done.said).toContain("Evening report");
    expect(done.said).not.toContain('"type":"actions"');
    expect(done.mark).toEqual(["finish", "card:2:done"]);
  });
});
