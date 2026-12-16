import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { SurfaceOutboxClaim, SurfaceOutboxKind } from "@werft-ai/platform";
import { startFakeSlackApi } from "@werft-ai/testkit/fake-slack-api";
import { createRowDelivery } from "./outbox-delivery.ts";
import { createSlackBotApi } from "./slack-config-api.ts";

const TOKEN = "xoxb-user-channel";
const SLACK_APP = "slack-app-user-channel";

const fakeSlack = startFakeSlackApi();
beforeAll(() => {
  fakeSlack.apps.set(SLACK_APP, {
    appId: SLACK_APP,
    clientId: "client",
    clientSecret: "client-secret",
    signingSecret: "signing-secret",
    manifest: null,
    botTokens: [TOKEN],
  });
});
afterAll(() => fakeSlack.stop());

function rowOf(kind: SurfaceOutboxKind, channelId: string): SurfaceOutboxClaim {
  return {
    id: `row-${kind}-${channelId}`,
    claimToken: "claim-1",
    attempts: 1,
    workspaceId: "ws-1",
    agentId: "agent-1",
    appId: SLACK_APP,
    installationId: "installation-1",
    kind,
    channelId,
    threadTs: kind === "model_notice" ? "" : "100.000100",
    surfaceUserId: null,
    sessionId: kind === "model_notice" ? "session-1" : null,
    sessionLinkId: null,
    body: { text: "Done." },
    dedupeKey: `${kind}:${channelId}`,
  };
}

async function deliver(
  row: SurfaceOutboxClaim,
  consoleOrigin: string | null = null,
) {
  fakeSlack.messages.length = 0;
  const before = fakeSlack.calls.length;
  let begun = false;
  let tokenReads = 0;
  const delivery = createRowDelivery({
    slack: createSlackBotApi({ apiUrl: fakeSlack.url }),
    botToken: async () => {
      tokenReads += 1;
      return TOKEN;
    },
    consoleOrigin,
  });
  const outcome = await delivery.direct({
    row,
    attempts: row.attempts,
    begin: async () => {
      begun = true;
      return true;
    },
  });
  return {
    outcome,
    begun,
    tokenReads,
    calls: fakeSlack.calls.slice(before).map((call) => call.method),
    posted: fakeSlack.messages.map((message) => message.channelId),
    texts: fakeSlack.messages.map((message) => message.text),
  };
}

// The agent never opens a direct message first, and chat.postMessage with a
// user id as the channel would do just that.
const REFUSED_KINDS: SurfaceOutboxKind[] = [
  "instruction",
  "reply",
  "notice",
  "failure_notice",
  "input_notice",
  "welcome",
  "action_notice",
  "model_notice",
];

describe("an outbox row whose channel is a Slack user id", () => {
  for (const kind of REFUSED_KINDS) {
    for (const channelId of ["U0PERSON", "W0GRIDPERSON"]) {
      test(`a ${kind} to ${channelId} fails before any Slack call`, async () => {
        const sent = await deliver(rowOf(kind, channelId));
        expect(sent.outcome).toEqual({ kind: "failed", code: "user_channel" });
        expect(sent.begun).toBe(false);
        expect(sent.tokenReads).toBe(0);
        expect(sent.calls).toEqual([]);
        expect(sent.posted).toEqual([]);
      });
    }
  }
});

// The one opening: an approval wait's reminder to an approver with a linked
// Slack account, which the store checks again just before the send.
describe("an approval wait's direct message", () => {
  for (const channelId of ["U0PERSON", "W0GRIDPERSON"]) {
    test(`goes to the approver's Slack user id ${channelId}`, async () => {
      const sent = await deliver({
        ...rowOf("approval_dm", channelId),
        threadTs: "",
        sessionId: "session-1",
        body: { text: "This task is paused.", approver_as: "requester" },
      });
      expect(sent.outcome.kind).toBe("sent");
      expect(sent.posted).toEqual([channelId]);
    });
  }
});

// A guest's pause, told to each admin of the agent, links where the account
// is turned on again; its line in the channel links nothing.
describe("a guest pause's line", () => {
  const row = (channelId: string): SurfaceOutboxClaim => ({
    ...rowOf("agent_account_notice", channelId),
    threadTs: "",
    body: { text: "The agent account is paused.", look: "notice" },
  });

  for (const channelId of ["U0ADMIN", "W0GRIDADMIN"]) {
    test(`goes to the admin's Slack user id ${channelId} with the agent's Slack settings linked`, async () => {
      const sent = await deliver(row(channelId), "https://console.example");
      expect(sent.outcome.kind).toBe("sent");
      expect(sent.posted).toEqual([channelId]);
      expect(sent.texts[0]).toContain(
        "<https://console.example/agents/agent-1?tab=slack|",
      );
    });
  }

  test("goes to the channel at its top with no link", async () => {
    const sent = await deliver(row("C0GUEST"), "https://console.example");
    expect(sent.outcome.kind).toBe("sent");
    expect(sent.posted).toEqual(["C0GUEST"]);
    expect(sent.texts[0]).not.toContain("console.example");
  });
});

describe("an outbox row whose channel is a conversation", () => {
  for (const channelId of ["C0PUBLIC", "G0PRIVATE", "D0DIRECT"]) {
    test(`a reply to ${channelId} is posted`, async () => {
      const sent = await deliver(rowOf("reply", channelId));
      expect(sent.outcome.kind).toBe("sent");
      expect(sent.begun).toBe(true);
      expect(sent.posted).toEqual([channelId]);
    });
  }
});
