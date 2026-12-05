import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { WorkerEvent } from "@werft-ai/contracts";
import type { SessionCatalog, WorkerGateway } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import { turns } from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";

/**
 * A turn's first answer is stamped once, on the control plane's clock, when
 * the first event a person reads as its answer is stored.
 */

const OWNER = testCaller("00000000-0000-4000-8000-00000000000e");
const CATALOG: SessionCatalog = testSessionCatalog({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: "provider-key",
      ref: { stored: "connection:test-connection" },
    },
  },
  models: ["claude-sonnet-5"],
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
// Fixed only around the appends a test reads the stamp of; claims and
// hand-outs run on the real clock their leases are judged on.
let clock: Date | undefined;
let firstReplyWrites: number;

function gatewayWith(
  deps: Parameters<typeof testWorkerGateway>[2] = {},
): WorkerGateway {
  return testWorkerGateway(db, CATALOG, {
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 60_000,
      sleep: async () => {},
      now: () => clock ?? new Date(),
    },
    ...deps,
  });
}

beforeEach(async () => {
  client = await migratedPGlite();
  firstReplyWrites = 0;
  db = drizzle(client, {
    schema,
    logger: {
      logQuery(query) {
        if (/^update "turns" set "first_reply_at"/i.test(query)) {
          firstReplyWrites += 1;
        }
      },
    },
  });
  clock = undefined;
});

afterEach(async () => {
  await client.close();
});

type Data = Record<string, unknown>;
type Worker = Awaited<ReturnType<typeof claimedSession>>;

const assistant = (data: Data) => ({
  event: "assistant" as const,
  data: { type: "assistant" as const, ...data },
});
const toolUse = (data: Data) => ({
  event: "tool_use" as const,
  data: { type: "assistant" as const, ...data },
});
const said = (text: string) => assistant({ text });

/** A worker holding the session's first turn. */
async function firstTurnHeld(gateway: WorkerGateway) {
  const worker = await claimedSession(db, gateway, OWNER);
  const next = await gateway.nextInput(worker.principal, worker.scope);
  expect(next.input?.turn_id).toBe("1");
  clock = new Date("2026-12-05T03:00:00.000Z");
  return worker;
}

function append(
  gateway: WorkerGateway,
  worker: Worker,
  turnId: string | null,
  from: number,
  events: { event: string; data: Data }[],
) {
  return gateway.appendEvents(worker.principal, {
    ...worker.scope,
    turn_id: turnId,
    events: events.map(
      (event, index) =>
        ({
          ...event,
          source_sequence: from + index,
          occurred_at: "2026-12-05T02:00:00.000Z",
        }) as WorkerEvent,
    ),
  });
}

async function firstReplyAt(sessionId: string) {
  const [row] = await db
    .select({ at: turns.firstReplyAt })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1)));
  return row?.at?.toISOString() ?? null;
}

