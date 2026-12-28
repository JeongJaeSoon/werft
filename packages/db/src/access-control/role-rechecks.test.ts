import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { WORKSPACE_ROLE_VALUES } from "@werft-ai/contracts";
import { type Caller, roleHolds } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agentReleases, agents, agentUsage } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { idOf, person } from "../testing/people.ts";
import { makeFixtureRelease } from "../testing/spec-pins.ts";
import { usageOf } from "../usage/index.ts";
import { workspaceManager } from "./administers.ts";
import {
  lockApprover,
  lockPreviewManager,
  NO_REQUESTER,
} from "./requester-locks.ts";

// The rechecks a write makes of a person's role, over a private agent nobody
// here is named on: what they hold comes from the workspace role alone.

let client: PGlite;
let db: Database;
const workspaceId = randomUUID();
let agentId = "";

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  const releaseId = await makeFixtureRelease(db, { workspaceId });
  const [release] = await db
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId));
  agentId = release?.agentId ?? "";
  await db
    .update(agents)
    .set({ activeReleaseId: releaseId })
    .where(eq(agents.id, agentId));
  await db
    .insert(agentUsage)
    .values({ agentId, workspaceId, scope: "private" })
    .onConflictDoUpdate({
      target: agentUsage.agentId,
      set: { scope: "private" },
    });
}, 60_000);
afterAll(() => client.close());

type Role = (typeof WORKSPACE_ROLE_VALUES)[number] | null;

const RECHECKS: Record<
  string,
  (tx: Database, who: Caller, role: Role) => Promise<boolean>
> = {
  "feeds the agent's preview": (tx, who, role) =>
    lockPreviewManager(
      tx,
      who,
      { ...NO_REQUESTER, userId: idOf(who), role },
      workspaceId,
      agentId,
    ),
  "answers what its session asks": async (tx, who, role) =>
    (await lockApprover(
      tx,
      who,
      { ...NO_REQUESTER, userId: idOf(who), role },
      { workspaceId, place: "console", agentId, requesterUserId: randomUUID() },
    )) === "ok",
  "uses the agent": async (tx, who, role) =>
    (
      await usageOf(tx, {
        workspaceId,
        agentId,
        who: { userId: idOf(who), role, keyAgentId: null },
        lock: true,
      })
    ).allowed,
};

test.each(Object.keys(RECHECKS))(
  "[보안] a manager of the workspace %s and nobody else does by role, as the shared judgment has it",
  async (name) => {
    const recheck = RECHECKS[name];
    if (recheck === undefined) throw new Error(name);
    const held: Record<string, boolean> = {};
    for (const role of [...WORKSPACE_ROLE_VALUES, null]) {
      const who = await person(db, workspaceId, role ?? "member");
      held[String(role)] = await db.transaction((tx) =>
        recheck(tx as unknown as Database, who, role),
      );
      expect([role, held[String(role)]]).toEqual([
        role,
        roleHolds(role, "agent.manage"),
      ]);
    }
    expect(held).toEqual({ admin: true, member: false, null: false });
  },
);

test("[보안] the managers a query finds are those the shared judgment names, and a changed role counts from then on", async () => {
  const manages = async (who: Caller) =>
    rowsOf<{ ok: boolean }>(
      await db.execute(
        sql`SELECT ${workspaceManager(db, workspaceId, idOf(who))} AS ok`,
      ),
    )[0]?.ok;
  for (const role of WORKSPACE_ROLE_VALUES) {
    expect([role, await manages(await person(db, workspaceId, role))]).toEqual([
      role,
      role === "admin",
    ]);
  }
  const demoted = await person(db, workspaceId, "admin");
  await db
    .update(schema.memberships)
    .set({ role: "member" })
    .where(eq(schema.memberships.userId, idOf(demoted)));
  expect(await manages(demoted)).toBe(false);
});
