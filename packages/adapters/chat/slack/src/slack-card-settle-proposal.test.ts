import { describe, expect, test } from "bun:test";
import type { UserLocale } from "@werft-ai/contracts";
import type {
  SurfaceCardClaim,
  SurfaceCardProposal,
  SurfaceCardRendered,
  SurfaceCardSettleStore,
} from "@werft-ai/platform";
import { fakeSecret } from "@werft-ai/testkit/secret-shapes";
import { settleSlackCards } from "./slack-card-settle.ts";
import type { SlackBotApi } from "./slack-config-api.ts";

// A task proposal's post is a card the settle pass redraws: once its
// proposal expired, or once its task's session opened, its words stay and
// the [Start] goes.

const WORDS = "The nightly build keeps failing. I can look into it.";
const CONSOLE = "https://console.example";
const SESSION = crypto.randomUUID();

const proposalClaim = (
  over: Partial<SurfaceCardClaim> = {},
): SurfaceCardClaim => ({
  id: crypto.randomUUID(),
  claimToken: crypto.randomUUID(),
  workspaceId: crypto.randomUUID(),
  appId: "slack-app-1",
  sessionId: null,
  channelId: "C0ROOM1",
  messageTs: "1700000000.000300",
  dedupeKey: "task_proposal:turn-1",
  body: { text: WORDS, proposal_id: "proposal-1" as never, locale: "ko" },
  kind: "task_proposal",
  surfaceUserId: null,
  rendered: null,
  uncertainRev: 0,
  uncertain: false,
  inherited: false,
  attempts: 0,
  aiLabel: { requestedBy: null },
  ...over,
});

