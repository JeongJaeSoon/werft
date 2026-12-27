import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { ProviderUsage } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createProviderExchangeLedger } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  attempts,
  providerExchanges,
  sessions,
  turns,
  workspaces,
} from "../schema.ts";

const WORKSPACE = crypto.randomUUID();
const RESERVE: ProviderUsage = {
  model: "gpt-5.5",
  inputTokens: 1_200,
  outputTokens: 32_768,
  cacheCreationInputTokens: 0,
  cacheCreation1hInputTokens: 0,
  cacheReadInputTokens: 0,
  speed: "standard",
  inferenceGeo: "unknown",
  webSearchRequests: 0,
  webFetchRequests: 0,
  codeExecutionRequests: 0,
  estimated: true,
};

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  // Only the rows the check reads; their foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  await db
    .insert(workspaces)
    .values({ id: WORKSPACE, slug: "may-call", name: "may-call" });
});

afterEach(async () => {
  await client.close();
});

async function running(turnStatus: string | null) {
  const sessionId = crypto.randomUUID();
  const attemptId = `att-${crypto.randomUUID()}`;
  await db.insert(sessions).values({
    id: sessionId,
    ownerId: "owner-may-call",
    repoUrl: "https://github.com/acme/app.git",
    branch: "main",
    repositoryId: "app",
    checkpointRevision: 1,
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 1,
    workspaceId: WORKSPACE,
  });
  await db.insert(attempts).values({
    id: attemptId,
    sessionId,
    executionId: `exec-${attemptId}`,
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 1,
    state: "running",
    leaseExpiresAt: new Date("2030-01-01T00:00:00Z"),
  });
  if (turnStatus !== null) {
    await db.insert(turns).values({
      sessionId,
      sequence: 1,
      message: "m",
      status: turnStatus,
      attemptId,
    });
  }
  return { sessionId, attemptId };
}

type Who = Awaited<ReturnType<typeof running>>;

const open = (who: Who, exchangeId: string = crypto.randomUUID()) =>
  createProviderExchangeLedger(db, { admits: async () => () => true }).open({
    exchangeId,
    ...who,
    reserve: RESERVE,
  });

describe("an exchange opens only for an attempt the egress check would grant now", () => {
  test.each([
    ["a turn running", "running"],
    ["a turn waiting for an answer", "needs_input"],
    ["a turn completed, as its background work calls", "completed"],
    ["no turn yet, as a title call", null],
  ])("granted: %s", async (_, status) => {
    expect(await open(await running(status))).toEqual({ outcome: "created" });
  });

  const changes: [string, (who: Who) => Promise<unknown>][] = [
    [
      "the turn",
      (who) =>
        db
          .update(turns)
          .set({ status: "interrupted" })
          .where(eq(turns.sessionId, who.sessionId)),
    ],
    [
      "the workspace",
      () => db.update(workspaces).set({ settings: { kill_switch: true } }),
    ],
    [
      "the lease",
      (who) =>
        db
          .update(attempts)
          .set({ leaseExpiresAt: new Date("2020-01-01T00:00:00Z") })
          .where(eq(attempts.id, who.attemptId)),
    ],
    [
      "the epoch",
      (who) =>
        db
          .update(sessions)
          .set({ leaseEpoch: 2 })
          .where(eq(sessions.id, who.sessionId)),
    ],
    [
      "the source",
      (who) =>
        db
          .update(sessions)
          .set({ sourceDeletedAt: new Date() })
          .where(eq(sessions.id, who.sessionId)),
    ],
  ];
  test.each(changes)(
    "not granted, by %s: nothing is held",
    async (_, change) => {
      const who = await running("running");
      await change(who);
      expect(await open(who)).toEqual({ outcome: "unknown_attempt" });
      expect(await db.select().from(providerExchanges)).toEqual([]);
    },
  );

  test("an exchange already open answers the same open again as before", async () => {
    const who = await running("running");
    const exchangeId = crypto.randomUUID();
    expect(await open(who, exchangeId)).toEqual({ outcome: "created" });
    await db.update(turns).set({ status: "interrupted" });
    expect(await open(who, exchangeId)).toEqual({ outcome: "open" });
  });
});
