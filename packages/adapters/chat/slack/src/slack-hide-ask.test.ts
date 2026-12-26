import { describe, expect, test } from "bun:test";
import {
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  type SlackEphemeralBlockActionsPayload,
  type SlackNoticeMessage,
} from "@werft-ai/contracts";
import type { ConversationHideAsks, HidingTold } from "@werft-ai/platform";
import { createHidePress, slackHideAskBlocks } from "./slack-hide-ask.ts";
import {
  runThreadCommand,
  slackThreadCommand,
  type ThreadCommandDeps,
} from "./slack-thread-commands.ts";

const TEAM = "T0TEAM";
const PERSON = "U0PERSON";
const THREAD = "100.000100";
const CONNECT = "https://werft.example/account";

const MAY_ASK: HidingTold = {
  mayAsk: true,
  request: null,
  onConsole: true,
  inCodeChannel: false,
  hidden: null,
};
const ASKED: HidingTold = {
  ...MAY_ASK,
  request: { id: "r", requestedAt: new Date(0) },
};
const NOT_THEIRS: HidingTold = { ...MAY_ASK, mayAsk: false, onConsole: false };
const HIDDEN: HidingTold = {
  ...NOT_THEIRS,
  hidden: {
    hiddenAt: new Date(0),
    requestedAt: null,
    restoredBy: "admin",
    deletion: null,
    inSlack: true,
  },
};

/** Slack's side of one thread, whose person stands as `told` says. */
function world(told: HidingTold, linked = true) {
  const requests: Parameters<ConversationHideAsks["ask"]>[0][] = [];
  const reads: unknown[] = [];
  const deps = {
    agents: {
      resolveSlackEvent: async () => ({
        status: "resolved",
        workspaceId: "workspace",
        agentId: "agent",
        installationId: "installation",
      }),
    },
    bindings: {
      findLiveSlackChannel: async () => ({ mode: "on", status: "ready" }),
      resolveSlackChannel: async () => null,
      findPendingApproval: async () => null,
    },
    links: {
      resolveLinkedSubject: async () =>
        linked
          ? {
              status: "linked",
              userId: "user",
              linkedAccount: { id: "account", revision: 1 },
            }
          : { status: "unlinked" },
    },
    authorization: {
      authorize: async () =>
        linked
          ? { outcome: "allow", reason_code: "ok" }
          : { outcome: "deny", reason_code: "unlinked" },
    },
    hides: {
      toldOf: async (input: unknown) => {
        reads.push(input);
        return told;
      },
      ask: async (input: (typeof requests)[number]) => {
        requests.push(input);
        return { id: input.requestId, requestedAt: new Date(0) };
      },
    },
    connectUrl: CONNECT,
  };
  return { deps, requests, reads };
}

/** What the writer of `text` alone is told in the thread; null for a turn. */
async function said(
  text: string,
  told: HidingTold,
  { linked = true, ts = "100.000200" } = {},
) {
  const { deps, reads } = world(told, linked);
  const notices: unknown[] = [];
  const ran = await runThreadCommand(
    {
      ...deps,
      buffer: {
        place: async () => ({
          rollout: "on",
          agentActive: true,
          channelState: "active",
        }),
      },
      notices: {
        record: async ({ notice }: { notice: unknown }) => {
          notices.push(notice);
        },
      },
      logger: { info: () => {}, warn: () => {} },
    } as unknown as ThreadCommandDeps,
    slackThreadCommand({ text }, "U0BOT", true),
    {
      workspaceId: "workspace",
      agentId: "agent",
      installationId: "installation",
      claim: {
        slackAppId: "slack-app",
        appId: "A0APP",
        agentId: "agent",
        teamId: TEAM,
        attempts: 1,
      },
      event: { channel: "C0OPS", ts, user: PERSON },
      user: { id: PERSON, team_id: TEAM } as never,
      threadTs: THREAD,
      dm: false,
      route: { link: null, sessionId: null },
      ids: {},
    },
  );
  return ran ? { notices, reads } : null;
}