async function settle(
  proposal: SurfaceCardProposal | null,
  options: {
    claim?: Partial<SurfaceCardClaim>;
    consoleOrigin?: string | null;
    channelPlace?: SlackBotApi["channelPlace"];
  } = {},
) {
  const calls: unknown[] = [];
  const batches = [[proposalClaim(options.claim)], []];
  const store = {
    expireInflight: async () => 0,
    markDue: async () => 0,
    claim: async () => batches.shift() ?? [],
    proposal: async () => proposal,
    turnWaits: async () => {
      throw new Error("a proposal's card is not a turn's notice");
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
  const pass = await settleSlackCards({
    store,
    slack: {
      updateMessage: async (token: string, input: unknown) => {
        calls.push(["updateMessage", token, input]);
      },
      channelPlace: options.channelPlace,
    } as never,
    botToken: async () => "test-credential",
    logger: { info: () => {}, warn: () => {} },
    ...(options.consoleOrigin === undefined
      ? { consoleOrigin: CONSOLE }
      : { consoleOrigin: options.consoleOrigin }),
    batchSize: 10,
    deadline: 1_000,
    now: () => 0,
  });
  return { calls, pass };
}

const started = (
  over: Partial<SurfaceCardProposal> = {},
): SurfaceCardProposal => ({
  state: "started",
  sessionId: SESSION,
  starterSlackUserId: "U0STARTER",
  ...over,
});

const section = {
  type: "section",
  text: { type: "plain_text", text: WORDS, emoji: false },
};
const aiLabel = (text: string) => ({
  type: "context",
  elements: [{ type: "plain_text", text, emoji: false }],
});

describe("a task proposal's post in the card settle pass", () => {
  test("an expired proposal's card is edited to its words and the expired line, with no [Start]", async () => {
    const { calls, pass } = await settle(started({ state: "expired" }));
    expect(calls).toEqual([
      [
        "updateMessage",
        "test-credential",
        {
          channelId: "C0ROOM1",
          ts: "1700000000.000300",
          text: `${WORDS}\n\nAI 에이전트 · Werft`,
          blocks: [
            section,
            aiLabel(
              "이 제안은 기한이 지나 닫혔어요. 필요하면 저를 멘션해 다시 요청해 주세요",
            ),
            aiLabel("AI 에이전트 · Werft"),
          ],
        },
      ],
      ["finish", "expired"],
    ]);
    expect(pass.sent).toBe(1);
  });

  test("a secret in the card's words is hidden before the card is drawn", async () => {
    const pat = fakeSecret("github-pat");
    const { calls } = await settle(started({ state: "expired" }), {
      claim: {
        body: {
          text: `Trying ${pat}`,
          proposal_id: "proposal-1" as never,
          locale: "ko",
        },
      },
    });
    const sent = JSON.stringify(calls);
    expect(sent.includes(pat)).toBe(false);
    expect(sent).toContain("Trying [가린 키: GitHub]");
  });

  test("a started proposal whose session opened is edited to its words and one line of who started it and the session, with no [Start]", async () => {
    const { calls, pass } = await settle(started());
    expect(calls).toEqual([
      [
        "updateMessage",
        "test-credential",
        {
          channelId: "C0ROOM1",
          ts: "1700000000.000300",
          text: `${WORDS}\n\nAI 에이전트 · Werft`,
          blocks: [
            section,
            {
              type: "context",
              elements: [
                {
                  type: "mrkdwn",
                  text: ":white_check_mark: *시작됨* · <@U0STARTER>",
                },
                {
                  type: "mrkdwn",
                  text: `<${CONSOLE}/sessions/${SESSION}|웹에서 열기>`,
                },
              ],
            },
            aiLabel("AI 에이전트 · Werft"),
          ],
        },
      ],
      ["finish", "started"],
    ]);
    expect(pass.sent).toBe(1);
  });

  test.each([
    ["ja", ":white_check_mark: *開始済み* · <@U0STARTER>", "Webで開く"],
    ["en", ":white_check_mark: *Started* · <@U0STARTER>", "Open on the web"],
  ] as [UserLocale, string, string][])(
    "the started line in %s",
    async (locale, head, link) => {
      const { calls } = await settle(started(), {
        claim: { body: { text: WORDS, locale } },
      });
      const [, , input] = calls[0] as [string, string, { blocks: unknown[] }];
      expect(input.blocks[1]).toEqual({
        type: "context",
        elements: [
          { type: "mrkdwn", text: head },
          {
            type: "mrkdwn",
            text: `<${CONSOLE}/sessions/${SESSION}|${link}>`,
          },
        ],
      });
    },
  );

  test.each([
    ["ko", "스레드 보기", "웹에서 열기"],
    ["ja", "スレッドを見る", "Webで開く"],
    ["en", "View thread", "Open on the web"],
  ] as [UserLocale, string, string][])(
    "a card whose task works under a post of its own links that thread before its session, in %s",
    async (locale, thread, web) => {
      const { calls } = await settle(
        started({ startPostTs: "1700000001.000400" }),
        {
          claim: {
            dedupeKey: "look_around_proposal:proposal-1",
            body: { text: WORDS, locale },
          },
        },
      );
      const [, , input] = calls[0] as [
        string,
        string,
        { blocks: { elements: { text: string }[] }[] },
      ];
      expect(input.blocks[1]?.elements.slice(1).map((e) => e.text)).toEqual([
        `<https://slack.com/archives/C0ROOM1/p1700000001000400|${thread}>`,
        `<${CONSOLE}/sessions/${SESSION}|${web}>`,
      ]);
    },
  );

  test("a starter with no linked Slack account goes unnamed, and no console gives no link", async () => {
    const { calls } = await settle(started({ starterSlackUserId: null }), {
      consoleOrigin: null,
    });
    const [, , input] = calls[0] as [string, string, { blocks: unknown[] }];
    expect(input.blocks[1]).toEqual({
      type: "context",
      elements: [{ type: "mrkdwn", text: ":white_check_mark: *시작됨*" }],
    });
  });

  test("a started proposal whose session did not open keeps its [Start], released as it is", async () => {
    const { calls, pass } = await settle(started({ sessionId: null }));
    expect(calls).toEqual([["skip"]]);
    expect(pass.skipped).toBe(1);
  });

  test("a card drawn started already is not edited again", async () => {
    const { calls } = await settle(started(), {
      claim: { rendered: "started" },
    });
    expect(calls).toEqual([["skip"]]);
  });

  test("a look-around proposal's card is drawn started the same; a turn's notice never reads as a proposal", async () => {
    const lookAround = await settle(started(), {
      claim: { dedupeKey: "look_around_proposal:proposal-1" },
    });
    expect(lookAround.calls.at(-1)).toEqual(["finish", "started"]);
    const notice = await settle(started(), {
      claim: { dedupeKey: "input_notice:turn-1" },
    });
    expect(notice.calls).not.toContainEqual(["finish", "started"]);
  });

  test("an edited look-around card names only the channels seen to be public", async () => {
    for (const state of ["started", "expired"] as const) {
      const { calls } = await settle(started({ state }), {
        claim: {
          dedupeKey: "look_around_proposal:proposal-1",
          body: { text: WORDS, locale: "ko", looked_at: ["C0A", "C0B"] },
        },
        channelPlace: async (_token, id) => ({
          kind: id === "C0A" ? "public_channel" : "private_channel",
          sharing: "internal",
          organizations: [],
        }),
      });
      const [, , input] = calls[0] as [string, string, { blocks: unknown[] }];
      expect(input.blocks[1]).toEqual({
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: "본 곳: <#C0A>(지난 하루), Slack 채널 하나(지난 하루)",
          },
        ],
      });
    }
  });

  test("an edited look-around card still says which places its run did not read, and never why", async () => {
    for (const state of ["started", "expired"] as const) {
      const { calls } = await settle(started({ state }), {
        claim: {
          dedupeKey: "look_around_proposal:proposal-1",
          body: {
            text: WORDS,
            locale: "ko",
            foot: { text: "acme/app의 이슈와 PR", for_members: "까닭" },
          },
        },
      });
      const said = JSON.stringify(calls[0]);
      expect(said).toContain("acme/app의 이슈와 PR");
      expect(said).not.toContain("까닭");
    }
  });

  test("an open proposal's card is not edited either", async () => {
    const { calls } = await settle(started({ state: "open" }));
    expect(calls).toEqual([["skip"]]);
  });
});
