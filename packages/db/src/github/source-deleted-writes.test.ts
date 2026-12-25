import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { createGitHubGate, type GitHubConnections } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresPushRequests } from "../action/push-requests.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { receipts, sessions } from "../schema.ts";
import { slackSessionThreadNotices } from "../surface/model-cut-notices.ts";
import { createPostgresGitHubGateStore } from "./github-settings.ts";

const REPOSITORY = { url: "https://github.com/acme/app.git", branch: "main" };

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

// A push asks for its grant as it begins and again as it is sent.
test.each([
  ["closed", { admissionState: "closed" }],
  ["stopping", { admissionState: "stopping" }],
  ["stopped", { admissionState: "stopped" }],
  ["pausing", { admissionState: "pausing" }],
  ["paused", { admissionState: "paused" }],
  ["stopped by an admin", { adminStop: { at: "now", reason: "stop" } }],
  [
    "revoked",
    { executionRevokedAt: new Date(), executionRevokedReason: "stop" },
  ],
] as const)("a push is refused once its session is %s", async (_, stop) => {
  const sessionId = randomUUID();
  await db.insert(sessions).values({
    id: sessionId,
    ownerId: "owner-a",
    repoUrl: REPOSITORY.url,
    branch: REPOSITORY.branch,
    repositoryId: "app",
  });
  const store = createPostgresGitHubGateStore(db);
  expect((await store.context(sessionId))?.pushStopped).toBe(false);
  // What else such a session's row says is not under test.
  await client.exec("SET session_replication_role = replica");
  await db.update(sessions).set(stop).where(eq(sessions.id, sessionId));
  await client.exec("SET session_replication_role = origin");
  const gate = createGitHubGate({
    catalog: { repositories: { app: REPOSITORY } } as never,
    connections: () => null,
    store,
  });
  await expect(
    gate.grant({ sessionId, purpose: "push", actor: null }),
  ).rejects.toMatchObject({ reasonCode: "session_stopped" });
});

// An approved push and the pull request due after it both ask for this grant
// as the last thing before they call GitHub.
test.each(["push", "pull_request"] as const)(
  "a deletion that lands after the approval stops the %s",
  async (purpose) => {
    const sessionId = randomUUID();
    await db.insert(sessions).values({
      id: sessionId,
      ownerId: "owner-a",
      repoUrl: REPOSITORY.url,
      branch: REPOSITORY.branch,
      repositoryId: "app",
    });
    let asked = 0;
    const gate = createGitHubGate({
      catalog: { repositories: { app: REPOSITORY } } as never,
      connections: () => {
        asked += 1;
        return null as unknown as ReturnType<GitHubConnections>;
      },
      store: createPostgresGitHubGateStore(db),
    });
    await db
      .update(sessions)
      .set({ sourceDeletedAt: new Date() })
      .where(eq(sessions.id, sessionId));

    await expect(
      gate.grant({ sessionId, purpose, actor: null }),
    ).rejects.toMatchObject({ reasonCode: "session_stopped" });
    expect(asked).toBe(0);
    // Nor is another push asked for.
    expect(
      await createPostgresPushRequests(
        db,
        slackSessionThreadNotices,
      ).findSession("owner-a", sessionId),
    ).toMatchObject({ stopped: true });
    expect(
      await db
        .select({ status: receipts.status, result: receipts.result })
        .from(receipts),
    ).toContainEqual({
      status: "failed",
      result: expect.objectContaining({
        session_id: sessionId,
        purpose,
        reason_code: "session_stopped",
      }),
    });
  },
);
