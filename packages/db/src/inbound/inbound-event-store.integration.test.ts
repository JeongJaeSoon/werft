import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { AgentId, WaitId, WorkspaceId } from "@werft-ai/contracts";
import type { InboundEventInput } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../schema.ts";
import { createPostgresInboundEventStore } from "./inbound-event-store.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("the inbound event store on concurrent connections", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "inbound_it" });
    pool = new Pool({ connectionString: database.url, max: 4 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  const input = (): InboundEventInput => ({
    id: randomUUID(),
    workspaceId: randomUUID() as WorkspaceId,
    agentId: randomUUID() as AgentId,
    source: "github_read",
    kind: "pr_checks",
    dedupeKey: randomUUID(),
    target: { kind: "wait", id: randomUUID() as WaitId },
    originRef: null,
    facts: {},
    now: new Date(),
  });

  test("a call that waits on another's uncommitted row answers with that row", async () => {
    const first = input();
    let second: Promise<{ id: string } | null> = Promise.resolve(null);
    await db.transaction(async (tx) => {
      await createPostgresInboundEventStore(tx).record(first);
      second = createPostgresInboundEventStore(db).record({
        ...first,
        id: randomUUID(),
      });
      // Long enough for the second insert to reach the unique index.
      await Bun.sleep(200);
    });
    expect((await second)?.id).toBe(first.id);
  });
});
