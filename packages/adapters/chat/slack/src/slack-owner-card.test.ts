import { beforeEach, describe, expect, test } from "bun:test";
import {
  parseAgentId,
  parseSessionId,
  parseUserId,
  parseWorkspaceId,
  SLACK_CHANNEL_THREAD_TS,
  SLACK_INTERACTION_ACTIONS,
  type SlackEphemeralBlockActionsPayload,
  type SlackSaid,
  slackOwnAccountText,
} from "@werft-ai/contracts";
import {
  createOwnerCardPresses,
  type OwnerCardHelpers,
} from "./slack-owner-card.ts";
import { slackAlreadySaid } from "./slack-prompt-said.ts";
import { SLACK_PROMPT_MESSAGES } from "./slack-prompts.ts";
import type { SlackPromptResult } from "./slack-settled-result.ts";

// [Security] A card a session attached to a thread showed its requester
// alone: nobody else's press answers it, and what the card becomes follows
// what was done with the post.

const AGENT = crypto.randomUUID();
const WORKSPACE = crypto.randomUUID();
const SESSION = crypto.randomUUID();
const REQUESTER = crypto.randomUUID();
const CHANNEL = "C0ROOM";
const THREAD = "1700000000.000100";
const WEB = `https://werft.example.com/sessions/${SESSION}`;
const VALUE = { s: SESSION, r: "toolu_1" };
const APP = { workspaceId: WORKSPACE, slackAppId: "app-1", appId: "A0APP" };
const { threadPostAllow, threadPostDeny, permissionAllow } =
  SLACK_INTERACTION_ACTIONS;

let attached: { agentId: string; channelId: string; threadTs: string } | null;
let linked: string;
let answers: unknown[];
/** What the card became: null for one that went. */
let cards: (SlackSaid | null)[];
let refusals: unknown[];
let answered: string | Error;
let standing: SlackPromptResult | "open";
let results: string[];
/** The channel the press came from, and whose card is closed as asked where. */
let from: string;
let closedOf: unknown[];
let told: SlackSaid[];

beforeEach(() => {
  from = CHANNEL;
  closedOf = [];
  told = [];
  attached = { agentId: AGENT, channelId: CHANNEL, threadTs: THREAD };
  linked = REQUESTER;
  answers = [];
  cards = [];
  refusals = [];
  answered = "answered";
  standing = "open";
  results = [];
});

async function press(actionId: string, threadTs: string | null = THREAD) {
  let work: Promise<void> | undefined;
  const helpers = {
    ok: (result: string) => ({ kind: "ok", result }),
    defer: (run: () => Promise<void>) => {
      work = run();
    },
    botToken: async () => crypto.randomUUID(),
    localeOf: async () => "ko",
    tell: async (_: unknown, said: SlackSaid) => {
      told.push(said);
    },
    failed: () => {},
    handled: (_agent: string, outcome: { result: string }) => {
      results.push(outcome.result);
    },
    threadSessions: {
      forSession: async () =>
        attached && {
          sessionId: parseSessionId(SESSION),
          workspaceId: parseWorkspaceId(WORKSPACE),
          agentId: parseAgentId(attached.agentId),
          installationId: crypto.randomUUID(),
          channelId: attached.channelId,
          threadTs: attached.threadTs,
          requesterUserId: parseUserId(REQUESTER),
          postMode: "review",
        },
    },
    links: {
      resolveLinkedSubject: async () => ({
        status: "linked",
        workspaceId: WORKSPACE,
        userId: linked,
      }),
    },
    closeCard: async (
      { askedIn }: { askedIn?: string },
      url: string | undefined,
      said: SlackSaid,
    ) => {
      expect(url).toBe("https://hooks.slack.com/actions/1");
      closedOf.push(askedIn);
      cards.push(said);
    },
    webUrl: () => WEB,
    admit: async (
      pressed: unknown,
      _session: string,
      _request: unknown,
      _action: string,
      judged: { refuse?: string },
    ) => {
      if (judged.refuse === undefined) return { caller: {}, pressed };
      refusals.push(judged);
      return { refused: judged.refuse };
    },
    standing: async () => standing,
    answer: async (_: unknown, __: unknown, body: unknown) => {
      answers.push(body);
      if (answered instanceof Error) throw answered;
      return answered;
    },
    buttonValue: (raw: string | undefined) => JSON.parse(raw ?? "null"),
  } as unknown as OwnerCardHelpers;
  await createOwnerCardPresses(helpers).press(AGENT, APP, {
    type: "block_actions",
    api_app_id: APP.appId,
    team: { id: "T0ACME" },
    user: { id: "U0PRESSER" },
    channel: { id: from },
    container: {
      type: "message",
      is_ephemeral: true,
      message_ts: "1700000000.000200",
      ...(threadTs === null ? {} : { thread_ts: threadTs }),
    },
    response_url: "https://hooks.slack.com/actions/1",
    actions: [{ action_id: actionId, value: JSON.stringify(VALUE) }],
  } as unknown as SlackEphemeralBlockActionsPayload);
  await work;
  return results.at(-1);
}

