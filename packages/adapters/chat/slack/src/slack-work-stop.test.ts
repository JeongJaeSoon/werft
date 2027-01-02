import { beforeEach, describe, expect, test } from "bun:test";
import {
  AGENT_BUDGET_ZERO_REASON,
  CODE_CHANNEL_REFUSAL_NOTICE,
  CODE_CHANNEL_REFUSALS,
  codeChannelId,
  RESTRICTED_BY_ADMIN_REASON,
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  type SlackNoticeMessage,
} from "@werft-ai/contracts";
import {
  type Caller,
  type CodeChannelAsk,
  type CodeChannelAsked,
  SessionServiceError,
  type SessionStop,
} from "@werft-ai/platform";
import { slackOutboxPresentation } from "./slack-outbox-render.ts";
import type { Pressed } from "./slack-press-host.ts";
import type { PausedWorkContinuer } from "./slack-work-continue.ts";
import { createWorkPress } from "./slack-work-stop.ts";

type Stopped = Awaited<ReturnType<SessionStop["stop"]>>;

const words = SLACK_NOTICE_MESSAGES.en;
const pressed = {
  userId: "U0ADA",
  channelId: "C1",
  locale: "en",
} as Pressed;
const caller = { workspaceId: "w1" } as unknown as Caller;
const value = { s: "s1", r: "l1" };
const STOPPED: Stopped = {
  outcome: "stopped",
  interrupted: true,
  cancelled: 0,
  closed: false,
};

let answer: Stopped;
let refused: string | null;
let stops: unknown[][];
let told: { to: string; text: string }[];
let goesOn: () => ReturnType<PausedWorkContinuer>;
let continues: unknown[][];
let drawn: string[];
let requests: number;

beforeEach(() => {
  answer = STOPPED;
  refused = null;
  stops = [];
  told = [];
  continues = [];
  drawn = [];
  requests = 0;
});

const press = createWorkPress(
  {
    stops: {
      stop: async (...args) => {
        stops.push(args);
        return answer;
      },
    },
    pausedWork: (...args) => {
      continues.push(args);
      return goesOn();
    },
  },
  {
    admit: async () => (refused === null ? { caller } : { refused }),
    tell: async (to, { text }) => {
      told.push({ to: to.userId, text });
    },
    settle: async (_to, messageTs) => {
      drawn.push(messageTs);
    },
    newRequestId: () => `request-${++requests}`,
  },
);
const pressStop = () =>
  press(pressed, SLACK_INTERACTION_ACTIONS.workStop, value, "200.1");

describe("[Continue] on the line of work paused for heavy token use", () => {
  const pressContinue = () =>
    press(pressed, SLACK_INTERACTION_ACTIONS.workContinue, value, "200.1");

  test("its line has the button that names its session and thread", () => {
    const row = {
      kind: "failure_notice",
      body: { tells: "workPausedHeavyTokenUse", text: "paused", locale: "en" },
    } as const;
    const drawnAs = JSON.stringify(
      slackOutboxPresentation({ ...row, sessionId: "s1", sessionLinkId: "l1" }),
    );
    expect(drawnAs).toContain(SLACK_INTERACTION_ACTIONS.workContinue);
    expect(drawnAs).toContain(JSON.stringify(JSON.stringify(value)));
  });

  test.each(["continued", "went_on"] as const)(
    "has it go on for the presser and draws its line again: %s",
    async (went) => {
      goesOn = async () => went;
      expect(await pressContinue()).toBe(`work_${went}`);
      expect(continues).toEqual([
        [
          caller,
          {
            sessionId: "s1",
            channelId: "C1",
            messageTs: "200.1",
            slackUserId: "U0ADA",
          },
        ],
      ]);
      expect(drawn).toEqual(["200.1"]);
      expect(told).toEqual([]);
    },
  );

  test("whoever may not send to the agent there reaches no session", async () => {
    refused = "surface_mismatch";
    expect(await pressContinue()).toBe("refused:surface_mismatch");
    expect(continues).toEqual([]);
  });

  test.each<
    [SlackNoticeMessage, ConstructorParameters<typeof SessionServiceError>]
  >([
    ["workPausedOverBudget", ["BUDGET_EXCEEDED", "over"]],
    [
      "workViewOnly",
      ["FORBIDDEN", "view", undefined, { reason_code: "share_view_only" }],
    ],
    [
      "restrictedByAdmin",
      [
        "FORBIDDEN",
        "denied",
        undefined,
        { reason_code: RESTRICTED_BY_ADMIN_REASON },
      ],
    ],
    [
      "agentUnavailable",
      [
        "AGENT_NOT_RUNNABLE",
        "no budget",
        undefined,
        { reason_code: AGENT_BUDGET_ZERO_REASON },
      ],
    ],
  ])("one it does not go on for is told %s, alone", async (word, error) => {
    goesOn = () => Promise.reject(new SessionServiceError(...error));
    expect(await pressContinue()).toBe(`refused:${word}`);
    expect(told).toEqual([{ to: "U0ADA", text: words[word] }]);
    expect(drawn).toEqual([]);
  });
});

