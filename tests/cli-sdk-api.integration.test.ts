import { describe, expect, test } from "bun:test";
import type { SessionId, SessionScope } from "@werft-ai/contracts";
import { apiKeys, createPostgresSettingsDocumentStore } from "@werft-ai/db";
import { parseSettingsDocument } from "@werft-ai/platform";
import { testDatabaseUrl } from "@werft-ai/testkit/postgres";
import {
  DatabaseApiKeyStore,
  generateApiKey,
  hashApiKey,
  issueApiKey,
} from "../apps/control-host/src/api/keys.ts";
import { parseKeysCommand } from "../apps/control-host/src/cli/keys.ts";
import {
  parseSettingsCommand,
  runSettingsCommand,
} from "../apps/control-host/src/cli/settings.ts";
import { testCatalog } from "../apps/control-host/src/testing/catalog.ts";
import { Werft } from "../packages/sdk/src/index.ts";
import { flowHarness } from "./flow-harness.ts";

/**
 * The public API from outside the web console, on a real database: the SDK
 * with a workspace's key gets exactly what the key's scopes allow, so the
 * actions the console hides from a read-only key are refused when asked for
 * directly. The key CLI cannot mint a key inside a workspace, a key it mints
 * elsewhere sees none of the workspace's sessions, and `keys.ts revoke` ends
 * a key at its next call.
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

integration("the key CLI and the SDK on one API", () => {
  const flow = flowHarness({ prefix: "cli_sdk_api", catalog });

  /** A key of the workspace, stored as the harness's own bearer is. */
  async function workspaceKey(scopes: SessionScope[]) {
    const plaintext = generateApiKey();
    await flow.db.insert(apiKeys).values({
      id: crypto.randomUUID(),
      ownerId: flow.owner,
      keyHash: hashApiKey(plaintext),
      scopes,
      kind: "operator",
    });
    return plaintext;
  }

  /** A key as `keys.ts create <owner> --scopes <scopes>` issues it. */
  async function keyFromCli(owner: string, scopes: string) {
    const command = parseKeysCommand(["create", owner, "--scopes", scopes]);
    if (command.command !== "create") throw new Error(command.command);
    return issueApiKey(new DatabaseApiKeyStore(flow.db), command);
  }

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
    const writer = await workspaceKey(["sessions:read", "sessions:write"]);
    const created = await sdk(writer).sessions.create({
      agent_release_id: flow.releaseId,
      repository_id: "sample-app",
      message: "made through the SDK",
    });
    return created.session_id as SessionId;
  }

  test("a write key creates a session the SDK then reads; a read key lists it and is refused every write", async () => {
    const sessionId = await aSession();
    const reader = sdk(await workspaceKey(["sessions:read"])).sessions;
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

  test("keys.ts cannot mint a key inside the workspace, and one it mints elsewhere sees none of its sessions", async () => {
    const sessionId = await aSession();
    await expect(keyFromCli(flow.owner, "sessions:read")).rejects.toThrow(
      "is a workspace",
    );

    const outsider = await keyFromCli(crypto.randomUUID(), "sessions:read");
    const seen = await sdk(outsider.plaintext).sessions.list();
    expect(seen.items.map((session) => session.id)).not.toContain(sessionId);
    expect(await refusal(sdk(outsider.plaintext).sessions.get(sessionId))).toBe(
      404,
    );
  }, 60_000);

  test("a key revoked by keys.ts revoke is refused at its next call", async () => {
    const key = await keyFromCli(crypto.randomUUID(), "sessions:read");
    await sdk(key.plaintext).sessions.list();

    const revoke = parseKeysCommand(["revoke", key.keyId]);
    if (revoke.command !== "revoke") throw new Error(revoke.command);
    const revoked = await new DatabaseApiKeyStore(flow.db).revoke(revoke.keyId);
    expect(revoked.outcome).not.toBe("not_found");

    expect(await refusal(sdk(key.plaintext).sessions.list())).toBe(401);
  }, 60_000);

  test("settings.ts export reads the document the API's installation runs on", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const ok = await runSettingsCommand(
      parseSettingsCommand(["export"]),
      { settings: createPostgresSettingsDocumentStore(flow.db) },
      { out: (line) => out.push(line), err: (line) => err.push(line) },
    );
    expect(ok).toBe(true);
    expect(() =>
      parseSettingsDocument(JSON.parse(out.join("\n"))),
    ).not.toThrow();
    expect(err.join("\n")).toMatch(/^digest /);
  }, 60_000);
});
