import { describe, expect, test } from "bun:test";
import { conversationTurnIdSchema } from "@werft-ai/contracts";
import {
  type ChannelReadGate,
  SURFACE_OUTBOX_KIND_TABLE,
  type SurfaceOutboxClaim,
  type SurfaceOutboxEntry,
  type SurfaceOutboxSettle,
  type SurfaceOutboxStore,
} from "@werft-ai/platform";
import type { RowDelivery } from "./outbox-delivery.ts";
import { slackInboundBackoffMs } from "./slack-inbox.ts";
import { drainSlackOutbox } from "./slack-outbox.ts";
import { SLACK_SEND_MAX_ATTEMPTS } from "./slack-send-result.ts";

// What a turn read of other channels is judged again as its words are about
// to be posted: whatever then may not be shown is not posted.

const TURN = conversationTurnIdSchema.parse(crypto.randomUUID());
const SAID = { text: "Not posted. Ask again.", locale: "en" } as const;
const WITHHELD = { ...SAID, reason: "channel_read_withheld" };

const row = (over: Partial<SurfaceOutboxClaim> = {}): SurfaceOutboxClaim => ({
  id: "row-1",
  claimToken: crypto.randomUUID(),
  attempts: 1,
  workspaceId: "ws-1",
  agentId: "agent-1",
  appId: "app-1",
  installationId: "install-1",
  kind: "conversation_reply",
  channelId: "C0ROOM",
  threadTs: "1700000000.000100",
  surfaceUserId: null,
  sessionId: null,
  sessionLinkId: null,
  body: { text: "What #secret said." },
  dedupeKey: "conversation_reply:turn-1",
  conversationTurnId: TURN,
  ...over,
});

async function drain(
  claimed: SurfaceOutboxClaim,
  recheck: ChannelReadGate["recheck"],
  outsidersIn?: Parameters<typeof drainSlackOutbox>[0]["outsidersIn"],
  mayTell: ChannelReadGate["mayTell"] = async () => {
    throw new Error("the gate is away");
  },
) {
  const settlements: SurfaceOutboxSettle[] = [];
  const posted: string[] = [];
  const enqueued: SurfaceOutboxEntry[] = [];
  const asked: string[] = [];
  const batches = [[claimed], []];
  const send = async (input: Parameters<RowDelivery["direct"]>[0]) => {
    posted.push(input.row.body.text);
    return { kind: "sent" as const, ref: "1700000000.000200" };
  };
  const outbox: SurfaceOutboxStore = {
    enqueue: async (entry) => {
      enqueued.push(entry);
      return "enqueued";
    },
    readerLocale: async () => null,
    aiLabelFor: async () => null,
    advanceAnswered: async () => 0,
    closeFinishedLinks: async () => 0,
    unpostedInstructions: async () => [],
    unmirroredInputs: async () => [],
    dropInputMirror: async () => false,
    unansweredTurns: async () => [],
    afterTurnReplies: async () => [],
    promptCard: async () => null,
    progressLink: async () => null,
    postedCard: async () => null,
    unpromptedRequests: async () => [],
    unpromptedOwnerRequests: async () => [],
    expireSending: async () => [],
    closeUnaddressed: async () => [],
    closeOverdueHeld: async () => 0,
    matchMirrorEcho: async () => "no_candidate",
    untoldUncertain: async () => [],
    claim: async () => batches.shift() ?? [],
    beginSend: async () => true,
    settle: async (_fence, outcome) => {
      settlements.push(outcome);
      return true;
    },
  };
  await drainSlackOutbox({
    outbox,
    slack: {} as Parameters<typeof drainSlackOutbox>[0]["slack"],
    botToken: async () => "bot",
    delivery: {
      direct: send,
      notifiable: { notify: send },
      approvable: { requestDecision: send },
    } as unknown as RowDelivery,
    sharingOf: async () => "internal",
    ...(outsidersIn && { outsidersIn }),
    channelReads: {
      recheck: (turnId) => {
        asked.push(turnId);
        return recheck(turnId);
      },
      mayTell,
    },
    logger: { info: () => {}, warn: () => {} },
    consoleOrigin: null,
    batchSize: 10,
    leaseMs: 30_000,
    deadline: 1_000,
    now: () => 0,
  });
  return { settlements, posted, enqueued, asked };
}

