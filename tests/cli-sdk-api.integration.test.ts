import { beforeAll, describe, expect, test } from "bun:test";
import type { SessionId, SessionScope } from "@werft-ai/contracts";
import { memberships, revokeApiKey, users } from "@werft-ai/db";
import { testDatabaseUrl } from "@werft-ai/testkit/postgres";
import { testCatalog } from "../apps/control-host/src/testing/catalog.ts";
import { issuePersonalKey } from "../apps/control-host/src/testing/personal-key.ts";
import { Werft } from "../packages/sdk/src/index.ts";
import { flowHarness } from "./flow-harness.ts";

/**
 * The public API from outside the web console, on a real database: the SDK
 * with a member's key gets exactly what the key's scopes allow, so the
 * actions the console hides from a read-only key are refused when asked for
 * directly, and a revoked key ends at its next call.
 */

const integration = testDatabaseUrl() ? describe : describe.skip;

const catalog = testCatalog({
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true } as const,
    },
  },
});

integration("the SDK on the API", () => {
  const flow = flowHarness({ prefix: "cli_sdk_api", catalog });
  const userId = crypto.randomUUID();

  beforeAll(async () => {
    await flow.db.insert(users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      passwordHash: null,
      displayName: "member",
    });
    await flow.db
      .insert(memberships)
      .values({ workspaceId: flow.owner, userId, role: "admin" });
  });

  const key = (scopes: SessionScope[]) =>
    issuePersonalKey(flow.db, { workspaceId: flow.owner, userId, scopes });

  const sdk = (apiKey: string) =>
    new Werft({ baseUrl: flow.base(), apiKey, maxRetries: 0 });

  async function refusal(call: Promise<unknown>) {
    try {
      await call;
    } catch (error) {
      return (error as { status?: number }).status;
    }
    throw new Error("not refused");
  }

  async function aSession() {
    const writer = await key(["sessions:read", "sessions:write"]);
    const created = await sdk(writer.plaintext).sessions.create({
      agent_release_id: flow.releaseId,
      repository_id: "sample-app",
      message: "made through the SDK",
    });
    return created.session_id as SessionId;
  }

  test("a write key creates a session the SDK then reads; a read key lists it and is refused every write", async () => {
    const sessionId = await aSession();
    const reader = sdk((await key(["sessions:read"])).plaintext).sessions;
    expect((await reader.get(sessionId)).id).toBe(sessionId);
    const listed = await reader.list();
    expect(listed.items.map((session) => session.id)).toContain(sessionId);

    // What the console would not offer a read-only key, asked for directly.
    expect(
      await refusal(
        reader.create({
          agent_release_id: flow.releaseId,
          repository_id: "sample-app",
          message: "around the console",
        }),
      ),
    ).toBe(403);
    expect(
      await refusal(reader.pause(sessionId, { expected_revision: 0 })),
    ).toBe(403);
    expect(
      await refusal(
        reader.terminate(sessionId, {
          expected_revision: 0,
          reason: "around it",
        }),
      ),
    ).toBe(403);
  }, 60_000);

  test("a revoked key is refused at its next call", async () => {
    const made = await key(["sessions:read"]);
    await sdk(made.plaintext).sessions.list();

    expect((await revokeApiKey(flow.db, made.keyId)).outcome).toBe("revoked");

    expect(await refusal(sdk(made.plaintext).sessions.list())).toBe(401);
  }, 60_000);
});
