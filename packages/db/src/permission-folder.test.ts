import { afterAll, beforeAll, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { Caller, WorkerGateway } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createPostgresPendingRequests,
  createPostgresWorkerPendingStore,
} from "./index.ts";
import * as schema from "./schema.ts";
import { testWorkerGateway } from "./testing/gateway.ts";
import { newWorkspaceAdmin } from "./testing/people.ts";
import { claimedSession } from "./testing/sessions.ts";
import { testSessionCatalog } from "./testing/spec-pins.ts";

/**
 * The folder a worker names with a permission request (94S-3419), from the
 * registration to what the web lists and a settled card is drawn from. What
 * an open Slack card is drawn from is in sessions/surface-prompt.test.ts.
 */

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;
let owner: Caller;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  owner = await newWorkspaceAdmin(db);
  gateway = testWorkerGateway(
    db,
    testSessionCatalog({
      provider: {
        kind: "litellm",
        endpoint: "https://litellm.invalid",
        auth: {
          kind: "api_key",
          value: crypto.randomUUID(),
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
    }),
    { pending: createPostgresWorkerPendingStore(db) },
  );
}, 60_000);

afterAll(async () => {
  await client.close();
});

test("the folder a worker names is what people are shown, and an older worker's request names none", async () => {
  const { sessionId, principal, scope } = await claimedSession(
    db,
    gateway,
    owner,
  );
  const next = await gateway.nextInput(principal, scope);
  if (!next.input) throw new Error("no input delivered");
  const cases = [
    ["within", { folder: "payments" }, { folder: "payments/" }],
    ["outside", { folder: null }, { folder: null }],
    ["unsaid", {}, {}],
  ] as const;
  for (const [requestId, named] of cases) {
    await gateway.registerPending(principal, {
      ...scope,
      turn_id: next.input.turn_id,
      request_id: requestId,
      input_hash: "a".repeat(64),
      request: {
        kind: "permission",
        tool: "Bash",
        input: { command: "ls" },
        ...named,
      },
    });
  }

  const store = createPostgresPendingRequests(db);
  const listed = await store.listOpen(owner.ownerId, sessionId);
  const summary = { verb: { key: "action.tool.runCommand" }, target: "ls" };
  const shownBy = new Map(
    listed?.map((item) => [
      item.request_id,
      item.kind === "permission" ? item.summary : undefined,
    ]),
  );
  for (const [requestId, , shown] of cases) {
    expect<unknown>(shownBy.get(requestId)).toEqual({
      ...summary,
      excerpt: null,
      ...shown,
    });
  }
  for (const [requestId, named] of cases) {
    const display = await store.displayOf(owner.ownerId, sessionId, requestId);
    expect(display?.kind === "permission" && display.context).toEqual(named);
  }
});
