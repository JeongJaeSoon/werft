import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type PendingSettlement,
  TURN_INPUT_WAIT_EXPIRED_REASON,
} from "@werft-ai/contracts";
import { createPendingRequestService } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresPendingRequests,
  createPostgresWorkerPendingStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { events, pendingRequests } from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { newWorkspaceAdmin } from "../testing/people.ts";
import { databasePolicy } from "../testing/policy.ts";
import { claimedSession } from "../testing/sessions.ts";
import { sampleAppSessionCatalog } from "../testing/spec-pins.ts";

// Requests whose worker is alive as they run out of time.

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);
afterAll(() => client.close());

const digest = () => createHash("sha256").update(randomUUID()).digest("hex");

/** What an MCP server asks of a call already let out to it, as it is stored. */
const confirm = () => ({
  server: "calendar",
  message: "회의를 추가할까요?",
  options: [{ value: "yes", label: "추가" }],
  key: "confirm",
  field: "choice",
  state_sha256: null,
  contents: [],
  account: { owner: "workspace" },
  mark: "1",
  google: false,
  call_sha256: digest(),
});

const REQUESTS = {
  asked_by_server: {
    kind: "permission" as const,
    tool: "mcp__calendar__add_event",
    input: { title: "회의" },
  },
  permission: {
    kind: "permission" as const,
    tool: "Bash",
    input: { command: "ls" },
  },
  question: {
    kind: "question" as const,
    questions: [
      {
        question_id: "side",
        prompt: "어느 쪽?",
        options: [{ option_id: "left", label: "왼쪽" }],
        multi_select: false,
        allow_free_text: false,
      },
    ],
  },
};

async function asked(request: keyof typeof REQUESTS) {
  const owner = await newWorkspaceAdmin(db);
  const gateway = testWorkerGateway(db, sampleAppSessionCatalog(), {
    pending: createPostgresWorkerPendingStore(db),
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 60_000,
      sleep: async () => {},
    },
  });
  const worker = await claimedSession(db, gateway, owner);
  const { sessionId } = worker;
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  const turnId = next.input.turn_id;
  const requestId = `req_${randomUUID()}`;
  await gateway.registerPending(worker.principal, {
    ...worker.scope,
    turn_id: turnId,
    request_id: requestId,
    input_hash: digest(),
    request: REQUESTS[request],
  });
  if (request === "asked_by_server") {
    await db
      .update(pendingRequests)
      .set({
        payload: sql`${pendingRequests.payload} || ${JSON.stringify({ confirm: confirm() })}::jsonb`,
      })
      .where(eq(pendingRequests.requestId, requestId));
  }
  return {
    requestId,
    answer: () =>
      createPendingRequestService({
        authorization: databasePolicy(db),
        store: createPostgresPendingRequests(db),
      }).answer(owner, sessionId, {
        idempotencyKey: randomUUID(),
        body: {
          request_id: requestId,
          kind: "permission",
          decision: "allow",
          choice: "yes",
        },
      }),
    settle: (settled: Omit<PendingSettlement, "request_id">) =>
      gateway.pendingControl(worker.principal, {
        ...worker.scope,
        answers_after: 0,
        settled: [{ request_id: requestId, ...settled }],
      }),
    /** The turn its worker ends on the expiry. */
    endTurn: async () => {
      await db
        .update(pendingRequests)
        .set({ expiresAt: new Date(Date.now() - 1_000) })
        .where(eq(pendingRequests.requestId, requestId));
      await gateway.finalize(worker.principal, {
        ...worker.scope,
        turn_id: turnId,
        finalize_key: `${worker.scope.attempt_id}:${turnId}`,
        final_source_sequence: 0,
        terminal: {
          status: "failed",
          reason: TURN_INPUT_WAIT_EXPIRED_REASON,
          result: null,
          usage: null,
        },
        checkpoint: null,
      });
    },
    said: () =>
      db
        .select({
          stage: sql<string>`${events.payload} ->> 'stage'`,
          requestIds: sql<string[]>`${events.payload} -> 'request_ids'`,
        })
        .from(events)
        .where(
          and(
            eq(events.sessionId, sessionId),
            sql`${events.payload} ->> 'subtype' = 'input_wait'`,
          ),
        )
        .orderBy(asc(events.id)),
  };
}

describe("a request that runs out of time with its worker alive", () => {
  test("asked by an MCP server, it is said once to have been declined, however often the worker reports it", async () => {
    const { requestId, settle, said } = await asked("asked_by_server");
    await settle({ outcome: "expired" });
    await settle({ outcome: "expired" });
    expect(await said()).toEqual([
      { stage: "expired", requestIds: [requestId] },
    ]);
  });

  test.each(["permission", "question"] as const)(
    "a %s ends its turn, and that alone is said",
    async (request) => {
      const { requestId, settle, endTurn, said } = await asked(request);
      await settle({ outcome: "expired" });
      await endTurn();
      expect(await said()).toEqual([
        { stage: "ended", requestIds: [requestId] },
      ]);
    },
  );

  test("says nothing of one cancelled, or answered as its time ran out", async () => {
    const cancelled = await asked("asked_by_server");
    await cancelled.settle({ outcome: "cancelled", reason: "interrupt" });
    expect(await cancelled.said()).toEqual([]);

    const answered = await asked("asked_by_server");
    expect((await answered.answer()).receipt_status).toBe("accepted");
    await answered.settle({ outcome: "expired" });
    expect(await answered.said()).toEqual([]);
  });
});
