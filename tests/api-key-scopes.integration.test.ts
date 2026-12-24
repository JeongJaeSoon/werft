import { beforeAll, describe, expect, test } from "bun:test";
import type { SessionScope } from "@werft-ai/contracts";
import { memberships, revokeApiKey, users } from "@werft-ai/db";
import { testDatabaseUrl } from "@werft-ai/testkit/postgres";
import { testCatalog } from "../apps/control-host/src/testing/catalog.ts";
import { issuePersonalKey } from "../apps/control-host/src/testing/personal-key.ts";
import { flowHarness } from "./flow-harness.ts";

/**
 * The public API from outside the web console, on a real database: a call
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

integration("a member's key on the API", () => {
  const flow = flowHarness({ prefix: "api_key_scopes", catalog });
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

  /** GET, or POST when there is a body, as an outside caller sends it. */
  const as = (apiKey: string) => (path: string, body?: object) =>
    fetch(`${flow.base()}${path}`, {
      headers: {
        authorization: `Bearer ${apiKey}`,
        ...(body && {
          "content-type": "application/json",
          "idempotency-key": crypto.randomUUID(),
        }),
      },
      ...(body && { method: "POST", body: JSON.stringify(body) }),
    });

  const newSession = (message: string) => ({
    agent_release_id: flow.releaseId,
    repository_id: "sample-app",
    message,
  });

  test("a write key creates a session a read key then reads and lists, and the read key is refused every write", async () => {
    const write = as(
      (await key(["sessions:read", "sessions:write"])).plaintext,
    );
    const read = as((await key(["sessions:read"])).plaintext);
    const created = await write("/v1/sessions", newSession("over the API"));
    expect(created.status).toBe(201);
    const { session_id: id } = await created.json();

    expect((await (await read(`/v1/sessions/${id}`)).json()).id).toBe(id);
    const listed = await (await read("/v1/sessions")).json();
    expect(listed.items.map((item: { id: string }) => item.id)).toContain(id);

    // What the console would not offer a read-only key, asked for directly.
    const refused = await Promise.all([
      read("/v1/sessions", newSession("around the console")),
      read(`/v1/sessions/${id}/pause`, { expected_revision: 0 }),
      read(`/v1/sessions/${id}/terminate`, {
        expected_revision: 0,
        reason: "around it",
      }),
    ]);
    expect(refused.map(({ status }) => status)).toEqual([403, 403, 403]);
  }, 60_000);

  test("a revoked key is refused at its next call", async () => {
    const made = await key(["sessions:read"]);
    const read = as(made.plaintext);
    expect((await read("/v1/sessions")).status).toBe(200);

    expect((await revokeApiKey(flow.db, made.keyId)).outcome).toBe("revoked");

    expect((await read("/v1/sessions")).status).toBe(401);
  }, 60_000);
});
