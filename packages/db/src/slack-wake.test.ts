import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionCatalog, WorkerGateway } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { SLACK_WAKE_CHANNEL } from "./index.ts";
import * as schema from "./schema.ts";
import { testWorkerGateway } from "./testing/gateway.ts";
import { claimedSession } from "./testing/sessions.ts";
import { testSessionCatalog } from "./testing/spec-pins.ts";

/**
 * A session turn's end wakes the Slack role's pass loop: its thread's answer
 * and status are the Slack role's to post. The other wakes are pinned next to
 * what sends them (the inbox, conversation turns and inputs, the notices).
 */

const OWNER = testCaller("00000000-0000-4000-8000-00000000000c");
const CATALOG: SessionCatalog = testSessionCatalog({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: "provider-key",
      ref: { stored: "connection:test-connection" },
    },
  },
  models: ["claude-sonnet-5"],
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;
/** Payloads heard on the Slack role's channel, in order. */
let woken: string[];

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = testWorkerGateway(db, CATALOG);
  woken = [];
  await client.listen(SLACK_WAKE_CHANNEL, (payload) => {
    woken.push(payload);
  });
});

afterEach(async () => {
  await client.close();
});

// PGlite hands notices over after the statement that committed them.
const heard = async () => {
  await client.query("SELECT 1");
  return woken;
};

describe("the Slack role's wake on a session turn's end", () => {
  test("a turn the worker finalizes wakes it once; the same finalize again wakes no one", async () => {
    const { principal, scope } = await claimedSession(db, gateway, OWNER);
    const next = await gateway.nextInput(principal, scope);
    if (!next.input) throw new Error("no input delivered");
    const turnId = next.input.turn_id;
    // Taking the input starts the turn; only its end is the Slack role's cue.
    expect(await heard()).toEqual([]);
    const finalize = () =>
      gateway.finalize(principal, {
        ...scope,
        turn_id: turnId,
        finalize_key: `${scope.attempt_id}:${turnId}`,
        final_source_sequence: 0,
        terminal: {
          status: "completed",
          reason: null,
          result: null,
          usage: null,
        },
        checkpoint: {
          revision: 0,
          manifest_ref: `manifests/${scope.session_id}/0`,
          manifest_sha256: "c".repeat(64),
        },
      });
    await finalize();
    expect(await heard()).toEqual(["turn_ended"]);
    // The worker's retry of a finalize whose answer it lost.
    await finalize();
    expect(await heard()).toEqual(["turn_ended"]);
  });
});
