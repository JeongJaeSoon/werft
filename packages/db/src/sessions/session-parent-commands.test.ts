import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  parseSessionId,
  type SessionId,
  TASK_CLOSING_DEFAULT,
} from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessions } from "../schema.ts";
import { makeFixtureRelease, sessionPinColumns } from "../testing/spec-pins.ts";
import {
  lockSessionWhere,
  sessionMatches,
  syncTaskClosing,
} from "./session-parent-commands.ts";

describe("session parent commands", () => {
  let client: PGlite;
  let db: Database;
  const ws = randomUUID();
  let release: string;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    release = await makeFixtureRelease(db, { workspaceId: ws });
  });

  afterAll(async () => {
    await client.close();
  });

  async function session(): Promise<SessionId> {
    const id = parseSessionId(randomUUID());
    await db.insert(sessions).values({
      id,
      ownerId: ws,
      workspaceId: ws,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      agentReleaseId: release,
      ...sessionPinColumns(),
    });
    return id;
  }

  test("a session id is a UUID", () => {
    expect(() => parseSessionId("not-a-session")).toThrow();
    const id = randomUUID();
    expect(parseSessionId(id)).toBe(id as SessionId);
  });

  test("a read or a lock without the caller's condition finds no session", async () => {
    const id = await session();
    const missing = undefined as never;
    expect(await sessionMatches(db, id, missing)).toBe(false);
    expect(await sessionMatches(db, id, sql`true`)).toBe(true);
    expect(await lockSessionWhere(db, id, missing)).toBeUndefined();
    expect(await lockSessionWhere(db, id, sql`true`)).toEqual({
      agentReleaseId: release,
    });
  });

  test("a closing sync without the caller's conditions changes no session", async () => {
    const id = await session();
    await db
      .update(sessions)
      .set({ taskClosing: TASK_CLOSING_DEFAULT })
      .where(eq(sessions.id, id));
    const closing = sql`${JSON.stringify(TASK_CLOSING_DEFAULT)}::jsonb`;
    const missing = undefined as never;
    const options = { dryRun: false, limit: 10 };
    expect(
      await syncTaskClosing(db, options, {
        handed: missing,
        unlinked: missing,
        closing,
      }),
    ).toEqual({ filled: 0, cleared: 0 });
    expect(
      await syncTaskClosing(db, options, {
        handed: missing,
        unlinked: sql`true`,
        closing,
      }),
    ).toEqual({ filled: 0, cleared: 1 });
  });
});
