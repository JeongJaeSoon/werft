import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type {
  SurfaceOutboxBegun,
  SurfaceOutboxClaim,
  SurfaceOutboxKind,
} from "@werft-ai/platform";
import { startFakeSlackApi } from "@werft-ai/testkit/fakes/slack";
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
  begins: true | SurfaceOutboxBegun = true,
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
      return begins;
    },
  });
  return {
    outcome,
    begun,
    tokenReads,
    calls: fakeSlack.calls.slice(before).map((call) => call.method),
    posted: fakeSlack.messages.map((message) => message.channelId),
    names: fakeSlack.messages.map((message) => message.options.username),
  };
}

// The agent opens a direct message first only for the kinds in PERSON_KINDS.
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

const PERSON_KINDS: SurfaceOutboxKind[] = [
  "approval_dm",
  "agent_admin_dm",
  "publish_dm",
  "finish_dm",
];

describe("a row for a person", () => {
  const person = (kind: SurfaceOutboxKind) => ({
    ...rowOf(kind, "U0PERSON"),
    threadTs: "",
  });
  const agent = { agentName: "Notes Agent", taskTitle: null };
  const opening = async (
    error: string | null,
    row: SurfaceOutboxClaim,
  ): Promise<Awaited<ReturnType<typeof deliver>>> => {
    if (error !== null) fakeSlack.failures.set("conversations.open", error);
    try {
      return await deliver(row, null, agent);
    } finally {
      fakeSlack.failures.clear();
    }
  };

  for (const kind of PERSON_KINDS) {
    test(`${kind} is posted once in the app's DM, under Werft's name`, async () => {
      const sent = await opening(null, person(kind));
      expect(sent.outcome.kind).toBe("sent");
      expect(sent.calls).toEqual(["conversations.open", "chat.postMessage"]);
      expect(sent.posted).toEqual(["D0PERSON"]);
      expect(sent.names).toEqual(["Werft · Notes Agent"]);
    });

    test(`${kind} is posted once to the user id when no DM opens`, async () => {
      for (const error of ["missing_scope", "internal_error"]) {
        const sent = await opening(error, person(kind));
        expect(sent.outcome.kind).toBe("sent");
        expect(sent.posted).toEqual(["U0PERSON"]);
        expect(sent.names).toEqual(["Werft · Notes Agent"]);
      }
    });
  }

  test("the message to an approver is not named after the work it waits on", async () => {
    const sent = await deliver(person("approval_dm"), null, {
      ...agent,
      taskTitle: "Fix the login",
    });
    expect(sent.names).toEqual(["Werft · Notes Agent"]);
  });

  test("a post Slack did not take waits for its next try, posted nowhere else", async () => {
    fakeSlack.failures.set("chat.postMessage", "internal_error");
    try {
      const sent = await deliver(person("approval_dm"), null, agent);
      expect(sent.outcome.kind).toBe("retry");
      expect(sent.calls).toEqual(["conversations.open", "chat.postMessage"]);
    } finally {
      fakeSlack.failures.clear();
    }
  });

  test("a row whose own channel is a DM with no thread is still refused", async () => {
    for (const kind of [...PERSON_KINDS, "reply"] as const) {
      const sent = await deliver({ ...rowOf(kind, "D0PERSON"), threadTs: "" });
      expect(sent.outcome).toEqual({
        kind: "failed",
        code: "dm_thread_required",
      });
      expect(sent.calls).toEqual([]);
    }
  });
});

// An approval wait's reminder to an approver with a linked Slack account,
// which the store checks again just before the send.
describe("an approval wait's direct message", () => {
  for (const channelId of ["U0PERSON", "W0GRIDPERSON"]) {
    test(`goes to the app's DM with the approver ${channelId}`, async () => {
      const sent = await deliver({
        ...rowOf("approval_dm", channelId),
        threadTs: "",
        sessionId: "session-1",
        body: { text: "This task is paused.", approver_as: "requester" },
      });
      expect(sent.outcome.kind).toBe("sent");
      expect(sent.posted).toEqual([`D${channelId.slice(1)}`]);
    });
  }
});