describe("[Stop] on a progress message", () => {
  test("stops the session's work for the presser, each press its own stop, and says nothing the message does not", async () => {
    expect([await pressStop(), await pressStop()]).toEqual([
      "work_stopped",
      "work_stopped",
    ]);
    expect(stops).toEqual([
      [caller, "s1", { idempotencyKey: "slack-stop:press:request-1" }],
      [caller, "s1", { idempotencyKey: "slack-stop:press:request-2" }],
    ]);
    expect(told).toEqual([]);
  });

  test.each<[string, Stopped, string, SlackNoticeMessage]>([
    [
      "someone who may not stop it",
      { outcome: "not_permitted" },
      "refused:not_permitted",
      "stopNotPermitted",
    ],
    [
      "someone who may only view it",
      { outcome: "view_only" },
      "refused:view_only",
      "workViewOnly",
    ],
    [
      "someone an owner restricted",
      { outcome: "restricted" },
      "refused:restricted",
      "restrictedByAdmin",
    ],
    [
      "a press when nothing runs",
      { outcome: "nothing_running" },
      "nothing_running",
      "nothingToStop",
    ],
    [
      "a stop that cancelled a waiting message",
      { ...STOPPED, cancelled: 1 } as Stopped,
      "work_stopped",
      "sessionStoppedQueued",
    ],
    [
      "a stop of the running turn alone",
      { ...STOPPED, turnAlone: true } as Stopped,
      "work_stopped",
      "turnStopped",
    ],
    [
      "a stop others' input outlives",
      { ...STOPPED, othersWait: true } as Stopped,
      "work_stopped",
      "sessionStoppedOthersWait",
    ],
  ])("%s is told, to the presser alone", async (_, stopped, result, word) => {
    answer = stopped;
    expect(await pressStop()).toBe(result);
    expect(told).toEqual([
      { to: "U0ADA", text: words[word].replace("{count}", "1") },
    ]);
  });

  test("work already closed takes the press as nothing new", async () => {
    answer = { outcome: "closed" };
    expect(await pressStop()).toBe("work_closed");
    expect(told).toEqual([]);
  });

  test("whoever may not send to the agent there reaches no stop", async () => {
    refused = "surface_mismatch";
    expect(await pressStop()).toBe("refused:surface_mismatch");
    expect(stops).toEqual([]);
  });

  test("any other button is not its to answer", async () => {
    expect(
      await press(
        pressed,
        SLACK_INTERACTION_ACTIONS.permissionAllow,
        value,
        "200.1",
      ),
    ).toBeNull();
    expect(stops).toEqual([]);
  });
});

describe("[Move to a code channel] on a progress message", () => {
  const moving = (asked: CodeChannelAsked) => {
    const asks: CodeChannelAsk[] = [];
    const move = createWorkPress(
      {
        codeChannels: {
          ask: async (input) => {
            asks.push(input);
            return asked;
          },
          isOpen: async () => false,
          audienceOfRow: async () => null,
        },
      },
      {
        admit: async () => (refused === null ? { caller } : { refused }),
        tell: async (to, { text }) => {
          told.push({ to: to.userId, text });
        },
        settle: async () => {},
        newRequestId: () => "request",
      },
    );
    const go = () =>
      move(pressed, SLACK_INTERACTION_ACTIONS.codeChannelOpen, value, "200.1");
    return { asks, go };
  };

  test("asks for whoever pressed, and tells them it is opening", async () => {
    const id = codeChannelId(crypto.randomUUID());
    const { asks, go } = moving({ outcome: "asked", id });
    expect(await go()).toBe("code_channel_asked");
    expect(asks).toEqual([
      {
        sessionId: "s1",
        requestedBy: null,
        slackUserId: "U0ADA",
        locale: "en",
      },
    ]);
    expect(told).toEqual([{ to: "U0ADA", text: words.codeChannelOpening }]);
  });

  test("every reason the work stays is told to the presser alone", async () => {
    for (const reason of CODE_CHANNEL_REFUSALS) {
      // Said once a channel could not be opened, after the press.
      if (reason === "open_failed" || reason === "not_permitted") continue;
      told = [];
      const { go } = moving({ outcome: "refused", reason });
      expect(await go()).toBe(`refused:code_channel_${reason}`);
      expect(told).toEqual([
        { to: "U0ADA", text: words[CODE_CHANNEL_REFUSAL_NOTICE[reason]] },
      ]);
    }
  });

  test("work already moved, and work begun in a code channel, are told apart", async () => {
    const channelId = "C0CODE";
    expect(await moving({ outcome: "there", channelId }).go()).toBe(
      "code_channel_there",
    );
    expect(await moving({ outcome: "nested" }).go()).toBe(
      "code_channel_nested",
    );
    expect(told).toEqual([
      { to: "U0ADA", text: words.codeChannelThere },
      { to: "U0ADA", text: words.codeChannelNested },
    ]);
  });

  test("[보안] someone who may not ask the work for anything moves nothing", async () => {
    refused = "surface_ceiling";
    const { asks, go } = moving({ outcome: "opening" });
    expect(await go()).toBe("refused:surface_ceiling");
    expect(asks).toEqual([]);
  });

  test("with no code channels wired the press does nothing", async () => {
    expect(
      await press(
        pressed,
        SLACK_INTERACTION_ACTIONS.codeChannelOpen,
        value,
        "200.1",
      ),
    ).toBe("ignored");
  });
});
