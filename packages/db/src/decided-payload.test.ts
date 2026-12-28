import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  type Caller,
  createPendingRequestService,
  type WorkerGateway,
} from "@werft-ai/platform";
import { companyRules } from "@werft-ai/testkit/company-rules";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createPostgresPendingRequests,
  createPostgresWorkerPendingStore,
} from "./index.ts";
import * as schema from "./schema.ts";
import { events } from "./schema.ts";
import { testWorkerGateway } from "./testing/gateway.ts";
import { CATALOG } from "./testing/litellm-catalog.ts";
import { newWorkspaceAdmin } from "./testing/people.ts";
import { databasePolicy } from "./testing/policy.ts";
import { claimedSession } from "./testing/sessions.ts";

// A request its workspace's rules hide a part of: from the start by a rule
// that blocks a push, and by any other once it is decided.

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;
let owner: Caller;

const rules = companyRules(
  { name: "사번", regex: /staff-\d+/g },
  { name: "고객 번호", regex: /customer-\d+/g, blocksPush: false },
);
const AS_SENT = "echo 담당 staff-17 고객 customer-42";
const WHILE_OPEN = "echo 담당 [가린 값: 사번] 고객 customer-42";
const DECIDED = "echo 담당 [가린 값: 사번] 고객 [가린 값: 고객 번호]";

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  owner = await newWorkspaceAdmin(db);
  gateway = testWorkerGateway(db, CATALOG, {
    pending: createPostgresWorkerPendingStore(db),
    companyRules: {
      rulesOf: async () => rules,
      eventsBefore: async () => [],
    },
  });
});

afterEach(async () => {
  await client.close();
});

test("what a push may hold is shown to who decides, and hidden once decided", async () => {
  const { sessionId, principal, scope } = await claimedSession(
    db,
    gateway,
    owner,
  );
  const next = await gateway.nextInput(principal, scope);
  if (!next.input) throw new Error("no input delivered");
  const requestId = `req_${crypto.randomUUID()}`;
  const register = () =>
    gateway.registerPending(principal, {
      ...scope,
      turn_id: next.input?.turn_id ?? "",
      request_id: requestId,
      input_hash: "a".repeat(64),
      announce: { tool_use_id: "toolu_1", tool: "Bash" },
      request: {
        kind: "permission",
        tool: "Bash",
        input: { command: AS_SENT },
      },
    });
  await register();
  // The answer to it was lost: the same request again is the one kept.
  await register();

  const store = createPostgresPendingRequests(db);
  const shown = async () => {
    const display = await store.displayOf(owner.ownerId, sessionId, requestId);
    return display?.kind === "permission"
      ? [display.state, (display.input as { command: string }).command]
      : null;
  };
  const open = await store.listOpen(owner.ownerId, sessionId);
  expect(open).toMatchObject([{ input: { command: WHILE_OPEN } }]);
  expect(await shown()).toEqual(["open", WHILE_OPEN]);

  const [asked] = await db
    .select({ payload: events.payload })
    .from(events)
    .where(and(eq(events.sessionId, sessionId), eq(events.type, "question")));
  expect(asked?.payload).toMatchObject({ input: { command: DECIDED } });

  await createPendingRequestService({
    authorization: databasePolicy(db),
    store,
  }).answer(owner, sessionId, {
    idempotencyKey: crypto.randomUUID(),
    body: { request_id: requestId, kind: "permission", decision: "allow" },
  });
  expect(await shown()).toEqual(["answered", DECIDED]);
});
