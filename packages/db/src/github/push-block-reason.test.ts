import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { receipts } from "../schema.ts";
import { pushBlockReason } from "./push-block-reason.ts";

const WORKSPACE = randomUUID();
const DENY = { push_attached: "deny" };
const ALLOW = { push_attached: "allow" };
const ASK = { push_attached: "ask" };
// As releases up to v0.6.21 recorded it.
const APPROVAL = { push_approval: true, push_attached: "allow" };

type Change = {
  change?: string;
  before?: object | null;
  after?: object;
  enabled?: boolean;
};

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

/** The changes an agent went through, the oldest first. */
async function record(agentId: string, changes: Change[]) {
  await db.insert(receipts).values(
    changes.map((result, index) => ({
      id: randomUUID(),
      ownerId: WORKSPACE,
      operation: "set_agent_github" as const,
      targetRef: { resource: { kind: "agent", id: agentId } },
      result,
      createdAt: new Date(Date.UTC(2026, 11, 1, 0, index)),
    })),
  );
}

async function reasonAfter(...changes: Change[]) {
  const agentId = randomUUID();
  if (changes.length > 0) await record(agentId, changes);
  return pushBlockReason(db, WORKSPACE, agentId);
}

const saved = (before: object | null, after: object): Change => ({
  change: "settings",
  before,
  after,
});
const switched = (before: object | null, after: object): Change => ({
  change: "repository",
  before,
  after,
});

test("a save that found pushes allowed and left them blocked is someone's choice, whatever was saved since", async () => {
  expect(await reasonAfter(saved(ALLOW, DENY))).toBe("set_to_deny");
  expect(
    await reasonAfter(
      saved(APPROVAL, ALLOW),
      saved(ALLOW, DENY),
      switched(DENY, DENY),
      saved(DENY, DENY),
      { enabled: false },
    ),
  ).toBe("set_to_deny");
});

test("an agent that asked a person before each push is blocked by that, whether an upgrade or a repository switch wrote it down", async () => {
  expect(await reasonAfter(saved(null, APPROVAL))).toBe("approval_retired");
  expect(await reasonAfter(switched(ASK, DENY))).toBe("approval_retired");
  // The agent's settings version held the approval.
  expect(await reasonAfter(switched(null, DENY))).toBe("approval_retired");
});

test("the reason is left out where the records do not tell it", async () => {
  expect(await reasonAfter()).toBeNull();
  expect(await reasonAfter({ enabled: true })).toBeNull();
  // Any save writes a retired approval as `deny`, so does a choice of it.
  expect(await reasonAfter(saved(ASK, DENY))).toBeNull();
  expect(await reasonAfter(saved(null, DENY))).toBeNull();
  // Something no receipt tells of blocked it since.
  expect(await reasonAfter(saved(ALLOW, DENY), saved(DENY, ALLOW))).toBeNull();
});

test("another agent's changes and another workspace's are not read", async () => {
  const agentId = randomUUID();
  await record(randomUUID(), [saved(ALLOW, DENY)]);
  expect(await pushBlockReason(db, WORKSPACE, agentId)).toBeNull();
  await record(agentId, [saved(ALLOW, DENY)]);
  expect(await pushBlockReason(db, randomUUID(), agentId)).toBeNull();
  expect(await pushBlockReason(db, WORKSPACE, agentId.toUpperCase())).toBe(
    "set_to_deny",
  );
});
