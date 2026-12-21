import { describe, expect, test } from "bun:test";
import type { SessionId } from "@werft-ai/contracts";
import { createPostgresSettingsDocumentStore } from "@werft-ai/db";
import { parseSettingsDocument } from "@werft-ai/platform";
import { testDatabaseUrl } from "@werft-ai/testkit/postgres";
import { Werft } from "../packages/sdk/src/index.ts";
import { DatabaseApiKeyStore, issueApiKey } from "../apps/control-host/src/api/keys.ts";
import { parseKeysCommand } from "../apps/control-host/src/cli/keys.ts";
import {
  parseSettingsCommand,
  runSettingsCommand,
} from "../apps/control-host/src/cli/settings.ts";
import { testCatalog } from "../apps/control-host/src/testing/catalog.ts";
import { flowHarness } from "./flow-harness.ts";

/**
 * What an operator does from the shell, on a real database: a key made the
 * way `keys.ts create` makes it calls the public API through the SDK, gets
 * exactly what its scopes allow, and stops working once `keys.ts revoke`
 * revokes it. The web console hides the actions a read-only key may not
 * take; here the same calls are made around it and the API refuses them.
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

  /** A key as `keys.ts create <owner> --scopes <scopes>` issues it. */
  async function keyFromCli(scopes: string) {
    const command = parseKeysCommand([
      "create",
      flow.owner,
      "--scopes",
      scopes,
    ]);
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

  test("a write key creates a session the SDK then reads; a read key lists it and is refused every write", async () => {
    const writer = await keyFromCli("sessions:read,sessions:write");
    const reader = await keyFromCli("sessions:read");

    const created = await sdk(writer.plaintext).sessions.create({
      agent_release_id: flow.releaseId,
      repository_id: "sample-app",
      message: "made through the SDK",
    });
    const sessionId = created.session_id as SessionId;
    expect((await sdk(reader.plaintext).sessions.get(sessionId)).id).toBe(
      sessionId,
    );
    const listed = await sdk(reader.plaintext).sessions.list();
    expect(listed.items.map((session) => session.id)).toContain(sessionId);

    // What the console would not offer a read-only key, asked for directly.
    const read = sdk(reader.plaintext).sessions;
    expect(
      await refusal(
        read.create({
          agent_release_id: flow.releaseId,
          repository_id: "sample-app",
          message: "around the console",
        }),
      ),
    ).toBe(403);
    expect(await refusal(read.pause(sessionId, { expected_revision: 0 }))).toBe(403);
    expect(
      await refusal(read.terminate(sessionId, { expected_revision: 0, reason: "around it" })),
    ).toBe(403);
  }, 60_000);

  test("a key revoked by keys.ts revoke is refused at its next call", async () => {
    const key = await keyFromCli("sessions:read");
    await sdk(key.plaintext).sessions.list();

    const revoke = parseKeysCommand(["revoke", key.keyId]);
    if (revoke.command !== "revoke") throw new Error(revoke.command);
    const revoked = await new DatabaseApiKeyStore(flow.db).revoke(
      revoke.keyId,
    );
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
    expect(() => parseSettingsDocument(JSON.parse(out.join("\n")))).not.toThrow();
    expect(err.join("\n")).toMatch(/^digest /);
  }, 60_000);
});
