import { beforeEach, describe, expect, test } from "bun:test";
import {
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  type SlackNoticeMessage,
} from "@werft-ai/contracts";
import type { Caller, SessionStop } from "@werft-ai/platform";
import type { Pressed } from "./slack-press-host.ts";
import { createWorkPress } from "./slack-work-stop.ts";

type Stopped = Awaited<ReturnType<SessionStop["stop"]>>;

const words = SLACK_NOTICE_MESSAGES.en;
const pressed = { userId: "U0ADA", locale: "en" } as Pressed;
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
let requests: number;

beforeEach(() => {
  answer = STOPPED;
  refused = null;
  stops = [];
  told = [];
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
  },
  {
    admit: async () => (refused === null ? { caller } : { refused }),
    tell: async (to, text) => {
      told.push({ to: to.userId, text });
    },
    newRequestId: () => `request-${++requests}`,
  },
);
const pressStop = () =>
  press(pressed, SLACK_INTERACTION_ACTIONS.workStop, value);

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
      "someone an admin restricted",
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
      await press(pressed, SLACK_INTERACTION_ACTIONS.permissionAllow, value),
    ).toBeNull();
    expect(stops).toEqual([]);
  });
});
