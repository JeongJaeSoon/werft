import { describe, expect, test } from "bun:test";
import { slackAccountUsedLine } from "@werft-ai/contracts";
import {
  type SurfaceAiLabel,
  type SurfaceOutboxClaim,
  THREAD_POST_TEXT_MAX,
} from "@werft-ai/platform";
import { createRowDelivery } from "./outbox-delivery.ts";
import type { SlackBotSender, SlackSendResponse } from "./slack-config-api.ts";
import { SLACK_TEXT_MAX } from "./slack-outbox-render.ts";

// What a personal session posted to its thread goes out as the agent's words
// over one line: whose account of which servers it was made with.

const USED = slackAccountUsedLine("ko", {
  slackUserId: "U0OWNER",
  servers: ["Linear", "Linear", "<!channel>"],
});

const post: SurfaceOutboxClaim = {
  id: "row-1",
  claimToken: crypto.randomUUID(),
  attempts: 1,
  workspaceId: "ws-1",
  agentId: "agent-1",
  appId: "slack-app-1",
  installationId: "installation-1",
  kind: "thread_post",
  channelId: "C0ROOM",
  threadTs: "1700000000.000100",
  surfaceUserId: null,
  sessionId: "session-1",
  sessionLinkId: null,
  body: { text: "The summary.", foot: { text: USED }, locale: "ko" },
  dedupeKey: "thread_post:C0ROOM:1700000000.000100:session-1:abc",
};

type Sent = {
  method: "post" | "ephemeral";
  channelId?: string;
  threadTs?: string;
  text?: string;
  blocks?: unknown[];
};
const OK: SlackSendResponse = {
  httpStatus: 200,
  retryAfterHeader: null,
  body: { ok: true, ts: "1700000000.000200" },
};

async function deliver(aiLabel?: SurfaceAiLabel, refuseBlocks = false) {
  const sent: Sent[] = [];
  let refused = refuseBlocks;
  const send =
    (method: Sent["method"]) => async (_token: string, input: object) => {
      sent.push({ method, ...(input as Omit<Sent, "method">) });
      if (!refused || !("blocks" in input)) return OK;
      refused = false;
      return { ...OK, body: { ok: false, error: "invalid_blocks" } };
    };
  const outcome = await createRowDelivery({
    slack: {
      postMessage: send("post") as SlackBotSender["postMessage"],
      postEphemeral: send("ephemeral") as SlackBotSender["postEphemeral"],
      userImage: async () => null,
    },
    botToken: async () => "bot",
    consoleOrigin: "https://console.example",
  }).direct({
    row: post,
    attempts: 1,
    begin: async () => ({
      agentName: "Notes Agent",
      taskTitle: null,
      ...(aiLabel === undefined ? {} : { aiLabel }),
    }),
  });
  return { sent, outcome };
}

describe("a thread post as it is sent", () => {
  test("names each server once, and none as a Slack control", () => {
    expect(USED).toBe(
      "<@U0OWNER> 님의 Linear, &lt;!channel&gt; 계정을 썼습니다.",
    );
  });

  test("goes to its thread as a post everyone there reads, over whose account it used", async () => {
    const { sent, outcome } = await deliver({ requestedBy: null });
    expect(outcome.kind).toBe("sent");
    expect(sent).toHaveLength(1);
    const [only] = sent;
    expect(only).toMatchObject({
      method: "post",
      channelId: "C0ROOM",
      threadTs: "1700000000.000100",
    });
    expect(only?.text).toStartWith("The summary.\n\n");
    expect(only?.text).toEndWith(USED);
    const [said, foot] = only?.blocks ?? [];
    expect(JSON.stringify(said)).toContain("The summary.");
    expect(JSON.stringify(foot)).toContain(USED);
  });

  test("still says whose account when Slack refuses the blocks and the text goes alone", async () => {
    const { sent } = await deliver(undefined, true);
    expect(sent.map((call) => "blocks" in call)).toEqual([true, false]);
    expect(sent[1]?.text).toEndWith(USED);
    // Everyone's post, whatever Slack answers.
    expect(sent.map(({ method }) => method)).toEqual(["post", "post"]);
  });

  test("takes a text as long as the post tool takes", () => {
    expect(THREAD_POST_TEXT_MAX).toBe(SLACK_TEXT_MAX);
  });
});