test.each([
  ["workPaused", true],
  ["workPausedAwaitingInput", true],
  ["workPausedEmergencyStop", true],
  ["outsidePaused", true],
  ["outsidePausedBy", true],
  ["outsidePauseBlocked", true],
  // Gone on with by a press or a reply, in Slack.
  ["workPausedHeavyTokenUse", false],
  ["workStopped", false],
  ["outsidePauseFailed", false],
] as const)(
  "a thread's line links its session where it is gone on with there: %s",
  async (tells, links) => {
    const sessionId = crypto.randomUUID();
    const url = `https://console.example/sessions/${sessionId}`;
    await deliver(
      {
        ...rowOf("failure_notice", "C0PUBLIC"),
        sessionId,
        body: { tells, text: "Where it stands." },
      },
      "https://console.example",
    );
    expect(fakeSlack.messages[0]?.text.includes(url)).toBe(links);
  },
);

// The row has no session of its own (an image from before the kind would
// close it); the link to the session it tells of is in its body.
describe("a line to an agent's manager", () => {
  test("goes to the app's DM with them, with the link of the session named in its body", async () => {
    const sessionId = crypto.randomUUID();
    const sent = await deliver(
      {
        ...rowOf("agent_admin_dm", "U0ADMIN"),
        threadTs: "",
        body: { text: "Ran at Standard.", session_id: sessionId },
      },
      "https://console.example",
    );
    expect(sent.outcome.kind).toBe("sent");
    expect(sent.posted).toEqual(["D0ADMIN"]);
    expect(fakeSlack.messages[0]?.text).toContain(
      `https://console.example/sessions/${sessionId}`,
    );
  });

  test("about docker carries [Block] for its agent and the link to its settings", async () => {
    const agentId = crypto.randomUUID();
    const sent = await deliver(
      {
        ...rowOf("agent_admin_dm", "U0ADMIN"),
        threadTs: "",
        body: { text: "docker is on.", docker_agent_id: agentId },
      },
      "https://console.example",
    );
    expect(sent.outcome.kind).toBe("sent");
    const blocks = String(fakeSlack.messages[0]?.options?.blocks);
    expect(blocks).toContain('"action_id":"docker.block"');
    expect(blocks).toContain(`"value":"{\\"a\\":\\"${agentId}\\"}"`);
    expect(blocks).toContain(
      `https://console.example/agents/${agentId}?tab=runtime`,
    );
  });

  test.each([
    ["own", "docs", "/account?server=docs#linked-accounts"],
    ["agent", "docs", "/agents/agent-1?tab=mcp&server=docs"],
    ["workspace", "docs", "/settings/workspace/mcp-servers?server=docs"],
    // Kept by an earlier release.
    ["own", undefined, "/account#linked-accounts"],
    ["agent", undefined, "/agents/agent-1?tab=mcp"],
  ] as const)(
    "about work that waits for the %s account has a button to where %s is connected",
    async (account, server, path) => {
      await deliver(
        {
          ...rowOf("failure_notice", "D0ASKER"),
          body: {
            tells: "tool.reconnect",
            text: "It needs a connection.",
            connects: {
              account,
              again: true,
              ...(server === undefined ? {} : { server }),
            },
            locale: "en",
          },
        },
        "https://console.example",
      );
      const url = `https://console.example${path}`;
      const blocks = JSON.parse(
        String(fakeSlack.messages[0]?.options?.blocks),
      ) as { type: string }[];
      expect(blocks.filter(({ type }) => type === "actions")).toMatchObject([
        { elements: [{ text: { text: "Connect again" }, url }] },
      ]);
    },
  );

  test("about a guest's pause links the agent's channel settings, with no button", async () => {
    const agentId = crypto.randomUUID();
    const sent = await deliver(
      {
        ...rowOf("agent_admin_dm", "U0ADMIN"),
        threadTs: "",
        body: { text: "The account is paused.", channels_agent_id: agentId },
      },
      "https://console.example",
    );
    expect(sent.outcome.kind).toBe("sent");
    expect(fakeSlack.messages[0]?.text).toContain(
      `https://console.example/agents/${agentId}?tab=slack`,
    );
    expect(String(fakeSlack.messages[0]?.options?.blocks)).not.toContain(
      "docker.block",
    );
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
