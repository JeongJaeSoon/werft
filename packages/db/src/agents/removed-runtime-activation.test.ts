import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SpecSource } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import { agentReleases, agents } from "../schema.ts";
import { idOf, person } from "../testing/people.ts";
import { makeFixtureRelease } from "../testing/spec-pins.ts";
import { createPostgresAgentStore } from "./agents.ts";

/**
 * A Codex release an older replica wrote after the purge passed its agent is
 * not activated, judged under the agent's lock from the runtime its row
 * stores, whatever connection holds its id now.
 */

const CODEX_SPEC = {
  runtime: { kind: "codex_app_server", version: "0.9.0" },
  connection: {
    id: "codex-main",
    kind: "openai_responses",
    endpoint: "https://api.openai.com/v1",
    billing: "per_token",
  },
} as unknown as Partial<SpecSource>;

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let workspaceId: string;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  workspaceId = randomUUID();
});

afterEach(async () => {
  await client.close();
});

/** A release left unactivated on its own agent. */
async function inactive(spec?: Partial<SpecSource>) {
  const releaseId = await makeFixtureRelease(db, {
    workspaceId,
    ...(spec === undefined ? {} : { model: "gpt-5", spec }),
  });
  const [row] = await db
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId));
  if (!row) throw new Error("no release");
  await db
    .update(agents)
    .set({ activeReleaseId: null, activationRevision: -1 })
    .where(eq(agents.id, row.agentId));
  return { releaseId, agentId: row.agentId };
}

async function activate(
  release: { releaseId: string; agentId: string },
  runtimeKinds?: readonly string[],
) {
  const owner = await person(db, workspaceId, "admin");
  return createPostgresAgentStore(db).activate({
    principal: owner,
    workspaceId,
    agentId: release.agentId,
    releaseId: release.releaseId,
    expectedRevision: -1,
    approvedBy: idOf(owner),
    managerRoles: ["admin"],
    intent: { kind: "direct" },
    ...(runtimeKinds === undefined ? {} : { runtimeKinds }),
  });
}

async function activeOf(agentId: string) {
  const [row] = await db
    .select({ active: agents.activeReleaseId })
    .from(agents)
    .where(eq(agents.id, agentId));
  return row?.active;
}

test("a release whose stored runtime no installed engine runs is not activated", async () => {
  const codex = await inactive(CODEX_SPEC);
  expect(await activate(codex, ["claude_agent_sdk"])).toEqual({
    outcome: "runtime_unsupported",
  });
  expect(await activeOf(codex.agentId)).toBeNull();
});

test("a release of an installed runtime is activated", async () => {
  const claude = await inactive();
  expect((await activate(claude, ["claude_agent_sdk"])).outcome).toBe(
    "activated",
  );
  expect(await activeOf(claude.agentId)).toBe(claude.releaseId);
});
