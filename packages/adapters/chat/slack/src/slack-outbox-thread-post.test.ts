import { expect, test } from "bun:test";
import type {
  SurfaceOutboxClaim,
  SurfaceOutboxSettle,
  SurfaceOutboxStore,
} from "@werft-ai/platform";
import { createRowDelivery, type RowDeliveryDeps } from "./outbox-delivery.ts";
import { drainSlackOutbox } from "./slack-outbox.ts";
import { SLACK_SEND_MAX_ATTEMPTS } from "./slack-send-result.ts";

// [Security] What a session attached to a thread posts there is judged again
// at each try to send it, as the channel may have changed while it waited.

type Deps = Parameters<typeof drainSlackOutbox>[0];

async function sent(
  body: SurfaceOutboxClaim["body"],
  over: Partial<Pick<Deps, "sharingOf" | "outsidersIn">> & {
    attempts?: number;
  } = {},
) {
  const { attempts = 1, ...asked } = over;
  const posted: string[] = [];
  const settled: SurfaceOutboxSettle[] = [];
  const left: SurfaceOutboxClaim[][] = [
    [
      {
        id: "post",
        claimToken: crypto.randomUUID(),
        attempts,
        workspaceId: "ws-1",
        agentId: "agent-1",
        appId: "app-1",
        installationId: "install-1",
        kind: "thread_post",
        channelId: "C0ROOM",
        threadTs: "1700000000.000100",
        surfaceUserId: null,
        sessionId: crypto.randomUUID(),
        sessionLinkId: null,
        body,
        dedupeKey: "post",
      },
    ],
  ];
  const none = async () => [];
  const outbox = {
    advanceAnswered: async () => 0,
    unpostedInstructions: none,
    unmirroredInputs: none,
    unansweredTurns: none,
    afterTurnReplies: none,
    unpromptedRequests: none,
    unpromptedOwnerRequests: none,
    expireSending: none,
    closeFinishedLinks: async () => 0,
    closeUnaddressed: none,
    closeOverdueHeld: async () => 0,
    untoldUncertain: none,
    claim: async () => left.shift() ?? [],
    beginSend: async () => true,
    settle: async (_fence: unknown, outcome: SurfaceOutboxSettle) => {
      settled.push(outcome);
      return true;
    },
  } as unknown as SurfaceOutboxStore;
  const slack = {
    postMessage: async (_token: string, input: { text: string }) => {
      posted.push(input.text);
      return {
        httpStatus: 200,
        retryAfterHeader: null,
        body: { ok: true, ts: "1700000000.000200" },
      };
    },
  } as unknown as RowDeliveryDeps["slack"];
  const botToken = async () => crypto.randomUUID();
  await drainSlackOutbox({
    outbox,
    slack: slack as unknown as Deps["slack"],
    botToken,
    delivery: createRowDelivery({ slack, botToken, consoleOrigin: null }),
    sharingOf: async () => "internal",
    outsidersIn: async () => "absent",
    ...asked,
    logger: { info: () => {}, warn: () => {} },
    consoleOrigin: null,
    batchSize: 10,
    leaseMs: 30_000,
    deadline: Date.now() + 30_000,
  });
  return {
    posted,
    end: settled.map((end) =>
      end.status === "sent" ? [end.status] : [end.status, end.errorCode],
    ),
  };
}

const REVIEWED = { text: "The summary." };
const UNREAD = { ...REVIEWED, members_only: true as const };

test.each([
  ["one its person approved", REVIEWED],
  ["one nobody read first", UNREAD],
])("%s goes to a channel of the company's", async (_name, body) => {
  expect(await sent(body)).toEqual({
    posted: ["The summary."],
    end: [["sent"]],
  });
});

test("neither goes to a channel another organization shares by then", async () => {
  for (const body of [REVIEWED, UNREAD]) {
    expect(await sent(body, { sharingOf: async () => "external" })).toEqual({
      posted: [],
      end: [["failed", "channel_shared"]],
    });
  }
});

test("a channel Slack does not tell of is asked about again, and the post is given up in the end", async () => {
  const sharingOf = async () => null;
  expect(await sent(REVIEWED, { sharingOf })).toMatchObject({
    posted: [],
    end: [["pending", expect.any(String)]],
  });
  expect(
    await sent(REVIEWED, { sharingOf, attempts: SLACK_SEND_MAX_ATTEMPTS }),
  ).toMatchObject({ posted: [], end: [["failed", expect.any(String)]] });
});

test("one nobody read first does not go where a guest is by then; one its person approved does", async () => {
  const outsidersIn = async () => "present" as const;
  expect(await sent(UNREAD, { outsidersIn })).toEqual({
    posted: [],
    end: [["failed", "outsiders_present"]],
  });
  expect((await sent(REVIEWED, { outsidersIn })).posted).toHaveLength(1);
});

test("a post Slack would show nothing of does not go, and no other words go for it", async () => {
  expect(await sent({ text: "**@channel**" })).toEqual({
    posted: [],
    end: [["failed", "empty_text"]],
  });
});