describe("a turn's first answer", () => {
  test("is stamped when the first answer text is stored, and a later answer leaves it", async () => {
    const gateway = gatewayWith();
    const worker = await firstTurnHeld(gateway);

    clock = new Date("2026-12-05T03:00:07.000Z");
    await append(gateway, worker, "1", 1, [
      assistant({ thinking: "Reading the issue." }),
      said("Looking at it now."),
    ]);
    expect(await firstReplyAt(worker.sessionId)).toBe(
      "2026-12-05T03:00:07.000Z",
    );

    clock = new Date("2026-12-05T03:01:00.000Z");
    await append(gateway, worker, "1", 3, [said("Done.")]);
    expect(await firstReplyAt(worker.sessionId)).toBe(
      "2026-12-05T03:00:07.000Z",
    );
  });

  test("is not written by a batch with no answer text: thinking, a tool call, blank text, a subagent's text", async () => {
    const gateway = gatewayWith();
    const worker = await firstTurnHeld(gateway);

    await append(gateway, worker, "1", 1, [
      assistant({ thinking: "Reading the issue." }),
      toolUse({
        text: "Running the tests.",
        tool_call: { id: "toolu_1", name: "Bash", input: { command: "ls" } },
      }),
      said(" \n "),
      assistant({ text: "Subagent here.", parent_tool_use_id: "toolu_1" }),
    ]);

    expect(firstReplyWrites).toBe(0);
    expect(await firstReplyAt(worker.sessionId)).toBe(null);

    // The query check sees the write once there is something to stamp.
    await append(gateway, worker, "1", 5, [said("Here it is.")]);
    expect(firstReplyWrites).toBe(1);
    expect(await firstReplyAt(worker.sessionId)).toBe(
      "2026-12-05T03:00:00.000Z",
    );
  });

  test("stays null on a turn that ended with no answer", async () => {
    const gateway = gatewayWith();
    const worker = await firstTurnHeld(gateway);
    await append(gateway, worker, "1", 1, [
      assistant({ thinking: "Reading the issue." }),
    ]);

    await gateway.finalize(worker.principal, {
      ...worker.scope,
      turn_id: "1",
      finalize_key: `${worker.scope.attempt_id}:1`,
      final_source_sequence: 1,
      terminal: { status: "failed", reason: null, result: null, usage: null },
      checkpoint: null,
    });

    expect(await firstReplyAt(worker.sessionId)).toBe(null);
  });

  test("keeps its stamp when the turn is handed to the same attempt again", async () => {
    const gateway = gatewayWith();
    const worker = await firstTurnHeld(gateway);
    clock = new Date("2026-12-05T03:00:07.000Z");
    await append(gateway, worker, "1", 1, [said("Looking at it now.")]);

    clock = undefined;
    const again = await gateway.nextInput(worker.principal, worker.scope);
    expect(again.input?.turn_id).toBe("1");
    clock = new Date("2026-12-05T03:05:00.000Z");
    await append(gateway, worker, "1", 2, [said("Starting over.")]);

    expect(await firstReplyAt(worker.sessionId)).toBe(
      "2026-12-05T03:00:07.000Z",
    );
  });

  test("keeps its stamp when the same batch is sent again", async () => {
    const gateway = gatewayWith();
    const worker = await firstTurnHeld(gateway);
    clock = new Date("2026-12-05T03:00:07.000Z");
    await append(gateway, worker, "1", 1, [said("Looking at it now.")]);

    clock = new Date("2026-12-05T03:00:09.000Z");
    await append(gateway, worker, "1", 1, [said("Looking at it now.")]);

    expect(await firstReplyAt(worker.sessionId)).toBe(
      "2026-12-05T03:00:07.000Z",
    );
  });
});

describe("a turn's first answer from an engine's own message shape", () => {
  const native = assistant({
    message: { content: [{ type: "text", text: "Looking at it now." }] },
  });

  test("stays null when no codec reads text out of it", async () => {
    const gateway = gatewayWith();
    const worker = await firstTurnHeld(gateway);

    await append(gateway, worker, "1", 1, [native]);

    expect(firstReplyWrites).toBe(0);
    expect(await firstReplyAt(worker.sessionId)).toBe(null);
  });

  test("is stamped from the text the server's codec stores beside it", async () => {
    const gateway = gatewayWith({
      neutralize: (_kind, event) =>
        ({
          ...event,
          data: { ...(event.data as Data), text: "Looking at it now." },
        }) as typeof event,
    });
    const worker = await firstTurnHeld(gateway);

    await append(gateway, worker, "1", 1, [native]);

    expect(await firstReplyAt(worker.sessionId)).toBe(
      "2026-12-05T03:00:00.000Z",
    );
  });
});

test("an answer the engine gives after its turn ended is not the turn's first answer", async () => {
  const gateway = gatewayWith();
  const worker = await firstTurnHeld(gateway);
  await append(gateway, worker, "1", 1, [
    assistant({ thinking: "Starting a background task." }),
  ]);
  await gateway.finalize(worker.principal, {
    ...worker.scope,
    turn_id: "1",
    finalize_key: `${worker.scope.attempt_id}:1`,
    final_source_sequence: 1,
    terminal: { status: "failed", reason: null, result: null, usage: null },
    checkpoint: null,
  });

  await append(gateway, worker, null, 2, [said("The background task ended.")]);

  expect(firstReplyWrites).toBe(0);
  expect(await firstReplyAt(worker.sessionId)).toBe(null);
});
