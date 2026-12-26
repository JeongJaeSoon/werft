import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { agentCardRequestSchema } from "@werft-ai/contracts";
import {
  type AgentService,
  type Caller,
  createAgentService,
  createAuthorizationPolicy,
  type SessionCatalog,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { bootstrapAdmin } from "../access-control/identity.ts";
import { createDatabaseIdentityReader } from "../access-control/identity-reader.ts";
import { workspaceSettingsSection } from "../access-control/setting-section.ts";
import { createPostgresNewAgentPackagesSetting } from "../access-control/workspace-settings.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agents, memberships, receipts, users, workspaces } from "../schema.ts";
import { idOf, joinTeam, newTeam, person } from "../testing/people.ts";
import { liveSetupLinkHash } from "../testing/setup-link.ts";
import {
  TEST_RUNTIMES,
  testSessionCatalog,
  testToolCatalogs,
} from "../testing/spec-pins.ts";
import { createPostgresAgentStore } from "./agents.ts";

// Whether an agent starts with the public package registries on: by the
// installation's own setting, which only its first setup turns on.

const card = agentCardRequestSchema.parse({
  role: "개발자",
  instructions: "Fix the build.",
  model: "claude-sonnet-5",
  capabilities: { tools: ["Read"], mcp: null, forbidden: [] },
});

let client: PGlite;
let db: Database;
let service: AgentService;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  service = createAgentService({
    authorization: createAuthorizationPolicy({
      identity: createDatabaseIdentityReader(db),
    }),
    store: createPostgresAgentStore(db),
    catalog: {
      ...testSessionCatalog(),
      tool_catalogs: testToolCatalogs(["Read"]),
    } as SessionCatalog,
    runtimes: TEST_RUNTIMES,
  });
});

afterEach(async () => {
  await client.close();
});

/** The first setup, or the recovery of an installation that lost its admins. */
async function setUp(): Promise<string> {
  const { workspace } = await bootstrapAdmin(db, {
    requestId: null,
    setupTokenHash: await liveSetupLinkHash(db),
    userId: randomUUID(),
    email: `${randomUUID()}@example.invalid`,
    displayName: "first",
    passwordHash: "x",
    loginMethodId: randomUUID(),
    workspaceId: randomUUID(),
    workspaceSlug: "ws",
    workspaceName: "ws",
    receiptId: randomUUID(),
  });
  return workspace.id;
}

/** A workspace made before the setting was, as an upgrade finds it. */
async function earlier(): Promise<string> {
  const id = randomUUID();
  await db.insert(workspaces).values({ id, slug: "earlier", name: "earlier" });
  return id;
}

async function adminOf(workspaceId: string) {
  const admin = await person(db, workspaceId, "admin");
  const team = await newTeam(db, admin);
  await joinTeam(db, admin, team, admin);
  return { admin, team };
}

async function made(by: { admin: Caller; team: string }) {
  const { agent } = await service.createAgent(by.admin, {
    slug: `agent-${randomUUID().slice(0, 8)}`,
    name: "agent",
    card,
    managing_team_id: by.team,
  });
  const [receipt] = await db
    .select({ result: receipts.result })
    .from(receipts)
    .where(
      and(
        eq(receipts.operation, "create_agent"),
        sql`${receipts.targetRef}::text LIKE ${`%${agent.id}%`}`,
      ),
    );
  expect(receipt?.result).toMatchObject({
    packages_enabled: agent.packages_enabled,
  });
  return agent;
}

const enabledNow = async (id: string) =>
  (
    await db
      .select({ on: agents.packagesEnabled })
      .from(agents)
      .where(eq(agents.id, id))
  )[0]?.on;

const set = (by: Caller, enabled: boolean) =>
  createPostgresNewAgentPackagesSetting(db).setNewAgentPackages({
    workspaceId: by.ownerId,
    actorUserId: idOf(by),
    principal: by,
    enabled,
  });

test("an agent made in a new installation has public package downloads on", async () => {
  const by = await adminOf(await setUp());
  expect((await made(by)).packages_enabled).toBe(true);
});

test("[보안] an upgraded installation's new agents start off until an admin changes it, and its agents keep their own value", async () => {
  const by = await adminOf(await earlier());
  const on = await made(by);
  const off = await made(by);
  expect([on.packages_enabled, off.packages_enabled]).toEqual([false, false]);
  await service.updateAgent(by.admin, on.id, { packages_enabled: true });

  const receiptId = await set(by.admin, true);
  expect([await enabledNow(on.id), await enabledNow(off.id)]).toEqual([
    true,
    false,
  ]);
  expect((await made(by)).packages_enabled).toBe(true);
  expect(
    await db
      .select({ id: receipts.id, result: receipts.result })
      .from(receipts)
      .where(eq(receipts.operation, "set_new_agent_packages")),
  ).toEqual([
    {
      id: receiptId as string,
      result: {
        new_agent_packages_before: false,
        new_agent_packages_after: true,
      },
    },
  ]);

  await set(by.admin, false);
  expect((await made(by)).packages_enabled).toBe(false);
  expect(await enabledNow(on.id)).toBe(true);
});

test("[보안] an upgraded installation stays off when a new setup link brings its admins back", async () => {
  const workspaceId = await earlier();
  const lost = randomUUID();
  await db.insert(users).values({
    id: lost,
    email: `${lost}@example.invalid`,
    passwordHash: "x",
    displayName: "lost",
  });
  // Written as disabled: the database refuses to take the last admin away.
  await db.insert(memberships).values({
    workspaceId,
    userId: lost,
    role: "admin",
    disabledAt: new Date(),
  });
  expect(await setUp()).toBe(workspaceId);
  expect((await made(await adminOf(workspaceId))).packages_enabled).toBe(false);
});

test("[보안] only an active admin of the workspace changes it", async () => {
  const workspaceId = await earlier();
  const elsewhere = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: elsewhere, slug: "elsewhere", name: "elsewhere" });
  const member = await person(db, workspaceId, "member");
  const stranger = await person(db, elsewhere, "admin");
  const left = await person(db, workspaceId, "admin");
  await person(db, workspaceId, "admin");
  await db
    .update(users)
    .set({ disabledAt: new Date() })
    .where(eq(users.id, idOf(left)));
  for (const by of [member, { ...stranger, ownerId: workspaceId }, left]) {
    expect(await set(by, true)).toBeNull();
  }
  expect((await made(await adminOf(workspaceId))).packages_enabled).toBe(false);
});

test("[보안] a settings file without the setting leaves it as it is, and one with it is recorded", async () => {
  const { admin } = await adminOf(await earlier());
  const actor = {
    principal: admin,
    workspaceId: admin.ownerId,
    userId: idOf(admin),
  };
  const imported = async (id: string) => {
    const written = await db.transaction((tx) =>
      workspaceSettingsSection.write(
        tx as unknown as Database,
        actor,
        new Map([[id, true]]),
      ),
    );
    expect(written).toHaveLength(1);
    const values = await workspaceSettingsSection.read(db, admin.ownerId);
    return values.get("new_agent_packages");
  };
  expect(await imported("public_web_read")).toBeUndefined();
  expect(await imported("new_agent_packages")).toBe(true);
});
