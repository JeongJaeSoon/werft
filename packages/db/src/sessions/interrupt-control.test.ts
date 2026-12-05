import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionCatalog } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createPostgresTurnInterrupts } from "../index.ts";
import * as schema from "../schema.ts";
import { controlIntents, receipts } from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";

const OWNER = testCaller("00000000-0000-4000-8000-0000000000a1");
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

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
});

afterEach(async () => {
  await client.close();
});

/** A claimed session whose first turn is running, and its interrupt request. */
async function runningTurn() {
  const gateway = testWorkerGateway(db, CATALOG, {
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 60_000,
    },
  });
  const worker = await claimedSession(db, gateway, OWNER);
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  return {
    principal: OWNER,
    sessionId: worker.sessionId,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    targetTurnId: next.input.turn_id,
  };
}

/**
 * PGlite has one connection, so a write beside the transaction would wait
 * on it instead of committing apart; here it throws instead.
 */
function writesOnlyInTransactions(database: typeof db): typeof db {
  const writes = new Set<PropertyKey>([
    "insert",
    "update",
    "delete",
    "execute",
  ]);
  return new Proxy(database, {
    get(target, key, receiver) {
      if (writes.has(key)) {
        return () => {
          throw new Error(`${String(key)} outside the transaction`);
        };
      }
      return Reflect.get(target, key, receiver);
    },
  });
}

test("an interrupt writes its receipt in its own transaction", async () => {
  const input = await runningTurn();
  const accepted = await createPostgresTurnInterrupts(
    writesOnlyInTransactions(db),
  ).interruptAtomic(input);
  expect(accepted.outcome).toBe("accepted");
});

test("the interrupt receipt and its intent carry the same database time", async () => {
  const input = await runningTurn();
  const accepted =
    await createPostgresTurnInterrupts(db).interruptAtomic(input);
  if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
  const receiptId = accepted.response.receipt_id;
  const [receipt] = await db
    .select({ createdAt: receipts.createdAt, updatedAt: receipts.updatedAt })
    .from(receipts)
    .where(eq(receipts.id, receiptId));
  const [intent] = await db
    .select({ issuedAt: controlIntents.issuedAt })
    .from(controlIntents)
    .where(eq(controlIntents.receiptId, receiptId));
  if (!intent) throw new Error("no control intent");
  expect(receipt).toEqual({
    createdAt: intent.issuedAt,
    updatedAt: intent.issuedAt,
  });
});
