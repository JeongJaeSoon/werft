import { describe, expect, test } from "bun:test";
import type { ConversationInputId } from "@werft-ai/contracts";
import type {
  SurfaceOutboxEntry,
  UnmirroredWebInput,
} from "@werft-ai/platform";
import { SlackApiError, SlackRateLimitedError } from "./slack-config-api.ts";
import {
  enqueueSlackInputMirrors,
  type SlackDmOpenWait,
} from "./slack-outbox-enqueue.ts";

// A web DM message reaches Slack through the person's DM with the app: a
// DM no topic placed yet is opened for the person's own message alone.

const base = {
  workspaceId: "019a0000-0000-7000-8000-0000000000a1",
  agentId: "019a0000-0000-7000-8000-0000000000a2",
  slackAppId: "019a0000-0000-7000-8000-0000000000a3",
  installationId: "019a0000-0000-7000-8000-0000000000a4",
  body: "hello from the web",
  senderName: "Ada",
  senderSlackUserId: "U0ADA",
  locale: null,
};
const inputOf = (
  place:
    | { place: "known"; channelId: string; threadTs: string }
    | { place: "open_dm"; dmUserId: string }
    | { place: "web_only"; reason: "dm_off" | "no_dm_scope" },
): UnmirroredWebInput => ({
  ...base,
  inputId: crypto.randomUUID() as ConversationInputId,
  ...place,
});

function pass(
  inputs: UnmirroredWebInput[],
  open: (token: string, user: string) => Promise<string>,
  token: string | null = "xoxb-fixture",
  clock: { wait: SlackDmOpenWait; now: number } = {
    wait: { until: 0, streak: 0 },
    now: 0,
  },
) {
  const opened: string[] = [];
  const enqueued: SurfaceOutboxEntry[] = [];
  const dropped: string[] = [];
  const warned: string[] = [];
  const run = enqueueSlackInputMirrors({
    outbox: {
      unmirroredInputs: async () => inputs,
      enqueue: async (entry) => {
        enqueued.push(entry);
        return "enqueued";
      },
      dropInputMirror: async (inputId) => {
        dropped.push(inputId);
        return true;
      },
    },
    slack: {
      openDirectMessage: async (botToken, user) => {
        opened.push(user);
        return open(botToken, user);
      },
    },
    botToken: async () => token,
    logger: { warn: (message) => warned.push(message) },
    limit: 10,
    dmOpenWait: clock.wait,
    now: () => clock.now,
  });
  return { run, opened, enqueued, dropped, warned };
}

describe("a web DM message's mirror", () => {
  test("only when the person wrote first from the web: their DM is opened once, with their Slack id, and the message goes to its top", async () => {
    const input = inputOf({ place: "open_dm", dmUserId: "U0ADA" });
    const t = pass([input], async () => "D0ADA");
    expect(await t.run).toBe(1);
    expect(t.opened).toEqual(["U0ADA"]);
    expect(t.dropped).toEqual([]);
    expect(t.enqueued).toEqual([
      expect.objectContaining({
        kind: "input_mirror",
        inputId: input.inputId,
        channelId: "D0ADA",
        threadTs: "",
        dedupeKey: `input_mirror:${input.inputId}`,
      }),
    ]);
  });

  test("a place already known opens no DM", async () => {
    const input = inputOf({
      place: "known",
      channelId: "D0PLACED",
      threadTs: "100.000100",
    });
    const t = pass([input], async () => {
      throw new Error("not to be opened");
    });
    expect(await t.run).toBe(1);
    expect(t.opened).toEqual([]);
    expect(t.enqueued).toEqual([
      expect.objectContaining({
        channelId: "D0PLACED",
        threadTs: "100.000100",
      }),
    ]);
  });

  test("no im:write, or the DM turned off: no DM is opened and the message stays on the web", async () => {
    const inputs = [
      inputOf({ place: "web_only", reason: "no_dm_scope" }),
      inputOf({ place: "web_only", reason: "dm_off" }),
    ];
    const t = pass(inputs, async () => "D0ADA");
    expect(await t.run).toBe(0);
    expect(t.opened).toEqual([]);
    expect(t.enqueued).toEqual([]);
    expect(t.dropped).toEqual(inputs.map((input) => input.inputId));
  });

  test("Slack refusing to open the DM leaves the message on the web, said in the log", async () => {
    const input = inputOf({ place: "open_dm", dmUserId: "U0ADA" });
    const t = pass([input], async () => {
      throw new SlackApiError("conversations.open", "cannot_dm_bot", true);
    });
    expect(await t.run).toBe(0);
    expect(t.enqueued).toEqual([]);
    expect(t.dropped).toEqual([input.inputId]);
    expect(t.warned).toHaveLength(1);
  });

  test("Slack not answering, or rate-limiting, leaves the message for the next pass", async () => {
    for (const error of [
      new SlackApiError("conversations.open", "fetch_failed", false),
      new SlackRateLimitedError("conversations.open", 30),
    ]) {
      const input = inputOf({ place: "open_dm", dmUserId: "U0ADA" });
      const t = pass([input], async () => {
        throw error;
      });
      expect(await t.run).toBe(0);
      expect(t.enqueued).toEqual([]);
      expect(t.dropped).toEqual([]);
    }
  });

  test("with no bot token the DM is not opened and the message waits", async () => {
    const input = inputOf({ place: "open_dm", dmUserId: "U0ADA" });
    const t = pass([input], async () => "D0ADA", null);
    expect(await t.run).toBe(0);
    expect(t.opened).toEqual([]);
    expect(t.dropped).toEqual([]);
  });
});

