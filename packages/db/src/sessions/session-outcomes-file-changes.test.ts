import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresSessionOutcomes } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessionOutcomes, sessions } from "../schema.ts";

describe("a session's pull request outcomes carry their merge's file changes", () => {
  let client: PGlite;
  let db: Database;
  const owner = randomUUID();
  const sessionId = randomUUID();

  async function outcome(
    type: "github_pull_request" | "github_review",
    number: number,
    state: "open" | "merged" | "submitted",
    files: readonly [number, number, number] | null,
  ) {
    await db.insert(sessionOutcomes).values({
      id: randomUUID(),
      ownerId: owner,
      sessionId,
      type,
      url: `https://github.com/acme/app/pull/${number}`,
      state,
      stateChangedAt: new Date(`2026-10-20T10:0${number}:00Z`),
      createdAt: new Date(`2026-10-20T10:0${number}:00Z`),
      metadata:
        type === "github_review"
          ? { number, event: "APPROVE", commit_id: "c" }
          : { head: "feature", base: "main" },
      filesAdded: files?.[0] ?? null,
      filesModified: files?.[1] ?? null,
      filesRemoved: files?.[2] ?? null,
    });
  }

  beforeAll(async () => {
    client = await migratedPGlite();
    // The session's release and its people stand apart here: no foreign keys.
    await client.exec("SET session_replication_role = replica");
    db = drizzle(client, { schema }) as unknown as Database;
    await db.insert(sessions).values({
      id: sessionId,
      ownerId: owner,
      workspaceId: null,
      createdByUserId: randomUUID(),
      title: "a session",
      repoUrl: "https://github.com/acme/app.git",
      branch: "main",
      repositoryId: "app",
      checkpointRevision: 1,
      agentReleaseId: `rel-${randomUUID()}`,
    });
    await outcome("github_pull_request", 1, "merged", [4, 2, 1]);
    await outcome("github_pull_request", 2, "merged", [0, 0, 0]);
    // Merged before the files were recorded, or not listed whole.
    await outcome("github_pull_request", 3, "merged", null);
    await outcome("github_pull_request", 4, "open", null);
    await outcome("github_review", 5, "submitted", null);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  test("a merge's counts, three zeros for a merge of no files, null when not recorded", async () => {
    const listed = await createPostgresSessionOutcomes(db).list(
      owner,
      sessionId,
      { limit: 50 },
    );
    const pulls = (listed?.items ?? []).flatMap((entry) =>
      entry.type === "github_pull_request"
        ? [[entry.state, entry.metadata.file_changes]]
        : [],
    );
    expect(pulls).toEqual([
      ["merged", { added: 4, modified: 2, removed: 1 }],
      ["merged", { added: 0, modified: 0, removed: 0 }],
      ["merged", null],
      ["open", null],
    ]);
  });

  test("a review outcome has no file changes", async () => {
    const listed = await createPostgresSessionOutcomes(db).list(
      owner,
      sessionId,
      { limit: 50 },
    );
    const review = listed?.items.find(
      (entry) => entry.type === "github_review",
    );
    expect(
      review === undefined ? [] : Object.keys(review.metadata),
    ).not.toContain("file_changes");
    expect(review).toBeDefined();
  });

  test("a page holds `limit`, and its cursor reads the rest, each once", async () => {
    const store = createPostgresSessionOutcomes(db);
    const first = await store.list(owner, sessionId, { limit: 4 });
    expect(first?.items).toHaveLength(4);
    const cursor = first?.next_cursor ?? undefined;
    expect(cursor).toBeDefined();
    const second = await store.list(owner, sessionId, { limit: 4, cursor });
    expect(second).toMatchObject({
      items: [{ type: "github_review" }],
      next_cursor: null,
    });
    const whole = await store.list(owner, sessionId, { limit: 5 });
    expect(whole?.next_cursor).toBeNull();
    expect([...(first?.items ?? []), ...(second?.items ?? [])]).toEqual(
      whole?.items ?? [],
    );
  });
});
