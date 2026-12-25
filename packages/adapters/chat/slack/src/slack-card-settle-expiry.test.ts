import { describe, expect, test } from "bun:test";
import type { UserLocale } from "@werft-ai/contracts";
import type {
  SurfaceCardClaim,
  SurfaceCardSettleStore,
  SurfacePromptCard,
} from "@werft-ai/platform";
import { settleSlackCards } from "./slack-card-settle.ts";
import { slackDate } from "./slack-prompt-expiry.ts";
import { type SlackPrompt, slackPromptMessage } from "./slack-prompts.ts";

// A park moves a waiting request's expiry; its posted card is redrawn.

const LIVE = "2026-12-24T03:04:00.000Z";
const PARKED = "2026-12-30T17:34:00.000Z";

const DISPLAY = {
  state: "open",
  decision: null,
  decidedByUserId: null,
  closedReason: null,
  createdAt: "2026-12-24T02:34:00.000Z",
} as const;

const PERMISSION = {
  kind: "permission",
  tool: "Bash",
  input: { command: "ls" },
  context: {},
} as const;

const QUESTION = {
  kind: "question",
  questions: [
    {
      question_id: "q1",
      header: "Env",
      question: "Which one?",
      multi_select: false,
      options: [
        { option_id: "a", label: "A", description: "first" },
        { option_id: "b", label: "B", description: "second" },
      ],
    },
  ],
} as const;

const postedAs = (locale: UserLocale, asked: object) =>
  slackPromptMessage(
    {
      ...asked,
      sessionId: crypto.randomUUID(),
      requestId: "toolu_1",
      expiresAt: LIVE,
    } as SlackPrompt,
    {
      locale,
      requesterSlackUserId: null,
      linkUrl: "https://werft.example/s/1",
    },
  );

/** One pass over the card posted before the park. */
async function redraw(
  locale: UserLocale,
  asked: typeof PERMISSION | typeof QUESTION,
  expiresAt: string,
  refuse = false,
) {
  const posted = postedAs(locale, asked);
  const claim: SurfaceCardClaim = {
    id: crypto.randomUUID(),
    claimToken: crypto.randomUUID(),
    workspaceId: crypto.randomUUID(),
    appId: "slack-app-1",
    sessionId: crypto.randomUUID(),
    channelId: "C0ROOM1",
    messageTs: "1700000000.000300",
    dedupeKey: "prompt:link-1:toolu_1",
    body: { text: posted.text, blocks: posted.blocks, locale },
    rendered: null,
    uncertainRev: 0,
    uncertain: false,
    inherited: false,
    attempts: 0,
  };
  const edits: unknown[][] = [];
  const due = [claim];
  const store = {
    expireInflight: async () => 0,
    markDue: async () => 0,
    claim: async () => due.splice(0),
    card: async () =>
      ({
        locale,
        linkUrl: null,
        decidedVia: null,
        deciderSlackUserId: null,
        display: { ...asked, ...DISPLAY, expiresAt },
      }) as unknown as SurfacePromptCard,
    beginSend: async () => new Date(),
    finish: async () => true,
    defer: async () => true,
    uncertain: async () => {},
  } as unknown as SurfaceCardSettleStore;
  const pass = await settleSlackCards({
    store,
    slack: {
      updateMessage: async (_token, edit) => {
        if (refuse) throw new Error("slack is down");
        edits.push(edit.blocks as unknown[]);
      },
    },
    botToken: async () => "token",
    logger: { info: () => {}, warn: () => {} },
    batchSize: 1,
    deadline: Date.now() + 1000,
  });
  return { posted, edits, pass };
}

describe("a card redrawn after its request's expiry moved", () => {
  for (const locale of ["ko", "en", "ja"] as const) {
    for (const asked of [PERMISSION, QUESTION]) {
      test(`${asked.kind} in ${locale} names the new time and keeps the rest`, async () => {
        const { posted, edits } = await redraw(locale, asked, PARKED);
        const before = JSON.stringify(posted.blocks);
        expect(before).toContain(slackDate(LIVE));
        expect(edits).toHaveLength(1);
        expect(JSON.stringify(edits[0])).toBe(
          before.replace(slackDate(LIVE), slackDate(PARKED)),
        );
      });
    }
  }

  test("an expiry that did not move leaves the words as posted", async () => {
    const { posted, edits } = await redraw("ko", PERMISSION, LIVE);
    expect(edits).toEqual([posted.blocks]);
  });

  test("an edit Slack did not take is not counted as sent", async () => {
    const { pass } = await redraw("ko", PERMISSION, PARKED, true);
    expect(pass.sent).toBe(0);
    expect(pass.uncertain + pass.deferred).toBe(1);
  });
});