describe("Slack rate-limiting the DM open", () => {
  const opens = () => [
    inputOf({ place: "open_dm", dmUserId: "U0ADA" }),
    inputOf({ place: "open_dm", dmUserId: "U0BOB" }),
    inputOf({ place: "open_dm", dmUserId: "U0CY" }),
  ];
  const rateLimited = (stated: boolean) => async () => {
    throw new SlackRateLimitedError("conversations.open", 30, stated);
  };

  test("opens no other DM in that pass, nor in a pass before its retry-after, while a known place still goes; after it, the DMs open", async () => {
    const clock = { wait: { until: 0, streak: 0 }, now: 1_000_000 };
    const known = inputOf({
      place: "known",
      channelId: "D0PLACED",
      threadTs: "",
    });
    const first = pass(
      [...opens(), known],
      rateLimited(true),
      undefined,
      clock,
    );
    expect(await first.run).toBe(1);
    expect(first.opened).toEqual(["U0ADA"]);
    expect(first.enqueued).toEqual([
      expect.objectContaining({ channelId: "D0PLACED" }),
    ]);
    expect(first.dropped).toEqual([]);

    clock.now += 29_999;
    const early = pass(opens(), async () => "D0ADA", undefined, clock);
    expect(await early.run).toBe(0);
    expect(early.opened).toEqual([]);
    expect(early.dropped).toEqual([]);

    clock.now += 1;
    const after = pass(opens(), async () => "D0ADA", undefined, clock);
    expect(await after.run).toBe(3);
    expect(after.opened).toEqual(["U0ADA", "U0BOB", "U0CY"]);
    expect(clock.wait.streak).toBe(0);
  });

  test("one naming no wait holds the opens 10 s, doubled with each in a row up to 5 minutes", async () => {
    const clock = { wait: { until: 0, streak: 0 }, now: 0 };
    const waits: number[] = [];
    for (let round = 0; round < 7; round += 1) {
      clock.now = clock.wait.until;
      const t = pass(opens(), rateLimited(false), undefined, clock);
      await t.run;
      expect(t.opened).toHaveLength(1);
      waits.push(clock.wait.until - clock.now);
    }
    expect(waits).toEqual([
      10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000,
    ]);
  });
});

describe("Slack failing the DM open with no answer to go by", () => {
  const failures = [
    () =>
      new SlackApiError("conversations.open", "http_503", false, {
        httpStatus: 503,
      }),
    () =>
      new SlackApiError("conversations.open", "unexpected_answer", false, {
        httpStatus: 200,
      }),
    () => new SlackApiError("conversations.open", "fetch_failed", false),
  ];
  const opens = () => [
    inputOf({ place: "open_dm", dmUserId: "U0ADA" }),
    inputOf({ place: "open_dm", dmUserId: "U0BOB" }),
  ];

  test("a 5xx, an answer unread, or none: no open again for 10 s, then one, then none for 20 s, the message kept", async () => {
    for (const failure of failures) {
      const clock = { wait: { until: 0, streak: 0 }, now: 0 };
      const timeline: [number, number][] = [];
      for (const at of [0, 2_000, 4_000, 9_999, 10_000, 20_000, 29_999]) {
        clock.now = at;
        const t = pass(
          opens(),
          async () => {
            throw failure();
          },
          undefined,
          clock,
        );
        await t.run;
        expect(t.dropped).toEqual([]);
        timeline.push([at, t.opened.length]);
      }
      expect(timeline).toEqual([
        [0, 1],
        [2_000, 0],
        [4_000, 0],
        [9_999, 0],
        [10_000, 1],
        [20_000, 0],
        [29_999, 0],
      ]);
      expect(clock.wait).toEqual({ until: 30_000, streak: 2 });
    }
  });

  test("the wait doubles with each in a row up to 5 minutes, and an open that goes clears it", async () => {
    for (const failure of failures) {
      const clock = { wait: { until: 0, streak: 0 }, now: 0 };
      const waits: number[] = [];
      for (let round = 0; round < 7; round += 1) {
        clock.now = clock.wait.until;
        const t = pass(
          opens(),
          async () => {
            throw failure();
          },
          undefined,
          clock,
        );
        await t.run;
        expect(t.opened).toHaveLength(1);
        waits.push(clock.wait.until - clock.now);
      }
      expect(waits).toEqual([
        10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000,
      ]);
      clock.now = clock.wait.until;
      const back = pass(opens(), async () => "D0ADA", undefined, clock);
      expect(await back.run).toBe(2);
      expect(clock.wait.streak).toBe(0);
    }
  });
});
