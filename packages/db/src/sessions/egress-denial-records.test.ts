import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { InvalidCursorError } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { egressDenials, sessions, turns, workspaces } from "../schema.ts";
import { sessionPinColumns } from "../testing/spec-pins.ts";
import { createPostgresEgressDenialRead } from "./egress-denials.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  // Only the rows the reads touch; their foreign keys are
  // not under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

async function sessionIn(settings: Record<string, unknown> | null) {
  let workspaceId: string | null = null;
  if (settings !== null) {
    workspaceId = randomUUID();
    await db.insert(workspaces).values({
      id: workspaceId,
      slug: `ws-${workspaceId}`,
      name: "Workspace",
      settings,
    });
  }
  const sessionId = randomUUID();
  await db.insert(sessions).values({
    id: sessionId,
    ownerId: workspaceId ?? "owner-without-workspace",
    workspaceId,
    repoUrl: "https://github.com/acme/app.git",
    branch: "main",
    repositoryId: "app",
    checkpointRevision: 1,
    ...sessionPinColumns(),
  });
  return sessionId;
}

describe("a session's refused destinations, page by page", () => {
  async function turnOf(sessionId: string, sequence: number) {
    const [row] = await db
      .insert(turns)
      .values({ sessionId, sequence, message: "m", status: "completed" })
      .returning({ id: turns.id });
    if (!row) throw new Error("no turn");
    return row.id;
  }

  async function refusal(
    sessionId: string,
    host: string,
    at: string,
    turnId: number | null = null,
  ) {
    await db.insert(egressDenials).values({
      id: randomUUID(),
      sessionId,
      attemptId: `att-${sessionId}`,
      turnId,
      host,
      port: 443,
      createdAt: new Date(at),
    });
  }

  test("oldest first, with the public turn id, and every page meets the next with nothing twice or missing", async () => {
    const sessionId = await sessionIn({});
    const other = await sessionIn({});
    const first = await turnOf(sessionId, 1);
    const second = await turnOf(sessionId, 2);
    await refusal(sessionId, "c.example", "2026-12-08T00:00:02Z", second);
    await refusal(sessionId, "a.example", "2026-12-08T00:00:00Z", first);
    // Three refused in the same instant: the id orders them.
    await refusal(sessionId, "b1.example", "2026-12-08T00:00:01Z", first);
    await refusal(sessionId, "b2.example", "2026-12-08T00:00:01Z", first);
    await refusal(sessionId, "b3.example", "2026-12-08T00:00:01Z", null);
    await refusal(other, "elsewhere.example", "2026-12-08T00:00:00Z");
    const store = createPostgresEgressDenialRead(db);

    const whole = await store.listOfSession({ sessionId, limit: 100 });
    expect(whole.nextCursor).toBeNull();
    expect(whole.items.map((item) => item.host)).toEqual([
      "a.example",
      expect.stringMatching(/^b[123]\.example$/),
      expect.stringMatching(/^b[123]\.example$/),
      expect.stringMatching(/^b[123]\.example$/),
      "c.example",
    ]);
    expect(whole.items[0]).toEqual({
      turn_id: "1",
      host: "a.example",
      port: 443,
      created_at: "2026-12-08T00:00:00.000Z",
      // A row from before the reason: off the lists.
      reason: "not_listed",
    });
    expect(whole.items[4]?.turn_id).toBe("2");
    expect(
      whole.items.find((item) => item.host === "b3.example")?.turn_id,
    ).toBeNull();

    const paged: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const read = await store.listOfSession({
        sessionId,
        limit: 2,
        ...(cursor === undefined ? {} : { cursor }),
      });
      paged.push(...read.items.map((item) => item.host));
      if (read.nextCursor === null) break;
      cursor = read.nextCursor;
    }
    expect(paged).toEqual(whole.items.map((item) => item.host));
  });

  test("a cursor that does not decode is refused", async () => {
    const sessionId = await sessionIn({});
    await expect(
      createPostgresEgressDenialRead(db).listOfSession({
        sessionId,
        cursor: "not-a-cursor",
        limit: 50,
      }),
    ).rejects.toThrow(InvalidCursorError);
  });
});
