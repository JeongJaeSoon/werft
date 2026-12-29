import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  agentCardRequestSchema,
  type PermissionPolicySnapshot,
} from "@werft-ai/contracts";
import {
  callerFor,
  createAuthorizationPolicy,
  createPermissionService,
  emptyPermissionPolicy,
  permissionEffect,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  type CommitNotice,
  sendNoticesAfterCommit,
} from "../commit-notices.ts";
import { createPostgresAgentStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  memberships,
  memberTeamMembers,
  memberTeams,
  receipts,
  users,
  workspacePermissionPolicies,
  workspaces,
} from "../schema.ts";
import { insertInstallationManager } from "../testing/installation-manager.ts";
import { acting } from "../testing/people.ts";
import { queuedSession } from "../testing/sessions.ts";
import { fixtureRelease } from "../testing/spec-pins.ts";
import { createPostgresTeamStore } from "./member-teams.ts";
import { createPostgresPermissionStore } from "./permission-store.ts";
import { turnSubmitter } from "./turn-submission.ts";

const id = () => crypto.randomUUID();
const workspaceId = id(),
  managerId = id(),
  userId = id(),
  teamId = id(),
  otherId = id();
const manager = callerFor(
  {
    kind: "user",
    id: managerId,
    workspace_id: workspaceId,
    role: "owner",
    scopes: [],
  },
  { kind: "web" },
  id(),
);
const draft: PermissionPolicySnapshot = {
  revision: 0,
  policy: {
    ...emptyPermissionPolicy(workspaceId),
    assignments: [
      {
        target: { kind: "user", id: userId },
        roles: [],
        permissions: [{ action: "session.submit", effect: "deny" }],
      },
      {
        target: { kind: "team", id: teamId },
        roles: [],
        permissions: [{ action: "audit_log.read", effect: "allow" }],
      },
    ],
  },
};

let client: PGlite;
let db: Database;
let store: ReturnType<typeof createPostgresPermissionStore>;
let service: ReturnType<typeof createPermissionService>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  store = createPostgresPermissionStore(db);
  service = createPermissionService({
    store,
    authorization: createAuthorizationPolicy(),
  });
  await db.insert(workspaces).values(
    [workspaceId, otherId].map((id) => ({
      id,
      name: "Test",
      slug: `w-${id}`,
    })),
  );
  await insertInstallationManager(db, workspaceId, managerId);
  await db.insert(users).values({
    id: userId,
    email: "member@example.invalid",
    displayName: "Member",
  });
  await db.insert(memberships).values({ userId, workspaceId, role: "member" });
  await db
    .insert(memberTeams)
    .values({ workspaceId, id: teamId, name: "Auditors" });
  await db
    .insert(memberTeamMembers)
    .values({ workspaceId, role: "manager", teamId, userId, id: id() });
}, 60000);

afterEach(async () => {
  await client.close();
});

test("the first revision preserves memberships, records one change and refuses a stale editor", async () => {
  const before = await db.select().from(memberships);
  expect(await service.get(manager)).toMatchObject({
    revision: 0,
    policy: emptyPermissionPolicy(workspaceId),
  });
  expect(await store.sources(workspaceId, userId)).toEqual([]);
  const saved = await service.replace(manager, draft);
  expect(saved).toEqual({ ...draft, revision: 1 });
  expect(await service.replace(manager, saved)).toEqual(saved);
  await expect(service.replace(manager, draft)).rejects.toMatchObject({
    code: "REVISION_CONFLICT",
  });
  expect(await db.select().from(memberships)).toEqual(before);
  expect(await db.select().from(workspacePermissionPolicies)).toHaveLength(1);
  expect(await db.select().from(receipts)).toMatchObject([
    {
      operation: "set_workspace_permissions",
      result: { revision: 1, previous_revision: 0 },
    },
  ]);
  const cleared = await service.replace(manager, {
    revision: 1,
    policy: emptyPermissionPolicy(workspaceId),
  });
  expect(cleared.revision).toBe(2);
  expect(await store.sources(workspaceId, userId)).toEqual([]);
  expect(await db.select().from(workspacePermissionPolicies)).toHaveLength(2);
});