describe("a turn's words, judged again before they are posted", () => {
  test("go when what the turn read may still be shown there", async () => {
    const sent = await drain(row(), async () => null);
    expect(sent.asked).toEqual([TURN]);
    expect(sent.posted).toEqual(["What #secret said."]);
    expect(sent.enqueued).toEqual([]);
  });

  test("an answer and both kinds of proposal are not posted once they may not, and the thread is told so once", async () => {
    for (const kind of [
      "conversation_reply",
      "task_proposal",
      "routine_proposal",
    ] as const) {
      const sent = await drain(row({ kind }), async () => WITHHELD);
      expect(sent.posted).toEqual([]);
      expect(sent.settlements).toEqual([
        { status: "failed", errorCode: "channel_read_withheld" },
      ]);
      expect(sent.enqueued).toEqual([
        expect.objectContaining({
          kind: "failure_notice",
          channelId: "C0ROOM",
          threadTs: "1700000000.000100",
          surfaceUserId: null,
          body: { ...SAID, tells: "answer.withheld" },
          dedupeKey: `channel_read_withheld:${TURN}`,
        }),
      ]);
    }
  });

  test("the words said in the answer's place are themselves posted", async () => {
    const sent = await drain(
      row({ body: { text: WITHHELD.text } }),
      async () => WITHHELD,
    );
    expect(sent.posted).toEqual([WITHHELD.text]);
    expect(sent.enqueued).toEqual([]);
  });

  test("when it cannot be judged they wait, then are given up unsent", async () => {
    const failing = async () => {
      throw new Error("the store is away");
    };
    const first = await drain(row(), failing);
    expect(first.posted).toEqual([]);
    expect(first.settlements).toEqual([
      {
        status: "pending",
        errorCode: "channel_read_unconfirmed",
        retryInMs: slackInboundBackoffMs(1),
      },
    ]);
    const last = await drain(
      row({ attempts: SLACK_SEND_MAX_ATTEMPTS }),
      failing,
    );
    expect(last.posted).toEqual([]);
    expect(last.settlements).toEqual([
      { status: "failed", errorCode: "channel_read_unconfirmed" },
    ]);
  });

  test("a row of no turn is not asked about", async () => {
    const sent = await drain(
      row({ kind: "welcome", conversationTurnId: null }),
      async () => WITHHELD,
    );
    expect(SURFACE_OUTBOX_KIND_TABLE.welcome.send).toBe("direct");
    expect(sent.asked).toEqual([]);
    expect(sent.posted).toHaveLength(1);
  });
});

describe("[보안] a direct message of a session told of other channels", () => {
  const told = (over: Partial<NonNullable<SurfaceOutboxClaim["told"]>>) =>
    row({
      kind: "reply",
      channelId: "D0PERSON",
      conversationTurnId: null,
      told: {
        workspaceId: "ws-1",
        agentId: "agent-1",
        installationId: "install-1",
        channelId: "D0PERSON",
        dm: true,
        personUserId: "user-1",
        channels: ["C0OTHER"],
        ...over,
      },
    });
  const fine = async () => null;
  const yes = async () => "yes" as const;
  const waits = {
    status: "pending" as const,
    errorCode: "channel_read_unconfirmed",
    retryInMs: slackInboundBackoffMs(1),
  };

  test("is posted when it is judged that it may be", async () => {
    const sent = await drain(told({}), fine, undefined, yes);
    expect(sent.posted).toEqual(["What #secret said."]);
  });

  test("waits while the judgement fails", async () => {
    const sent = await drain(told({}), fine);
    expect(sent.posted).toEqual([]);
    expect(sent.settlements).toEqual([waits]);
  });

  test("waits while which channels it was told of is not known", async () => {
    const sent = await drain(told({ channels: null }), fine, undefined, yes);
    expect(sent.posted).toEqual([]);
    expect(sent.settlements).toEqual([waits]);
  });

  test("is not posted when whose it is is not known", async () => {
    const sent = await drain(
      told({ personUserId: null }),
      fine,
      undefined,
      yes,
    );
    expect(sent.posted).toEqual([]);
    expect(sent.settlements).toEqual([
      { status: "failed", errorCode: "channel_read_withheld" },
    ]);
  });
});

describe("[보안] what a look-around says of other channels, as it is about to be posted", () => {
  const proposal = (over: Partial<SurfaceOutboxClaim> = {}) =>
    row({
      kind: "look_around_proposal",
      threadTs: "",
      conversationTurnId: null,
      body: { text: "Fix what #support asks.", members_only: true },
      ...over,
    });
  const fine: ChannelReadGate["recheck"] = async () => null;

  test("a card, the post cards go under and an overnight digest are posted where nobody is an outsider now, and not once one came in", async () => {
    for (const kind of [
      "look_around_proposal",
      "look_around_post",
      "routine_notice",
    ] as const) {
      const claimed = proposal({ kind });
      const asked: unknown[] = [];
      const sent = await drain(claimed, fine, async (place) => {
        asked.push(place);
        return "absent";
      });
      expect(asked).toEqual([claimed]);
      expect(sent.posted).toEqual([claimed.body.text]);

      const held = await drain(claimed, fine, async () => "present");
      expect(held.posted).toEqual([]);
      expect(held.settlements).toEqual([
        { status: "failed", errorCode: "outsiders_present" },
      ]);
    }
  });

  test("while who is there cannot be told it waits, then is given up unsent; with nothing to ask it cannot be told", async () => {
    for (const ask of [async () => "unknown" as const, undefined]) {
      const first = await drain(proposal(), fine, ask);
      expect(first.posted).toEqual([]);
      expect(first.settlements).toEqual([
        {
          status: "pending",
          errorCode: "outsiders_unconfirmed",
          retryInMs: slackInboundBackoffMs(1),
        },
      ]);
      const last = await drain(
        proposal({ attempts: SLACK_SEND_MAX_ATTEMPTS }),
        fine,
        ask,
      );
      expect(last.posted).toEqual([]);
      expect(last.settlements).toEqual([
        { status: "failed", errorCode: "outsiders_unconfirmed" },
      ]);
    }
  });

  test("one that says nothing of another channel is posted whoever is there, nobody asked", async () => {
    let asked = 0;
    const sent = await drain(
      proposal({ body: { text: "Fix the flaky test." } }),
      fine,
      async () => {
        asked += 1;
        return "present";
      },
    );
    expect([asked, sent.posted]).toEqual([0, ["Fix the flaky test."]]);
  });
});
