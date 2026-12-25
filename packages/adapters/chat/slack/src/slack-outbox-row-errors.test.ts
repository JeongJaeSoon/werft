import { describe, expect, test } from "bun:test";
import type {
  SurfaceOutboxClaim,
  SurfaceOutboxLost,
  SurfaceOutboxSettle,
  SurfaceOutboxStore,
} from "@werft-ai/platform";
import type { RowDelivery } from "./outbox-delivery.ts";
import { slackInboundBackoffMs } from "./slack-inbox.ts";
import { drainSlackOutbox } from "./slack-outbox.ts";
import { SLACK_SEND_MAX_ATTEMPTS } from "./slack-send-result.ts";

// A row working on which throws is ended on its own: what a pass does with it
// and with the rows claimed beside it.

const WORDS = "What only the thread may read.";

const row = (
  id: string,
  over: Partial<SurfaceOutboxClaim> = {},
): SurfaceOutboxClaim => ({
  id,
  claimToken: crypto.randomUUID(),
  attempts: 1,
  workspaceId: "ws-1",
  agentId: "agent-1",
  appId: "app-1",
  installationId: "install-1",
  kind: "failure_notice",
  channelId: "C0ROOM",
  threadTs: `1700000000.${id}`,
  surfaceUserId: null,
  sessionId: null,
  sessionLinkId: null,
  body: { text: WORDS },
  dedupeKey: id,
  ...over,
});

type Throws = "before" | "after";