describe("asking in a thread that its conversation be hidden", () => {
  test("the words alone make the question, read for the thread they are in, and no turn", async () => {
    const asked = await said("<@U0BOT> 이 대화 숨겨 줘", MAY_ASK);
    expect(asked?.notices).toEqual([{ message: "hideAsk" }]);
    expect(asked?.reads).toMatchObject([
      {
        workspaceId: "workspace",
        userId: "user",
        ref: { by: "slack", channelId: "C0OPS", ts: THREAD, threadTs: THREAD },
      },
    ]);
    expect(
      await said("<@U0BOT> 이 대화 숨겨 줘, 그리고 요약해 줘", MAY_ASK),
    ).toBeNull();
  });

  test.each([
    ["one who asked already", ASKED, "hideAlreadyAsked"],
    [
      "one who asked already, with no page of it in the console,",
      { ...ASKED, onConsole: false },
      "hideAlreadyAskedNoPage",
    ],
    ["one who did not start it", NOT_THEIRS, "hideNotYours"],
    // The message alone, which says neither the thread nor who started it.
    [
      "in a code channel, one who did not start the thread",
      { ...NOT_THEIRS, inCodeChannel: true },
      "hideNotYoursInCodeChannel",
    ],
  ] as const)("%s is told so, with no button", async (_who, told, message) => {
    expect(
      (await said("<@U0BOT> hide this conversation", told))?.notices,
    ).toEqual([{ message }]);
  });

  test("with no account linked they are told where to link; in a post that opens its thread, that nothing is there yet", async () => {
    const words = "<@U0BOT> この会話を非表示にして";
    expect((await said(words, MAY_ASK, { linked: false }))?.notices).toEqual([
      { message: "connect", link_url: CONNECT },
    ]);
    expect((await said(words, MAY_ASK, { ts: THREAD }))?.notices).toEqual([
      { message: "hideNothing" },
    ]);
  });
});

/** A press of the button the card holds, after `reason` was chosen on it. */
async function press(told: HidingTold, reason?: string) {
  const { deps, requests } = world(told);
  const lines: string[] = [];
  const failures: unknown[] = [];
  const work: Promise<void>[] = [];
  const pressHide = createHidePress(
    {
      ok: (result) => result as never,
      defer: (run) => {
        work.push(run());
      },
      botToken: async () => "token",
      localeOf: async () => "en",
      tell: async (_pressed, text) => {
        lines.push(text);
      },
      edit: async () => {},
      failed: (_pressed, error) => {
        failures.push(error);
      },
      handled: () => {},
    },
    {
      ...(deps as unknown as Omit<ThreadCommandDeps, "slack">),
      slack: {
        userInfo: async (_token, id) =>
          ({ id, team_id: TEAM }) as unknown as never,
      },
    },
  );
  const [, actions] = slackHideAskBlocks("en", THREAD) as [
    unknown,
    { elements: { action_id: string; value?: string }[] },
  ];
  const button = actions.elements.find(
    ({ action_id }) => action_id === SLACK_INTERACTION_ACTIONS.hideRequest,
  );
  await pressHide(
    "agent",
    { workspaceId: "workspace", slackAppId: "slack-app", appId: "A0APP" },
    {
      team: { id: TEAM },
      user: { id: PERSON },
      channel: { id: "C0OPS" },
      container: { type: "message", is_ephemeral: true, message_ts: "300.1" },
      actions: [button],
      state: {
        values: {
          b: {
            [SLACK_INTERACTION_ACTIONS.hideReason]: {
              selected_option: reason === undefined ? null : { value: reason },
            },
          },
        },
      },
    } as unknown as SlackEphemeralBlockActionsPayload,
  );
  await Promise.all(work);
  expect(failures).toEqual([]);
  return { lines, requests };
}

describe("[Ask to hide] pressed", () => {
  const line = (message: SlackNoticeMessage) => [
    SLACK_NOTICE_MESSAGES.en[message],
  ];

  test("sends the request of the card's thread with the reason chosen, or with none", async () => {
    const { lines, requests } = await press(MAY_ASK, "sensitive");
    expect(lines).toEqual(line("hideAsked"));
    expect(requests).toMatchObject([
      {
        workspaceId: "workspace",
        userId: "user",
        ref: { by: "slack", channelId: "C0OPS", threadTs: THREAD },
        reason: "sensitive",
      },
    ]);
    expect((await press(MAY_ASK)).requests[0]?.reason).toBeNull();
  });

  test("names an admin to cancel it where the console has no page of it", async () => {
    const { lines, requests } = await press({ ...MAY_ASK, onConsole: false });
    expect(lines).toEqual(line("hideAskedNoPage"));
    expect(requests.length).toBe(1);
  });

  test.each([
    ["asked already", ASKED, "hideAlreadyAsked"],
    ["someone else's", NOT_THEIRS, "hideNotYours"],
    // Not that it is hidden: Slack never says so.
    ["hidden since", HIDDEN, "hideFailed"],
  ] as const)("judges again: %s sends nothing", async (_now, told, message) => {
    expect(await press(told)).toEqual({ lines: line(message), requests: [] });
  });
});
