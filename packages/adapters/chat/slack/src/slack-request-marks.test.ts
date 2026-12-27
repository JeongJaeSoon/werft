import { beforeEach, describe, expect, test } from "bun:test";
import type { SlackStatusEmoji } from "@werft-ai/contracts";
import {
  type SlackRequestMark,
  type SlackRequestMarks,
  sweepSlackRequestMarks,
} from "./slack-request-marks.ts";

type Answer = { httpStatus: number; body: unknown; retryAfterHeader?: string };

const OK: Answer = { httpStatus: 200, body: { ok: true } };
const refusal = (error: string): Answer => ({
  httpStatus: 200,
  body: { ok: false, error },
});

const mark = (over: Partial<SlackRequestMark> = {}): SlackRequestMark => ({
  workspaceId: "w",
  agentId: "a",
  slackAppId: "app",
  channelId: "C0",
  ts: "1.1",
  wanted: "white_check_mark",
  current: false,
  placed: ["eyes"],
  tries: 0,
  ...over,
});

let calls: string[];
let answers: Map<string, Answer | Error>;
let settled: Parameters<SlackRequestMarks<SlackRequestMark>["settle"]>[1][];
let warned: [string, Record<string, unknown> | undefined][];

beforeEach(() => {
  warned = [];
  calls = [];
  answers = new Map();
  settled = [];
});

const call = (verb: string) => (_token: string, input: { name: string }) => {
  const named = `${verb} ${input.name}`;
  calls.push(named);
  const answer = answers.get(named) ?? OK;
  return answer instanceof Error
    ? Promise.reject(answer)
    : Promise.resolve({ retryAfterHeader: null, ...answer });
};

const sweep = (
  due: SlackRequestMark[],
  over: { held?: boolean; token?: string | null; deadline?: number } = {},
) =>
  sweepSlackRequestMarks({
    marks: {
      due: () => Promise.resolve(due),
      hold: () => Promise.resolve(over.held ?? true),
      settle: (_mark, outcome) => {
        settled.push(outcome);
        return Promise.resolve();
      },
    },
    slack: {
      addReaction: call("add"),
      removeReaction: call("remove"),
    } as never,
    botToken: () =>
      Promise.resolve(over.token === undefined ? "held" : over.token),
    logger: { warn: (message, fields) => void warned.push([message, fields]) },
    limit: 10,
    deadline: over.deadline ?? Date.now() + 10_000,
  });

describe("moving the emoji on a message that asked", () => {
  test("the new one goes on before the old ones come off", async () => {
    const placed: SlackStatusEmoji[] = ["eyes", "raising_hand"];
    expect(await sweep([mark({ placed })])).toEqual({ shown: 1 });
    expect(calls).toEqual([
      "add white_check_mark",
      "remove eyes",
      "remove raising_hand",
    ]);
    expect(settled).toEqual([{ kind: "shown" }]);
  });

  test("none to show only takes the agent's own off", async () => {
    await sweep([mark({ wanted: "none" })]);
    expect(calls).toEqual(["remove eyes"]);
  });

  describe("one that is to come off and does not", () => {
    const off = (over: Partial<SlackRequestMark> = {}) =>
      sweep([mark({ wanted: "none", ...over })]);
    const told = (error: string, gave_up: boolean): typeof warned => [
      [
        "Slack emoji of a request not taken off",
        { agent_id: "a", channel_id: "C0", ts: "1.1", error, gave_up },
      ],
    ];

    test("is told of when Slack will not take it off", async () => {
      answers.set("remove eyes", refusal("not_in_channel"));
      await off();
      expect(settled).toEqual([{ kind: "refused" }]);
      expect(warned).toEqual(told("not_in_channel", true));
    });

    test("is told of when the app has no token left", async () => {
      await sweep([mark({ wanted: "none" })], { token: null });
      expect(settled).toEqual([{ kind: "refused" }]);
      expect(warned).toEqual(told("no_token", true));
    });

    test("is tried again, and told of once, at the tries a send gets", async () => {
      answers.set("remove eyes", { httpStatus: 503, body: null });
      for (let tries = 0; tries < 8; tries += 1) await off({ tries });
      expect(settled.map(({ kind }) => kind)).toEqual(Array(8).fill("again"));
      expect(warned).toEqual(told("http_503", false));
    });

    test("is told of to no one once its message is gone", async () => {
      answers.set("remove eyes", refusal("message_not_found"));
      await off();
      expect(settled).toEqual([{ kind: "refused" }]);
      expect(warned).toEqual([]);
    });
  });

  test("one Slack holds already, or holds no more, is as asked for", async () => {
    answers.set("add white_check_mark", refusal("already_reacted"));
    answers.set("remove eyes", refusal("no_reaction"));
    await sweep([mark()]);
    expect(settled).toEqual([{ kind: "shown" }]);
  });

  test("one that shows it already asks Slack nothing", async () => {
    expect(await sweep([mark({ current: true })])).toEqual({ shown: 0 });
    expect(calls).toEqual([]);
    expect(settled).toEqual([{ kind: "shown" }]);
  });

  test.each([
    ["42", 42_000],
    ["0", 1_000],
    ["soon", 1_000],
  ])(
    "Slack's wait (%s) is waited, the old one left on until the new one is",
    async (retryAfterHeader, afterMs) => {
      answers.set("add white_check_mark", {
        httpStatus: 429,
        body: null,
        retryAfterHeader,
      });
      await sweep([mark()]);
      expect(calls).toEqual(["add white_check_mark"]);
      expect(settled).toEqual([{ kind: "again", afterMs }]);
    },
  );

  test.each([
    ["an outage", { httpStatus: 503, body: null }],
    ["an unknown error", refusal("internal_error")],
    ["no answer", new Error("reset")],
  ])("%s is tried again, later each time", async (_name, answer) => {
    answers.set("add white_check_mark", answer);
    await sweep([mark(), mark({ tries: 3 })]);
    const waits = settled.map((one) =>
      one.kind === "again" ? one.afterMs : null,
    );
    expect(waits[0]).toBeGreaterThan(0);
    expect(waits[1]).toBeGreaterThan(waits[0] ?? Number.POSITIVE_INFINITY);
  });

  test.each(["message_not_found", "too_many_reactions", "missing_scope"])(
    "%s ends it",
    async (error) => {
      answers.set("add white_check_mark", refusal(error));
      await sweep([mark()]);
      expect(settled).toEqual([{ kind: "refused" }]);
    },
  );

  test("one another pass has, or past the deadline, is left alone", async () => {
    await sweep([mark()], { held: false });
    await sweep([mark()], { deadline: Date.now() - 1 });
    expect(calls).toEqual([]);
    expect(settled).toEqual([]);
  });

  test("an app with no token is asked for none again", async () => {
    await sweep([mark()], { token: null });
    expect(calls).toEqual([]);
    expect(settled).toEqual([{ kind: "refused" }]);
  });
});
