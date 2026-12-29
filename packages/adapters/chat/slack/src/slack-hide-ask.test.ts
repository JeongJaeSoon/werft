import { describe, expect, test } from "bun:test";
import {
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  type SlackEphemeralBlockActionsPayload,
  type SlackNoticeMessage,
} from "@werft-ai/contracts";
import type { ConversationHideAsks, HidingTold } from "@werft-ai/platform";
import {
  createHidePress,
  createHideWithdrawPress,
  slackHideBlocks,
} from "./slack-hide-ask.ts";
import { createOutboxSlackNoticeSink } from "./slack-outbox-enqueue.ts";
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
  inCodeChannel: false,
  hidden: null,
};
const ASKED: HidingTold = {
  ...MAY_ASK,
  request: { id: "r", requestedAt: new Date(0) },
};
const NOT_THEIRS: HidingTold = { ...MAY_ASK, mayAsk: false };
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

type Took = Awaited<ReturnType<ConversationHideAsks["withdrawAt"]>>;

/** Slack's side of one thread, whose person stands as `told` says. */
function world(told: HidingTold, linked = true, took: Took = null) {
  const takenBack: unknown[] = [];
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
      withdrawAt: async (input: unknown) => {
        takenBack.push(input);
        return took;
      },
    },
    connectUrl: CONNECT,
  };
  return { deps, requests, reads, takenBack };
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

type Actions = { elements: { action_id: string; value?: string }[] };
type Held = {
  notice?: "hideAsk" | "hideAsked" | "hideAlreadyAsked";
  took?: Took;
  linked?: boolean;
};

/** A press of the button `notice` holds, after `reason` was chosen on it. */
async function press(
  told: HidingTold,
  reason?: string,
  { notice = "hideAsk", took, linked }: Held = {},
) {
  const { deps, requests, takenBack } = world(told, linked, took);
  const lines: string[] = [];
  const shown: unknown[] = [];
  const failures: unknown[] = [];
  const work: Promise<void>[] = [];
  const create =
    notice === "hideAsk" ? createHidePress : createHideWithdrawPress;
  const pressHide = create(
    {
      ok: (result) => result as never,
      defer: (run) => {
        work.push(run());
      },
      botToken: async () => "token",
      localeOf: async () => "en",
      tell: async (_pressed, said, _link, blocks) => {
        lines.push(said.text);
        shown.push(blocks);
      },
      settle: async () => {},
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
  const [, actions] = slackHideBlocks("en", { message: notice }, THREAD) as [
    unknown,
    Actions,
  ];
  const button = actions.elements.at(-1);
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
  return { lines, requests, shown, takenBack };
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

  test.each([
    ["asked already", ASKED, "hideAlreadyAsked"],
    ["someone else's", NOT_THEIRS, "hideNotYours"],
    // Not that it is hidden: Slack never says so.
    ["hidden since", HIDDEN, "hideFailed"],
  ] as const)("judges again: %s sends nothing", async (_now, told, message) => {
    expect(await press(told)).toMatchObject({
      lines: line(message),
      requests: [],
    });
  });
});

describe("[Cancel request]", () => {
  const held = (locale: "ko" | "ja" | "en", message: SlackNoticeMessage) =>
    (slackHideBlocks(locale, { message }, THREAD)?.[1] as Actions | undefined)
      ?.elements;

  test("is under each answer that a request waits, and no other", async () => {
    expect(
      (["ko", "ja", "en"] as const).map((locale) => held(locale, "hideAsked")),
    ).toMatchObject(
      ["부탁 취소", "依頼を取り消す", "Cancel request"].map((text) => [
        {
          action_id: SLACK_INTERACTION_ACTIONS.hideWithdraw,
          text: { text },
          value: JSON.stringify({ t: THREAD }),
        },
      ]),
    );
    expect(held("en", "hideAlreadyAsked")).toEqual(held("en", "hideAsked"));
    for (const message of ["hideNotYours", "hideWithdrawn"] as const) {
      expect(slackHideBlocks("en", { message }, THREAD)).toBeUndefined();
    }
    expect((await press(MAY_ASK)).shown).toEqual([
      slackHideBlocks("en", { message: "hideAsked" }, THREAD),
    ]);
  });

  test("is under the answer to one who asks again in words", async () => {
    const rows: { body: { blocks?: unknown } }[] = [];
    await createOutboxSlackNoticeSink({
      enqueue: async (row: (typeof rows)[number]) => {
        rows.push(row);
      },
      readerLocale: async () => "ko",
    } as never).record({
      notice: { message: "hideAlreadyAsked" },
      threadTs: THREAD,
      channelId: "C0OPS",
      onceKey: "once",
    } as never);
    expect(rows[0]?.body.blocks).toEqual(
      slackHideBlocks("ko", { message: "hideAlreadyAsked" }, THREAD),
    );
  });

  test.each([
    ["one that waits", "withdrawn", "hideWithdrawn"],
    ["one cancelled before", "cancelled", "hideWithdrawnBefore"],
    ["one an owner hid for", "hidden", "hideDoneBefore"],
    ["one an owner refused", "refused", "hideRefusedBefore"],
    ["one that is not theirs", null, "hideWithdrawFailed"],
  ] as const)(
    "pressed for %s says so, of the presser's own request",
    async (_which, took, message) => {
      const pressed = await press(ASKED, undefined, {
        notice: "hideAsked",
        took,
      });
      expect(pressed.lines).toEqual([SLACK_NOTICE_MESSAGES.en[message]]);
      expect(pressed.shown).toEqual([undefined]);
      expect(pressed.requests).toEqual([]);
      expect(pressed.takenBack).toMatchObject([
        {
          workspaceId: "workspace",
          userId: "user",
          ref: { by: "slack", channelId: "C0OPS", threadTs: THREAD },
        },
      ]);
    },
  );

  test("[보안] pressed by one with no linked account takes nothing back", async () => {
    const pressed = await press(ASKED, undefined, {
      notice: "hideAlreadyAsked",
      took: "withdrawn",
      linked: false,
    });
    expect(pressed.takenBack).toEqual([]);
    expect(pressed.lines).toEqual([SLACK_NOTICE_MESSAGES.en.connect]);
  });
});