test("a save is refused once the people of a team the reviewer was shown are others", async () => {
  const shown = async () =>
    (await service.get(manager)).teams.map((team) => ({
      team_id: team.id,
      member_ids: team.member_ids ?? [],
    }));
  const before = await shown();
  expect(before).toEqual([{ team_id: teamId, member_ids: [userId] }]);
  await db
    .insert(memberTeamMembers)
    .values({ workspaceId, teamId, userId: managerId, id: id() });
  const stale = [
    before,
    // As many people, though not the same ones.
    [{ team_id: teamId, member_ids: [userId, otherId] }],
    [{ team_id: id(), member_ids: [] }],
  ];
  for (const shown_teams of stale) {
    await expect(
      service.replace(manager, { ...draft, shown_teams }),
    ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
  }
  expect(await db.select().from(workspacePermissionPolicies)).toEqual([]);
  expect(
    await service.replace(manager, { ...draft, shown_teams: await shown() }),
  ).toEqual({ ...draft, revision: 1 });
});

test("the people shown of a team are its active ones, and a team that is gone or another workspace's matches none", async () => {
  const far = id(),
    gone = id();
  await db.insert(memberTeams).values([
    { workspaceId, id: gone, name: "Gone", archivedAt: new Date() },
    { workspaceId: otherId, id: far, name: "Far" },
  ]);
  for (const team_id of [gone, far]) {
    await expect(
      service.replace(manager, {
        ...draft,
        shown_teams: [{ team_id, member_ids: [] }],
      }),
    ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
  }
  const people = async () => (await service.get(manager)).teams[0]?.member_ids;
  const off = { disabledAt: new Date() },
    on = { disabledAt: null };
  const [membership, person, place] = [
    eq(memberships.userId, userId),
    eq(users.id, userId),
    eq(memberTeamMembers.userId, userId),
  ];
  expect(await people()).toEqual([userId]);
  await db.update(memberships).set(off).where(membership);
  expect(await people()).toEqual([]);
  await db.update(memberships).set(on).where(membership);
  await db.update(users).set(off).where(person);
  expect(await people()).toEqual([]);
  await db.update(users).set(on).where(person);
  await db
    .update(memberTeamMembers)
    .set({ removedAt: new Date() })
    .where(place);
  expect(await people()).toEqual([]);
});

test("only the current primary owner can reach the audit justification check", async () => {
  const admin = id();
  await insertInstallationManager(db, workspaceId, admin);
  await db
    .update(workspaces)
    .set({ primaryOwnerUserId: managerId })
    .where(eq(workspaces.id, workspaceId));
  const directory = await service.get(manager);
  expect(directory.users.find((u) => u.id === managerId)?.primary_owner).toBe(
    true,
  );
  expect(
    directory.matrix.find((row) => row.action === "session.audit_read")
      ?.primary_owner,
  ).toBe(true);
  const audit = async (userId: string) =>
    (await service.effective(manager, userId)).permissions.find(
      (p) => p.action === "session.audit_read",
    )?.result;
  expect(await audit(managerId)).toBe("conditional");
  expect(await audit(admin)).toBe("unset");
});

test("the directory gives an owner their own workspace's people alone", async () => {
  await insertInstallationManager(db, otherId, id());
  expect((await service.get(manager)).users.map((u) => u.email).sort()).toEqual(
    [`${managerId}@example.invalid`, "member@example.invalid"].sort(),
  );
});

test("the directory names the inactive people and teams the policy assigns, and no others", async () => {
  await service.replace(manager, draft);
  // Disabled or archived, but assigned nothing, and one of another workspace.
  const stray = id();
  await db.insert(users).values({
    id: stray,
    email: "stray@example.invalid",
    displayName: "Stray",
  });
  await db
    .insert(memberships)
    .values({ userId: stray, workspaceId, role: "member" });
  await db.insert(memberTeams).values([
    { workspaceId, id: id(), name: "Stray", archivedAt: new Date() },
    { workspaceId: otherId, id: id(), name: "Far", archivedAt: new Date() },
  ]);
  const inactive = async () => (await service.get(manager)).inactive_targets;
  expect(await inactive()).toEqual([]);
  expect(
    (await service.get(manager)).users.find((u) => u.id === userId)?.email,
  ).toBe("member@example.invalid");

  await db
    .update(memberships)
    .set({ disabledAt: new Date() })
    .where(inArray(memberships.userId, [userId, stray]));
  await db
    .update(memberTeams)
    .set({ archivedAt: new Date() })
    .where(eq(memberTeams.id, teamId));
  expect(await inactive()).toEqual([
    {
      target: { kind: "user", id: userId },
      name: "Member",
      email: "member@example.invalid",
    },
    { target: { kind: "team", id: teamId }, name: "Auditors" },
  ]);
  expect((await service.get(manager)).users.map((u) => u.id)).toEqual([
    managerId,
  ]);
});

test("a member's denial outlives other saves while they are disabled, and applies again once they are back", async () => {
  await service.replace(manager, draft);
  const disable = (disabledAt: Date | null) =>
    db
      .update(memberships)
      .set({ disabledAt })
      .where(eq(memberships.userId, userId));
  await disable(new Date());
  const [theirs, teams] = draft.policy.assignments;
  if (!theirs || !teams) throw new Error("no fixture assignments");
  // An edit of something else, the removal of the denial, and its undo.
  for (const [revision, assignments] of [
    [1, [theirs]],
    [2, []],
    [3, [theirs]],
  ] as const) {
    const policy = { ...draft.policy, assignments: [...assignments] };
    await service.preview(manager, { revision, document: policy });
    expect(await service.replace(manager, { revision, policy })).toEqual({
      revision: revision + 1,
      policy,
    });
  }
  await disable(null);
  expect(await store.sources(workspaceId, userId)).toMatchObject([
    { action: "session.submit", effect: "deny" },
  ]);
});

test("a denial naming whoever is the primary owner now does not apply, though no other bar is lifted, and applies again once another is", async () => {
  const next = id();
  await insertInstallationManager(db, workspaceId, next);
  const denied = {
    ...draft.policy,
    assignments: [managerId, next].map((who) => ({
      target: { kind: "user" as const, id: who },
      roles: [],
      permissions: [{ action: "session.submit", effect: "deny" } as const],
    })),
  };
  // Written past the store, which refuses to add the owner's.
  await db
    .insert(workspacePermissionPolicies)
    .values({ workspaceId, revision: 1, policy: denied, changedBy: managerId });
  const effects = async () =>
    Promise.all(
      [managerId, next].map(async (who) => {
        const { permissions } = await service.effective(manager, who);
        const judged = (await store.sources(workspaceId, who)).length;
        const shown = permissions.find((p) => p.action === "session.submit");
        const kept = shown?.not_applied?.map((source) => source.effect) ?? [];
        return [judged, shown?.result, ...kept.map((e) => `(${e})`)].join(" ");
      }),
    );
  const own = (who: string) =>
    db
      .update(workspaces)
      .set({ primaryOwnerUserId: who })
      .where(eq(workspaces.id, workspaceId));
  const bound = "1 deny";
  const free = "0 conditional (deny)";
  expect(await effects()).toEqual([bound, bound]);
  await own(managerId);
  expect(await effects()).toEqual([free, bound]);

  const start = async () =>
    queuedSession(db, {
      principal: manager,
      agentReleaseId: await fixtureRelease(db, workspaceId),
    });
  await start();
  await db
    .update(workspaces)
    .set({ settings: { kill_switch: true } })
    .where(eq(workspaces.id, workspaceId));
  await expect(start()).rejects.toThrow("not_runnable");

  await own(next);
  expect(await effects()).toEqual([bound, free]);
  // Both denials are still stored, and are no bar to the next save.
  const other = {
    ...denied,
    roles: [{ id: id(), name: "Later", permissions: [] }],
  };
  expect(
    (await service.replace(manager, { revision: 1, policy: other })).policy,
  ).toEqual(other);
  await expect(
    service.replace(manager, {
      revision: 2,
      policy: {
        ...other,
        assignments: denied.assignments.map((entry) => ({
          ...entry,
          permissions: [
            ...entry.permissions,
            { action: "agent.create", effect: "deny" },
          ],
        })),
      },
    }),
  ).rejects.toMatchObject({ details: { reason_code: "primary_owner_denied" } });
});

test("a manager denied agent creation between authorization and insert cannot take ownership", async () => {
  await service.replace(manager, {
    revision: 0,
    policy: {
      ...emptyPermissionPolicy(workspaceId),
      assignments: [
        {
          target: { kind: "user", id: managerId },
          roles: [],
          permissions: [{ action: "agent.create", effect: "deny" }],
        },
      ],
    },
  });
  const result = await createPostgresAgentStore(db).create({
    principal: manager,
    workspaceId,
    createdBy: managerId,
    slug: "late",
    name: "Late",
    managingTeam: { id: teamId },
    card: agentCardRequestSchema.parse({
      role: "Test",
      instructions: "Test",
      model: "claude-sonnet-5",
      capabilities: { tools: [], mcp: null, forbidden: [] },
    }),
    contentSha256: "a".repeat(64),
  });
  expect(result.outcome).toBe("actor_inactive");
  expect(await db.select().from(schema.agents)).toHaveLength(0);
});

test("removing a team member notifies only their workspace and revokes inherited access", async () => {
  await service.replace(manager, draft);
  expect(
    (await store.sources(workspaceId, userId)).map((s) => s.action),
  ).toEqual(["session.submit", "audit_log.read"]);
  expect(await store.sources(otherId, userId)).toEqual([]);
  const notices: CommitNotice[] = [];
  sendNoticesAfterCommit(db, { send: (batch) => notices.push(...batch) });
  const teams = createPostgresTeamStore(db);
  const remove = () =>
    teams.removeMember({
      actor: acting(manager),
      teamId,
      userId,
      receiptId: id(),
    });
  expect((await remove()).outcome).toBe("removed");
  expect((await remove()).outcome).toBe("unchanged");
  expect(notices).toEqual([["session_events", `permissions:${workspaceId}`]]);
  expect(
    (await store.sources(workspaceId, userId)).map((s) => s.action),
  ).toEqual(["session.submit"]);
  await db
    .update(users)
    .set({ disabledAt: new Date() })
    .where(eq(users.id, userId));
  expect(await store.sources(workspaceId, userId)).toEqual([]);
  expect((await service.get(manager)).users.map((u) => u.id)).toEqual([
    managerId,
  ]);
});

test("a role given to a team is anyone's who joins it from the next decision, and no longer theirs once they leave", async () => {
  const role = {
    id: id(),
    name: "On call",
    permissions: [
      { action: "audit_log.read" as const, effect: "allow" as const },
      { action: "agent.create" as const, effect: "deny" as const },
      { action: "session.submit" as const, effect: "deny" as const },
      { action: "session.control" as const, effect: "deny" as const },
    ],
  };
  const newcomer = id();
  await db.insert(users).values({
    id: newcomer,
    email: "newcomer@example.invalid",
    displayName: "Newcomer",
  });
  await db
    .insert(memberships)
    .values({ userId: newcomer, workspaceId, role: "member" });
  await service.replace(manager, {
    revision: 0,
    policy: {
      ...emptyPermissionPolicy(workspaceId),
      roles: [role],
      assignments: [
        {
          target: { kind: "team", id: teamId },
          roles: [role.id],
          permissions: [],
        },
      ],
    },
  });
  const effects = async () => {
    const sources = await store.sources(workspaceId, newcomer);
    return role.permissions.map(({ action }) =>
      permissionEffect(action, sources),
    );
  };
  const none = [null, null, null, null];
  expect(await effects()).toEqual(none);
  const teams = createPostgresTeamStore(db);
  const of = { actor: acting(manager), teamId, userId: newcomer };
  await teams.addMember({ ...of, receiptId: id() });
  expect(await effects()).toEqual(["allow", "deny", "deny", "deny"]);
  await teams.removeMember({ ...of, receiptId: id() });
  expect(await effects()).toEqual(none);
});

test("a continuation with only carried_from rechecks its requester without masking invalid credentials", async () => {
  const submitter = (auth: unknown) =>
    turnSubmitter(db, workspaceId, userId, null, auth);
  const carried = { carried_from: { turn: "1", reason: "continuation" } };
  expect(await submitter(carried)).toMatchObject({ userId });
  expect(await submitter({ ...carried, method: "personal_key" })).toBeNull();
  expect(await submitter({ carried_from: {} })).toBeNull();

  await service.replace(manager, draft);
  expect(await submitter(carried)).toBeNull();
});

test("targets and the editor must still be active in the same workspace when committing a preview", async () => {
  await service.preview(manager, { revision: 0, document: draft.policy });
  const foreign = id();
  await insertInstallationManager(db, otherId, foreign);
  const edited = structuredClone(draft);
  for (const { target } of edited.policy.assignments) {
    if (target.kind === "user") target.id = foreign;
  }
  await expect(service.replace(manager, edited)).rejects.toMatchObject({
    code: "BAD_REQUEST",
  });
  await db
    .update(memberTeams)
    .set({ archivedAt: new Date() })
    .where(eq(memberTeams.id, teamId));
  await expect(service.replace(manager, draft)).rejects.toMatchObject({
    code: "BAD_REQUEST",
  });
  await insertInstallationManager(db, workspaceId, id());
  await db
    .update(memberships)
    .set({ role: "member" })
    .where(eq(memberships.userId, managerId));
  await expect(
    service.replace(manager, {
      revision: 0,
      policy: emptyPermissionPolicy(workspaceId),
    }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(await db.select().from(workspacePermissionPolicies)).toEqual([]);
  expect(await db.select().from(receipts)).toEqual([]);
});
