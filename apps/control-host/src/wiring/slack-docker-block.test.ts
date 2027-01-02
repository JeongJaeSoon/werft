import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  agentCardRequestSchema,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  agentAdmins,
  createDatabaseIdentityReader,
  createPostgresAgentStore,
  type Database,
  memberships,
  memberTeamMembers,
  memberTeams,
  receipts,
  users,
  workspaces,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import {
  TEST_RUNTIMES,
  testSessionCatalog,
  testToolCatalogs,
} from "@werft-ai/db/testing/spec-pins";
import {
  callerFor,
  createAgentService,
  createAuthorizationPolicy,
  type LinkedAccountStore,
  type SessionCatalog,
  SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { slackDockerBlocker } from "./slack-docker-block.ts";

let client: PGlite;
let db: ReturnType<typeof drizzle<typeof schema>>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
}, 60_000);

afterEach(async () => {
  await client.close();
});

async function person(workspaceId: string, role: WorkspaceRole) {
  const userId = crypto.randomUUID();
  await db.insert(users).values({
    id: userId,
    email: `${userId}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName: `name ${role}`,
  });
  await db.insert(memberships).values({ workspaceId, userId, role });
  return userId;
}

async function setup() {
  const workspaceId = crypto.randomUUID();
  await db.insert(workspaces).values({
    id: workspaceId,
    slug: `ws-${workspaceId.slice(0, 8)}`,
    name: "ws",
  });
  const adminId = await person(workspaceId, "owner");
  const memberId = await person(workspaceId, "member");
  const teamId = crypto.randomUUID();
  await db
    .insert(memberTeams)
    .values({ id: teamId, workspaceId, name: "team" });
  await db.insert(memberTeamMembers).values({
    id: crypto.randomUUID(),
    workspaceId,
    role: "manager",
    teamId,
    userId: adminId,
  });
  const agents = createAgentService({
    authorization: createAuthorizationPolicy({
      identity: createDatabaseIdentityReader(db as unknown as Database),
    }),
    store: createPostgresAgentStore(db as unknown as Database),
    catalog: {
      ...testSessionCatalog(),
      tool_catalogs: testToolCatalogs(["Read"]),
    } as SessionCatalog,
    runtimes: TEST_RUNTIMES,
  });
  const callerOf = (id: string) =>
    callerFor(
      {
        kind: "user",
        id,
        workspace_id: workspaceId,
        role: "owner",
        scopes: [...scopesForRole("owner")],
      },
      { kind: "web" },
      crypto.randomUUID(),
    );
  const admin = callerOf(adminId);
  const { agent } = await agents.createAgent(admin, {
    slug: "builder",
    name: "builder",
    managing_team_id: teamId,
    card: agentCardRequestSchema.parse({
      role: "builder",
      instructions: "build",
      model: "claude-sonnet-5",
      capabilities: { tools: ["Read"], mcp: null, forbidden: [] },
    }),
  });

  const warned: string[] = [];
  const press = (
    linked: {
      userId: string;
      role: WorkspaceRole;
      workspaceId?: string;
    } | null,
  ) =>
    slackDockerBlocker({
      db: db as unknown as Database,
      links: {
        resolveLinkedSubject: async () =>
          linked
            ? { status: "linked", workspaceId, ...linked }
            : { status: "unlinked" },
      } as Pick<LinkedAccountStore, "resolveLinkedSubject">,
      agentSettings: agents,
      logger: { warn: (said: string) => warned.push(said) },
    }).block({
      agentId: agent.id,
      workspaceId,
      teamId: "T1",
      slackUserId: "U1",
    });
  const policy = async (readerId = adminId) =>
    (await agents.getAgent(callerOf(readerId), agent.id)).agent.docker_policy;
  const updates = () =>
    db
      .select({ actor: receipts.actor, result: receipts.result })
      .from(receipts)
      .where(
        and(
          eq(receipts.ownerId, workspaceId),
          eq(receipts.operation, "update_agent"),
        ),
      );
  return {
    workspaceId,
    adminId,
    memberId,
    teamId,
    press,
    policy,
    updates,
    warned,
  };
}

test("[Block] that saved and could not write its notices still reads as blocked, and is logged", async () => {
  const { adminId, press, policy, warned } = await setup();
  await client.exec("ALTER TABLE slack_outbox RENAME TO slack_outbox_away");
  expect(await press({ userId: adminId, role: "owner" })).toEqual({
    result: "blocked_untold",
  });
  await client.exec("ALTER TABLE slack_outbox_away RENAME TO slack_outbox");
  expect(await policy()).toBe("blocked");
  expect(warned).toEqual(["Docker block's notices not written"]);
}, 60_000);

test("[Block] by an owner saves the policy once, under the presser's name", async () => {
  const { adminId, press, policy, updates } = await setup();
  const admin = { userId: adminId, role: "owner" as const };
  expect(await press(admin)).toEqual({ result: "blocked" });
  expect(await policy()).toBe("blocked");
  const [receipt] = await updates();
  expect(JSON.stringify(receipt?.actor)).toContain(adminId);
  expect(receipt?.result).toMatchObject({ docker_policy: "blocked" });
  expect(await press(admin)).toEqual({ result: "already" });
  expect(await updates()).toHaveLength(1);
}, 60_000);

test("[Block] answers a refusal only for a refusal: any other failure is thrown", async () => {
  const failure = new SessionServiceError(
    "UNSUPPORTED_CAPABILITY",
    "not a refusal",
  );
  const blocker = slackDockerBlocker({
    db: db as unknown as Database,
    links: {
      resolveLinkedSubject: async () => ({
        status: "linked",
        workspaceId: "ws",
        userId: "user",
        role: "owner",
      }),
    } as unknown as Pick<LinkedAccountStore, "resolveLinkedSubject">,
    agentSettings: {
      getAgent: async () => {
        throw failure;
      },
      updateAgent: async () => {
        throw failure;
      },
    },
    logger: { warn() {} },
  });
  await expect(
    blocker.block({
      agentId: "agent",
      workspaceId: "ws",
      teamId: "T1",
      slackUserId: "U1",
    }),
  ).rejects.toBe(failure);
}, 60_000);

test("[Block] judges the presser as they are now and changes nothing for anyone else", async () => {
  const { workspaceId, adminId, memberId, teamId, press, policy, updates } =
    await setup();
  const elsewhere = crypto.randomUUID();
  expect(await press(null)).toEqual({ result: "refused" });
  expect(await press({ userId: memberId, role: "member" })).toEqual({
    result: "refused",
  });
  expect(
    await press({ userId: adminId, role: "owner", workspaceId: elsewhere }),
  ).toEqual({ result: "refused" });
  // Removed since the account was linked: the old role grants nothing. The
  // managing team keeps another owner.
  const other = await person(workspaceId, "owner");
  await db.insert(memberTeamMembers).values({
    id: crypto.randomUUID(),
    workspaceId,
    role: "manager",
    teamId,
    userId: other,
  });
  await db
    .delete(memberTeamMembers)
    .where(eq(memberTeamMembers.userId, adminId));
  await db.delete(agentAdmins).where(eq(agentAdmins.userId, adminId));
  await db
    .delete(memberships)
    .where(
      and(
        eq(memberships.workspaceId, workspaceId),
        eq(memberships.userId, adminId),
      ),
    );
  expect(await press({ userId: adminId, role: "owner" })).toEqual({
    result: "refused",
  });
  expect(await updates()).toEqual([]);
  // Read back as the other owner.
  expect(await policy(other)).not.toBe("blocked");
}, 60_000);