/** One pass over `rows`; `throws` names those whose send throws, and when. */
async function drain(
  rows: SurfaceOutboxClaim[],
  {
    throws = {},
    error = new Error(`could not send ${WORDS}`),
    settle = () => {},
    storeDown,
    untold = [],
    enqueue = () => {},
  }: {
    throws?: Record<string, Throws>;
    error?: Error;
    settle?: (id: string) => void;
    storeDown?: (error: unknown) => boolean;
    untold?: SurfaceOutboxLost[];
    enqueue?: () => void;
  } = {},
) {
  const settled: Record<string, SurfaceOutboxSettle> = {};
  const posted: string[] = [];
  const enqueued: string[] = [];
  const logged: string[] = [];
  const batches = [rows, []];
  const send = async ({
    row: { id },
    begin,
  }: Parameters<RowDelivery["direct"]>[0]) => {
    if (throws[id] === "before") throw error;
    if ((await begin()) === false) return { kind: "lease_lost" as const };
    if (throws[id] === "after") throw error;
    posted.push(id);
    return { kind: "sent" as const, ref: "1700000000.000200" };
  };
  const log = (message: string, fields?: Record<string, unknown>) =>
    void logged.push(`${message} ${JSON.stringify(fields)}`);
  const outbox: SurfaceOutboxStore = {
    enqueue: async (entry) => {
      enqueue();
      enqueued.push(entry.dedupeKey);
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
    expireSending: async () => [],
    closeUnaddressed: async () => [],
    closeOverdueHeld: async () => 0,
    matchMirrorEcho: async () => "no_candidate",
    untoldUncertain: async () => untold,
    claim: async () => batches.shift() ?? [],
    beginSend: async () => true,
    settle: async (fence, outcome) => {
      settle(fence.id);
      settled[fence.id] = outcome;
      return true;
    },
  };
  const pass = await drainSlackOutbox({
    outbox,
    slack: {} as Parameters<typeof drainSlackOutbox>[0]["slack"],
    botToken: async () => crypto.randomUUID(),
    delivery: {
      direct: send,
      notifiable: { notify: send },
      approvable: { requestDecision: send },
    } as unknown as RowDelivery,
    sharingOf: async () => "internal",
    ...(storeDown && { storeDown }),
    logger: { info: log, warn: log },
    consoleOrigin: null,
    batchSize: 10,
    leaseMs: 30_000,
    deadline: 1_000,
    now: () => 0,
  }).then(
    (value) => ({ drain: value, failed: null }),
    (failed: unknown) => ({ drain: null, failed }),
  );
  return { ...pass, settled, posted, enqueued, logged };
}

const SENT = { status: "sent", slackTs: "1700000000.000200" } as const;

describe("a row working on which throws", () => {
  test("is tried again later, and the rows claimed beside it go in that pass", async () => {
    const pass = await drain([row("a"), row("b"), row("c")], {
      throws: { b: "before" },
    });
    expect(pass.posted).toEqual(["a", "c"]);
    expect(pass.settled).toEqual({
      a: SENT,
      b: {
        status: "pending",
        errorCode: "row_error",
        retryInMs: slackInboundBackoffMs(1),
      },
      c: SENT,
    });
    expect(pass.drain).toMatchObject({ claimed: 3, sent: 2, retried: 1 });
  });

  test("is given up at the last try a send has", async () => {
    const pass = await drain(
      [row("a", { attempts: SLACK_SEND_MAX_ATTEMPTS })],
      {
        throws: { a: "before" },
      },
    );
    expect(pass.settled).toEqual({
      a: { status: "failed", errorCode: "row_error" },
    });
  });

  test("is never sent again once its send began, and a reply's thread is told so", async () => {
    const reply = row("a", { kind: "reply", sessionId: crypto.randomUUID() });
    const pass = await drain([reply, row("b")], { throws: { a: "after" } });
    expect(pass.settled).toEqual({
      a: { status: "uncertain", errorCode: "send_threw" },
      b: SENT,
    });
    expect(pass.enqueued).toEqual(["uncertain:a"]);
  });

  test("keeps the later rows of its thread waiting, unsettled, but no reaction", async () => {
    const threadTs = "1700000000.000100";
    const pass = await drain(
      [
        row("a", { threadTs }),
        row("b", { threadTs }),
        row("c", { threadTs, kind: "reaction" }),
        row("d", { threadTs, channelId: "C0ELSE" }),
      ],
      { throws: { a: "before" } },
    );
    expect(pass.posted).toEqual(["c", "d"]);
    expect(Object.keys(pass.settled)).toEqual(["a", "c", "d"]);
  });

  test("a progress update that throws keeps nothing waiting", async () => {
    const threadTs = "1700000000.000100";
    const pass = await drain(
      [row("a", { threadTs, kind: "progress" }), row("b", { threadTs })],
      { throws: { a: "before" } },
    );
    expect(pass.posted).toEqual(["b"]);
  });

  test("leaves a row whose settle throws to its lease, and goes on", async () => {
    const pass = await drain([row("a"), row("b")], {
      settle: (id) => {
        if (id === "a") throw new Error("not stored");
      },
    });
    expect(pass.posted).toEqual(["a", "b"]);
    expect(pass.settled).toEqual({ b: SENT });
    expect(pass.failed).toBeNull();
  });

  test("is logged by its kind of error, never by its words", async () => {
    const error = Object.assign(new Error(`params: ${WORDS}`), {
      cause: Object.assign(new Error(`Key (body)=(${WORDS})`), {
        code: "23514",
        constraint: "slack_outbox_user_check",
      }),
    });
    const pass = await drain([row("a")], { throws: { a: "before" }, error });
    const log = pass.logged.join("\n");
    expect(log).toContain('"error":"23514"');
    expect(log).toContain('"constraint":"slack_outbox_user_check"');
    expect(log).not.toContain(WORDS);
  });
});

test("an error that is every row's ends the pass and counts against none", async () => {
  const error = new Error("Connection terminated");
  for (const when of ["before", "after"] as const) {
    const pass = await drain([row("a"), row("b")], {
      throws: { a: when },
      error,
      storeDown: (thrown) => thrown === error,
    });
    expect(pass.failed).toBe(error);
    expect(pass.settled).toEqual({});
    expect(pass.posted).toEqual([]);
  }
});

test("a thread that cannot be told of an uncertain send holds up no row", async () => {
  const lost: SurfaceOutboxLost = row("lost", {
    kind: "reply",
    sessionId: crypto.randomUUID(),
  });
  const pass = await drain([row("a")], {
    untold: [lost],
    enqueue: () => {
      throw new Error("not stored");
    },
  });
  expect(pass.failed).toBeNull();
  expect(pass.posted).toEqual(["a"]);
});
