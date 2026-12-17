import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { ConversationRollout } from "@werft-ai/contracts";
import { type Caller, MANAGEMENT_ROLES } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentAdmins,
  agentReleases,
  agents,
  conversationRuntimeReports,
  receipts,
} from "../schema.ts";
import { setConversationRollout } from "../surface/conversation-rollout.ts";
import { idOf, person } from "../testing/people.ts";
import { makeFixtureRelease } from "../testing/spec-pins.ts";
import { createPostgresAgentStore } from "./agents.ts";

/**
 * A new agent's first publish turns its conversation switch from `off` to
 * `on` in the publish's transaction, on an install where a conversation
 * runtime has asked for a turn; anything else leaves the switch as it is.
 */

const AGENT_MANAGERS = MANAGEMENT_ROLES["agent.manage"] ?? [];

let client: PGlite;
let db: Database;
let workspaceId: string;
let admin: Caller;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  workspaceId = randomUUID();
  await db
    .insert(schema.workspaces)
    .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
  admin = await person(db, workspaceId, "admin");
});

afterEach(async () => {
  await client.close();
});

async function runtimeSeen() {
  await db
    .insert(conversationRuntimeReports)
    .values({ turnsAtOnce: 1, reportedAt: new Date() });
}

/** An agent never published, holding one release, its switch at `rollout`. */
async function draftAgent(rollout: ConversationRollout = "off") {
  const releaseId = await makeFixtureRelease(db, { workspaceId });
  const [row] = await db
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId));
  if (!row) throw new Error("no release");
  await db
    .update(agents)
    .set({
      activeReleaseId: null,
      activationRevision: -1,
      conversationRollout: rollout,
    })
    .where(eq(agents.id, row.agentId));
  return { releaseId, agentId: row.agentId };
}

/** Another release of the agent, as a later save makes. */
async function nextRelease(releaseId: string): Promise<string> {
  const [first] = await db
    .select()
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId));
  if (!first) throw new Error("no release");
  const id = `sha256:${randomUUID().replaceAll("-", "").padEnd(64, "0")}`;
  await db.insert(agentReleases).values({
    ...first,
    id,
    createdAt: sql`clock_timestamp()`,
  });
  return id;
}

function publish(
  by: Caller,
  release: { releaseId: string; agentId: string },
  expectedRevision: number,
) {
  return createPostgresAgentStore(db).activate({
    principal: by,
    workspaceId,
    agentId: release.agentId,
    releaseId: release.releaseId,
    expectedRevision,
    approvedBy: idOf(by),
    managerRoles: AGENT_MANAGERS,
    intent: { kind: "direct" },
  });
}

async function rolloutOf(agentId: string) {
  const [row] = await db
    .select({ rollout: agents.conversationRollout })
    .from(agents)
    .where(eq(agents.id, agentId));
  return row?.rollout;
}

function rolloutReceipts(agentId: string) {
  return db
    .select({ result: receipts.result, actor: receipts.actor })
    .from(receipts)
    .where(
      and(
        eq(receipts.operation, "set_conversation_rollout"),
        sql`${receipts.result} ->> 'agent_id' = ${agentId}`,
      ),
    );
}

test("the first publish turns an off agent on, once, with one receipt", async () => {
  await runtimeSeen();
  const draft = await draftAgent();
  expect((await publish(admin, draft, -1)).outcome).toBe("activated");
  expect(await rolloutOf(draft.agentId)).toBe("on");
  const written = await rolloutReceipts(draft.agentId);
  expect(written).toHaveLength(1);
  expect(written[0]?.result).toMatchObject({
    before: "off",
    after: "on",
    by: "first_publish",
    reason: null,
    cancelled_turns: 0,
    buffered_dropped: 0,
  });
  expect(written[0]?.actor).toMatchObject({ actor_user_id: idOf(admin) });
});

test("a later publish leaves the value as it is", async () => {
  await runtimeSeen();
  const draft = await draftAgent();
  expect((await publish(admin, draft, -1)).outcome).toBe("activated");
  const lowered = await setConversationRollout(db, {
    workspaceId,
    agentId: draft.agentId,
    rollout: "off",
    by: "operator_cli",
  });
  expect(lowered.outcome).toBe("changed");
  const later = { ...draft, releaseId: await nextRelease(draft.releaseId) };
  expect((await publish(admin, later, 0)).outcome).toBe("activated");
  expect(await rolloutOf(draft.agentId)).toBe("off");
  expect(
    (await rolloutReceipts(draft.agentId)).map(({ result }) => result),
  ).toMatchObject([{ by: "first_publish" }, { by: "operator_cli" }]);
});

test("the first publish of a shadow agent leaves shadow", async () => {
  await runtimeSeen();
  const draft = await draftAgent("shadow");
  expect((await publish(admin, draft, -1)).outcome).toBe("activated");
  expect(await rolloutOf(draft.agentId)).toBe("shadow");
  expect(await rolloutReceipts(draft.agentId)).toEqual([]);
});

test("an agent admin who is no workspace admin publishes it on", async () => {
  await runtimeSeen();
  const draft = await draftAgent();
  const member = await person(db, workspaceId, "member");
  await db
    .insert(agentAdmins)
    .values({ workspaceId, agentId: draft.agentId, userId: idOf(member) });
  // The switch's own route stays a workspace admin's.
  expect(
    (
      await setConversationRollout(db, {
        workspaceId,
        agentId: draft.agentId,
        rollout: "shadow",
        by: { userId: idOf(member) },
      })
    ).outcome,
  ).toBe("not_admin");
  expect((await publish(member, draft, -1)).outcome).toBe("activated");
  expect(await rolloutOf(draft.agentId)).toBe("on");
  const [written] = await rolloutReceipts(draft.agentId);
  expect(written?.actor).toMatchObject({ actor_user_id: idOf(member) });
});

test("no conversation runtime seen: the first publish leaves it off", async () => {
  const draft = await draftAgent();
  expect((await publish(admin, draft, -1)).outcome).toBe("activated");
  expect(await rolloutOf(draft.agentId)).toBe("off");
  expect(await rolloutReceipts(draft.agentId)).toEqual([]);
});
