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
  over: Partial<Pick<Deps, "sharingOf" | "outsidersIn" | "posterInChannel">> & {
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
    posterInChannel: () => Promise.resolve("yes"),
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
/** As an earlier release queued a post nobody read first. */
const UNREAD = { ...REVIEWED, members_only: true as const };

test("one its person approved goes to a channel of the company's, whoever is there", async () => {
  for (const who of ["absent", "present"] as const) {
    expect(await sent(REVIEWED, { outsidersIn: async () => who })).toEqual({
      posted: ["The summary."],
      end: [["sent"]],
    });
  }
});

test("one an earlier release queued with nobody reading it first does not go", async () => {
  expect(await sent(UNREAD)).toEqual({
    posted: [],
    end: [["failed", "post_unreviewed"]],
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

test("one whose person is not in the channel does not go, and waits while Slack does not say", async () => {
  const to = (who: "no" | "unknown", attempts = 1) =>
    sent(REVIEWED, { posterInChannel: () => Promise.resolve(who), attempts });
  const ends = [
    await to("no"),
    await to("unknown"),
    await to("unknown", SLACK_SEND_MAX_ATTEMPTS),
    await sent(REVIEWED, { posterInChannel: undefined }),
  ];
  expect(ends.map(({ posted }) => posted)).toEqual([[], [], [], []]);
  expect(ends.map(({ end }) => end[0])).toEqual([
    ["failed", "not_member"],
    ["pending", "member_unconfirmed"],
    ["failed", "member_unconfirmed"],
    ["pending", "member_unconfirmed"],
  ]);
});

test("a post Slack would show nothing of does not go, and no other words go for it", async () => {
  expect(await sent({ text: "**@channel**" })).toEqual({
    posted: [],
    end: [["failed", "empty_text"]],
  });
});
