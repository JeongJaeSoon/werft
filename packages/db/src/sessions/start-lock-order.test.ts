import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createSessionUnitOfWorkWithoutSurface } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { slackAcceptanceStage } from "../testing/slack-acceptance.ts";
import {
  plainStart,
  START_ASKERS,
  type StartAsker,
} from "../testing/start-askers.ts";

// Whoever holds both rows takes the workspace's first, the agent's or the
// session's after it. The waits between two connections are in
// ../agents/workspace-emergency-stop.integration.test.ts.

let client: PGlite;
let statements: string[];

beforeEach(async () => {
  client = await migratedPGlite();
  statements = [];
}, 60_000);

afterEach(async () => {
  await client.close();
});

/** The table a statement locks rows of, of those whose order is asked. */
const lockedBy = (statement: string) =>
  /\bfor (?:no key update|update|share)\b/i.test(statement)
    ? statement.match(/\bfrom\s+"?(workspaces|agents|sessions)"?/i)?.[1]
    : undefined;

describe("a session's start", () => {
  test.each(Object.keys(START_ASKERS) as StartAsker[])(
    "by %s takes the workspace's row before the agent's",
    async (asker) => {
      const db = drizzle(client, {
        schema,
        logger: { logQuery: (query) => statements.push(query) },
      }) as unknown as Database;
      const stage = await slackAcceptanceStage(db);
      const caller = await START_ASKERS[asker](db, stage);
      statements.length = 0;
      const made = await createSessionUnitOfWorkWithoutSurface(
        db,
      ).acceptInputAtomic(plainStart(stage, caller));
      expect(made.outcome).toBe("accepted");
      const order = statements.flatMap((one) => lockedBy(one) ?? []);
      expect(order[0]).toBe("workspaces");
      expect(order).toContain("agents");
    },
    30_000,
  );
});

describe("a session's input", () => {
  async function appendLocks(asker: StartAsker) {
    const db = drizzle(client, {
      schema,
      logger: { logQuery: (query) => statements.push(query) },
    }) as unknown as Database;
    const stage = await slackAcceptanceStage(db);
    const uow = createSessionUnitOfWorkWithoutSurface(db);
    const caller = await START_ASKERS[asker](db, stage);
    const made = await uow.acceptInputAtomic(plainStart(stage, caller));
    if (made.outcome !== "accepted") throw new Error(made.outcome);
    statements.length = 0;
    const appended = await uow.appendInputAtomic({
      sessionId: made.response.session_id,
      principal: caller,
      idempotencyKey: randomUUID(),
      payloadHash: "append",
      message: "more",
      limits: { storageLimitBytes: 1e15 },
    });
    expect(appended.outcome).toBe("accepted");
    return statements.flatMap((one) => lockedBy(one) ?? []);
  }

  test("by a person takes the workspace's row before the session's", async () => {
    const order = await appendLocks("a person");
    expect(order[0]).toBe("workspaces");
    expect(order).toContain("sessions");
  }, 30_000);

  test("by a key takes no lock on the workspace's row", async () => {
    const order = await appendLocks("an agent's key");
    expect(order).toContain("sessions");
    expect(order).not.toContain("workspaces");
  }, 30_000);
});