const allow = { kind: "permission", decision: "allow" };
const deny = { kind: "permission", decision: "deny" };
const DROPPED = {
  tells: "account.dropped",
  text: slackOwnAccountText("ko", "dropped", { web: WEB }),
} as const;
const { settled } = SLACK_PROMPT_MESSAGES.ko;

describe("a press by the person whose card it is", () => {
  test.each([
    ["to post takes the card away, for the post itself", threadPostAllow, null],
    ["not to post says so, with the way to the web", threadPostDeny, DROPPED],
    [
      "on any other tool says what was decided",
      permissionAllow,
      { tells: "request.granted", text: settled.allowed } as const,
    ],
  ])("%s", async (_what, action, card) => {
    expect(await press(action)).toBe("answered");
    expect(answers).toEqual([action === threadPostDeny ? deny : allow]);
    expect(cards).toEqual([card]);
  });

  test.each([
    ["a post allowed on the web goes", "allowed", null],
    ["a post refused on the web says so", "denied", DROPPED],
    [
      "a request that ended says so",
      "expired",
      slackAlreadySaid("ko", "expired"),
    ],
  ] as const)("again, or after the web: %s", async (_what, state, card) => {
    answered = "already";
    standing = state;
    expect(await press(threadPostAllow)).toBe("already");
    expect(cards).toEqual([card]);
  });

  test("not to post, in a code channel, speaks of the channel", async () => {
    attached = {
      agentId: AGENT,
      channelId: CHANNEL,
      threadTs: SLACK_CHANNEL_THREAD_TS,
    };
    // Slack names no thread for what is posted in the channel itself.
    expect(await press(threadPostDeny, null)).toBe("answered");
    expect(cards).toEqual([
      {
        tells: "account.dropped",
        text: slackOwnAccountText("ko", "dropped", { web: WEB }, true),
      },
    ]);
  });

  test.each(["refused:FORBIDDEN", new Error("no database")])(
    "that was not taken leaves the card as it is (%s)",
    async (result) => {
      answered = result;
      await press(threadPostAllow);
      expect(cards).toEqual([]);
    },
  );
});

describe("a press on its copy in their direct messages", () => {
  // A thread there is not the one the answer was held from.
  const ELSEWHERE = "1700000000.000900";

  test("answers as on the card, for the channel it was asked in", async () => {
    from = "D0PRESSER";
    expect(await press(threadPostDeny, ELSEWHERE)).toBe("answered");
    expect(answers).toEqual([deny]);
    expect(cards).toEqual([DROPPED]);
    expect(closedOf).toEqual([CHANNEL]);
    expect(told).toEqual([]);
  });

  test("once it was answered elsewhere, says so", async () => {
    from = "D0PRESSER";
    answered = "already";
    standing = "denied";
    expect(await press(threadPostAllow, ELSEWHERE)).toBe("already");
    expect(told).toEqual([slackAlreadySaid("ko", "denied")]);
  });

  test("by anybody else is refused", async () => {
    from = "D0PRESSER";
    linked = crypto.randomUUID();
    expect(await press(threadPostAllow, ELSEWHERE)).toBe(
      "refused:surface_mismatch",
    );
    expect([...answers, ...cards]).toEqual([]);
  });
});

describe("a press that answers nothing", () => {
  test.each([
    [
      "by anybody else",
      () => {
        linked = crypto.randomUUID();
      },
    ],
    [
      "on a session attached to no thread",
      () => {
        attached = null;
      },
    ],
    [
      "from another thread",
      () => {
        attached = {
          agentId: AGENT,
          channelId: CHANNEL,
          threadTs: "1700000000.000999",
        };
      },
    ],
    [
      "from another channel",
      () => {
        attached = { agentId: AGENT, channelId: "C0OTHER", threadTs: THREAD };
      },
    ],
    [
      "through another agent",
      () => {
        attached = {
          agentId: crypto.randomUUID(),
          channelId: CHANNEL,
          threadTs: THREAD,
        };
      },
    ],
  ])("%s: refused, kept and told", async (_what, change) => {
    change();
    expect(await press(threadPostAllow)).toBe("refused:surface_mismatch");
    expect([...answers, ...cards]).toEqual([]);
    expect(refusals).toEqual([
      { refuse: "surface_mismatch", notice: "noApproveRight" },
    ]);
  });
});
