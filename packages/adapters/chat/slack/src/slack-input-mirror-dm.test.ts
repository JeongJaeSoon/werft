import { describe, expect, test } from "bun:test";
import type { ConversationInputId } from "@werft-ai/contracts";
import type {
  SurfaceOutboxEntry,
  UnmirroredWebInput,
} from "@werft-ai/platform";
import { SlackApiError, SlackRateLimitedError } from "./slack-config-api.ts";
import { enqueueSlackInputMirrors } from "./slack-outbox-enqueue.ts";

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
