import { afterEach, beforeEach, describe, expect, test } from "bun:test";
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

// Whoever holds both rows takes the workspace's first, the agent's after it.
// The waits between two connections are in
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

/** The table a statement locks rows of, of the two whose order is asked. */
const lockedBy = (statement: string) =>
  /\bfor (?:no key update|update|share)\b/i.test(statement)
    ? statement.match(/\bfrom\s+"?(workspaces|agents)"?/i)?.[1]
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
