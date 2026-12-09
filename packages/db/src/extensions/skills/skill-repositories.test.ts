import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type SkillRepositoryId,
  scopesForRole,
  skillRepositoryGenerationSchema,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  callerFor,
  EXTENSION_MANAGER_ROLES,
  type SkillListingEntry,
  type SkillRepositoryStore,
  sourceNamesFor,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../../schema.ts";
import {
  extensionBundles,
  memberships,
  receipts,
  skillGitSources,
  skillRepositories,
  skillRepositorySkills,
  users,
  workspaces,
} from "../../schema.ts";
import { receiptFromRow } from "../../sessions/postgres-unit-of-work.ts";
import { createPostgresSkillRepositoryStore } from "./skill-repositories.ts";

// One connection: what two replicas do to each other's locks is in
// apps/control-host's skill-repositories.integration.test.ts.

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const AT = new Date("2026-11-28T00:00:00.000Z");
const URL = "https://github.com/anthropics/skills";

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let store: SkillRepositoryStore;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  store = createPostgresSkillRepositoryStore(db);
});

afterEach(async () => {
  await client.close();
});

async function workspace() {
  const workspaceId = randomUUID();
  const slug = `ws-${workspaceId.slice(0, 8)}`;
  await db.insert(workspaces).values({ id: workspaceId, slug, name: slug });
  const connectionId = randomUUID();
  await client.query(
    `INSERT INTO github_apps (id, workspace_id, role, app_id, slug, name, html_url, api_base)
     VALUES ($1, $2, 'author', 54, 's', 'n', 'https://github.com/apps/s', 'https://api.github.com')`,
    [connectionId, workspaceId],
  );
  return { workspaceId, connectionId };
}

async function person(workspaceId: string, role: WorkspaceRole) {
  const userId = randomUUID();
  await db.insert(users).values({
    id: userId,
    email: `${role}-${userId}@example.invalid`,
    displayName: role,
  });
  await db.insert(memberships).values({ workspaceId, userId, role });
  return {
    userId,
    caller: callerFor(
      {
        kind: "user",
        id: userId,
        workspace_id: workspaceId,
        role,
        scopes: [...scopesForRole(role)],
      },
      { kind: "web" },
      randomUUID(),
    ),
  };
}

const entry = (
  path: string,
  over: Partial<SkillListingEntry> = {},
): SkillListingEntry => ({
  path,
  name: path.split("/").at(-1) ?? null,
  description: `What ${path} does.`,
  license: null,
  treeSha: "c".repeat(40),
  fileCount: 2,
  totalBytes: 120,
  hasScripts: false,
  issues: [],
  ...over,
});

/** A workspace with an owner, and a registration of GitHub repository 7 in it. */
async function registered(
  entries: SkillListingEntry[] = [entry("skills/pdf")],
  repositoryId = 7,
) {
  const { workspaceId, connectionId } = await workspace();
  const owner = await person(workspaceId, "admin");
  const register = (
    over: Partial<Parameters<SkillRepositoryStore["register"]>[0]> = {},
  ) =>
    store.register({
      workspaceId,
      id: randomUUID(),
      receiptId: randomUUID(),
      principal: owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
      url: URL,
      github: { repositoryId, repository: "anthropics/skills", ownerId: 70 },
      sourceNames: sourceNamesFor(
        over.github?.repository ?? "anthropics/skills",
      ),
      ref: "main",
      connectionId,
      installationId: 40,
      access: "public",
      read: {
        discovery: "folders" as const,
        plugins: [],
        commit: COMMIT_A,
        license: "Apache-2.0",
        entries,
      },
      at: AT,
      ...over,
    });
  const first = await register();
  if (first.outcome !== "registered") throw new Error(first.outcome);
  const managed = (id = first.repository.id) => ({
    workspaceId,
    id,
    receiptId: randomUUID(),
    principal: owner.caller,
    managerRoles: EXTENSION_MANAGER_ROLES,
  });
  return {
    workspaceId,
    connectionId,
    owner,
    register,
    managed,
    id: first.repository.id,
    first,
  };
}

const receiptsOf = async (workspaceId: string) =>
  (
    await db
      .select()
      .from(receipts)
      .where(eq(receipts.ownerId, workspaceId))
      .orderBy(receipts.createdAt)
  ).map(receiptFromRow);

describe("registering", () => {
  test("writes the repository, its listing and a receipt the strict reader reads", async () => {
    const { workspaceId, connectionId, owner, id, first } = await registered([
      entry("skills/pdf", { license: "MIT", hasScripts: true }),
      entry("skills/broken", {
        name: null,
        description: null,
        issues: [{ path: "SKILL.md", code: "bad_frontmatter", message: "no" }],
      }),
    ]);
    expect(first.repository).toEqual({
      workspaceId,
      id,
      repositoryId: 7,
      repository: "anthropics/skills",
      sourceName: "skills",
      ref: "main",
      access: "public",
      connectionId,
      installationId: 40,
      ownerId: 70,
      license: "Apache-2.0",
      generation: 1,
      lastCommit: COMMIT_A,
      lastSync: {
        at: AT,
        trigger: { kind: "register", userId: owner.userId },
        commit: COMMIT_A,
        result: "listed",
        issues: [],
      },
      checking: false,
      listing: { discovery: "folders", plugins: [] },
      skillCount: 2,
      createdBy: owner.userId,
      createdAt: expect.any(Date),
      removedBy: null,
      removedAt: null,
    });
    expect(await store.find(workspaceId, id)).toEqual(first.repository);
    expect(await store.list(workspaceId)).toEqual([first.repository]);
    expect(await store.skills(workspaceId, id)).toEqual([
      {
        ...entry("skills/broken", {
          name: null,
          description: null,
          issues: [
            { path: "SKILL.md", code: "bad_frontmatter", message: "no" },
          ],
        }),
        id: expect.any(String),
        present: true,
        enabled: false,
        grantId: null,
        skillName: null,
        fullName: null,
        currentVersionId: null,
        lastCheck: null,
        passedTreeSha: null,
        pendingVersion: null,
        nameOwner: null,
        nameShared: false,
      },
      {
        ...entry("skills/pdf", { license: "MIT", hasScripts: true }),
        id: expect.any(String),
        present: true,
        enabled: false,
        grantId: null,
        skillName: null,
        fullName: "skills:pdf",
        currentVersionId: null,
        lastCheck: null,
        passedTreeSha: null,
        pendingVersion: null,
        nameOwner: null,
        nameShared: false,
      },
    ]);
    expect(await receiptsOf(workspaceId)).toMatchObject([
      {
        id: first.receiptId,
        operation: "register_skill_repository",
        status: "succeeded",
        target_ref: {
          resource: { kind: "workspace", id: workspaceId },
          workspace_id: workspaceId,
        },
        result: {
          action: "register",
          skill_repository_id: id,
          url: URL,
          repository_id: 7,
          repository: "anthropics/skills",
          owner_id: 70,
          ref: "main",
          commit: COMMIT_A,
          license: "Apache-2.0",
          generation: 1,
          skills: 2,
        },
      },
    ]);
  });

  test("a repository the workspace already follows is not written again", async () => {
    const { workspaceId, register, id } = await registered();
    const again = await register({ ref: "other" });
    expect(again).toMatchObject({
      outcome: "already_registered",
      repository: { id, ref: "main", generation: 1 },
    });
    expect(await receiptsOf(workspaceId)).toHaveLength(1);
    expect(await store.list(workspaceId)).toHaveLength(1);
  });

  test("two workspaces follow the same GitHub repository, each in its own row", async () => {
    const one = await registered();
    const two = await registered();
    expect(one.id).not.toBe(two.id);
    expect(await store.find(two.workspaceId, one.id)).toBeNull();
    expect(await store.skills(two.workspaceId, one.id)).toEqual([]);
    expect((await store.remove(two.managed(one.id))).outcome).toBe("not_found");
  });

  test("only a live owner or admin writes", async () => {
    const { workspaceId, owner, register, managed, id } = await registered();
    const member = await person(workspaceId, "member");
    const admin = await person(workspaceId, "admin");
    const outsider = await person((await workspace()).workspaceId, "admin");
    for (const [principal, outcome] of [
      [member.caller, "outranked"],
      [outsider.caller, "actor_inactive"],
    ] as const) {
      expect(
        await register({
          principal,
          github: { repositoryId: 8, repository: "a/b", ownerId: 1 },
        }),
      ).toEqual({ outcome });
      expect(await store.remove({ ...managed(), principal })).toEqual({
        outcome,
      });
      expect(
        await store.setRef({
          ...managed(),
          principal,
          ref: "v2",
          generation: 1,
        }),
      ).toEqual({ outcome });
    }
    expect(
      (
        await store.setRef({
          ...managed(),
          principal: admin.caller,
          ref: "v2",
          generation: 1,
        })
      ).outcome,
    ).toBe("updated");
    await db
      .update(memberships)
      .set({ disabledAt: new Date() })
      .where(eq(memberships.userId, owner.userId));
    expect(await store.remove(managed())).toEqual({
      outcome: "actor_inactive",
    });
    expect((await store.find(workspaceId, id))?.removedAt).toBeNull();
  });
});

describe("removing and restoring", () => {
  test("a removal marks the row under a new generation and keeps its skills", async () => {
    const { workspaceId, owner, managed, id } = await registered();
    const removed = await store.remove(managed());
    expect(removed).toMatchObject({
      outcome: "removed",
      repository: {
        id,
        generation: 2,
        removedBy: owner.userId,
        removedAt: expect.any(Date),
        skillCount: 1,
      },
    });
    expect(await store.remove(managed())).toMatchObject({
      outcome: "unchanged",
      repository: { generation: 2 },
    });
    expect(await store.skills(workspaceId, id)).toHaveLength(1);
    expect((await receiptsOf(workspaceId)).at(-1)).toMatchObject({
      operation: "remove_skill_repository",
      result: {
        skill_repository_id: id,
        repository_id: 7,
        repository: "anthropics/skills",
        generation: 2,
        skills: 1,
      },
    });
    expect(await receiptsOf(workspaceId)).toHaveLength(2);
  });

  test("registering a removed repository brings the same row back, switches off, at what was read now", async () => {
    const { workspaceId, connectionId, register, managed, id } =
      await registered([entry("skills/pdf"), entry("skills/gone")]);
    const [pdf] = await db
      .select()
      .from(skillRepositorySkills)
      .where(eq(skillRepositorySkills.path, "skills/pdf"));
    await db
      .update(skillRepositorySkills)
      .set({ enabled: true, enableGrantId: randomUUID() })
      .where(eq(skillRepositorySkills.path, "skills/pdf"));
    // A lease a listing held when the repository was removed.
    await store.begin(
      workspaceId,
      id,
      { kind: "manual", userId: null },
      60_000,
    );
    await store.remove(managed());

    const restored = await register({
      ref: "v2",
      installationId: 41,
      github: { repositoryId: 7, repository: "anthropic/skills", ownerId: 71 },
      read: {
        discovery: "folders" as const,
        plugins: [],
        commit: COMMIT_B,
        license: null,
        entries: [entry("skills/pdf"), entry("skills/docx")],
      },
    });
    expect(restored).toMatchObject({
      outcome: "restored",
      repository: {
        id,
        connectionId,
        repository: "anthropic/skills",
        ref: "v2",
        installationId: 41,
        ownerId: 71,
        license: null,
        generation: 3,
        lastCommit: COMMIT_B,
        removedAt: null,
        removedBy: null,
        skillCount: 2,
      },
    });
    expect(
      (await store.skills(workspaceId, id)).map((skill) => [
        skill.path,
        skill.present,
        skill.enabled,
      ]),
    ).toEqual([
      ["skills/docx", true, false],
      ["skills/gone", false, false],
      ["skills/pdf", true, false],
    ]);
    const [after] = await db
      .select()
      .from(skillRepositorySkills)
      .where(eq(skillRepositorySkills.path, "skills/pdf"));
    expect(after).toMatchObject({ id: pdf?.id, enableGrantId: null });
    // The old lease is gone with the removal.
    expect(
      (
        await store.begin(
          workspaceId,
          id,
          { kind: "manual", userId: null },
          60_000,
        )
      ).outcome,
    ).toBe("started");
    expect((await receiptsOf(workspaceId)).at(-1)).toMatchObject({
      operation: "register_skill_repository",
      result: {
        action: "restore",
        skill_repository_id: id,
        ref: "v2",
        commit: COMMIT_B,
        owner_id: 71,
        license: null,
        generation: 3,
      },
    });
  });
});

describe("how a listing found its directories", () => {
  const manual = { kind: "manual", userId: null } as const;

  test("is kept beside the last sync, carried by a sync that read none, and unknown once a host from before it wrote the sync", async () => {
    const { workspaceId, id, first } = await registered();
    expect(first.repository.listing).toEqual({
      discovery: "folders",
      plugins: [],
    });
    const plugins = [
      { name: "document-skills", external: false, paths: ["skills/pdf"] },
      { name: "elsewhere", external: true, paths: [] },
    ];
    const sync = (result: "listed" | "rejected") => ({
      at: AT,
      trigger: manual,
      commit: COMMIT_B,
      result,
      issues:
        result === "listed"
          ? []
          : [{ path: "", code: "marketplace_invalid", message: "no" }],
    });
    const recorded = async (
      result: "listed" | "rejected",
      read: Parameters<SkillRepositoryStore["record"]>[0]["read"],
    ) => {
      const begun = await store.begin(workspaceId, id, manual, 60_000);
      if (begun.outcome !== "started") throw new Error(begun.outcome);
      const lease = begun.token;
      expect(
        await store.record({
          workspaceId,
          id,
          token: lease,
          generation: 1,
          sync: sync(result),
          read,
        }),
      ).toBe(true);
      await store.finish(workspaceId, id, 60_000, lease);
      return (await store.find(workspaceId, id))?.listing;
    };
    const marketplace = {
      discovery: "marketplace" as const,
      plugins,
      commit: COMMIT_B,
      license: null,
      entries: [entry("skills/pdf")],
    };
    expect(await recorded("listed", marketplace)).toEqual({
      discovery: "marketplace",
      plugins,
    });
    expect(await recorded("rejected", null)).toEqual({
      discovery: "marketplace",
      plugins,
    });
    // A host from before `listing` writes the sync without it.
    await db
      .update(skillRepositories)
      .set({ lastSync: sql`${skillRepositories.lastSync} - 'listing'` })
      .where(eq(skillRepositories.id, id));
    const found = await store.find(workspaceId, id);
    expect(found?.listing).toBeNull();
    expect(found?.lastSync?.result).toBe("rejected");
    expect(await recorded("rejected", null)).toBeNull();
    // One this host does not read is unknown too.
    await db
      .update(skillRepositories)
      .set({
        lastSync: sql`jsonb_set(${skillRepositories.lastSync}, '{listing}', '{"discovery":"registry","plugins":[]}')`,
      })
      .where(eq(skillRepositories.id, id));
    expect((await store.find(workspaceId, id))?.listing).toBeNull();
  });
});

describe("the ref", () => {
  test("a change raises the generation and records both refs; the same ref changes nothing", async () => {
    const { workspaceId, managed, id } = await registered();
    const at = (generation: number) => ({ ...managed(), generation });
    expect(await store.setRef({ ...at(1), ref: "main" })).toMatchObject({
      outcome: "unchanged",
      repository: { generation: 1 },
    });
    expect(await store.setRef({ ...at(1), ref: "v2" })).toMatchObject({
      outcome: "updated",
      repository: { id, ref: "v2", generation: 2, lastCommit: COMMIT_A },
    });
    // A ref checked against the row as it was before that change.
    expect(await store.setRef({ ...at(1), ref: "v3" })).toEqual({
      outcome: "changed",
    });
    expect(await store.find(workspaceId, id)).toMatchObject({
      ref: "v2",
      generation: 2,
    });
    expect(await receiptsOf(workspaceId)).toMatchObject([
      { operation: "register_skill_repository" },
      {
        operation: "update_skill_repository_ref",
        result: {
          skill_repository_id: id,
          repository_id: 7,
          from: "main",
          to: "v2",
          generation: 2,
        },
      },
    ]);
    await store.remove(managed());
    expect(await store.setRef({ ...at(3), ref: "v3" })).toEqual({
      outcome: "not_found",
    });
  });
});

describe("reading through the App's installation", () => {
  test("a registration through an installation keeps that access, and the table takes it", async () => {
    const { register } = await registered([entry("skills/pdf")], 8);
    const through = await register({
      github: {
        repositoryId: 9,
        repository: "acme/private-skills",
        ownerId: 71,
      },
      access: "installation",
      installationId: 60,
    });
    if (through.outcome !== "registered") throw new Error(through.outcome);
    expect(through.repository).toMatchObject({
      access: "installation",
      installationId: 60,
    });
  });

  test("a public repository moves to an installation once, under the generation it was read at, with a receipt", async () => {
    const { workspaceId, connectionId, managed, id } = await registered();
    const at = (generation: number) => ({
      ...managed(),
      generation,
      connectionId,
      installationId: 60,
    });
    expect(
      await store.setAccess({
        ...at(1),
        ifMatch: skillRepositoryGenerationSchema.parse(2),
      }),
    ).toEqual({ outcome: "mismatch", current: 1 });
    expect(await store.setAccess(at(2))).toEqual({ outcome: "changed" });
    expect(await store.setAccess(at(1))).toMatchObject({
      outcome: "updated",
      repository: {
        id,
        access: "installation",
        installationId: 60,
        generation: 2,
      },
    });
    expect(await store.setAccess(at(2))).toMatchObject({
      outcome: "unchanged",
      repository: { access: "installation", generation: 2 },
    });
    expect((await receiptsOf(workspaceId)).at(-1)).toMatchObject({
      operation: "update_skill_repository_access",
      result: {
        skill_repository_id: id,
        repository_id: 7,
        from: "public",
        to: "installation",
        installation_id: 60,
        generation: 2,
      },
    });
    await store.remove(managed());
    expect(await store.setAccess(at(3))).toEqual({ outcome: "not_found" });
  });

  test("a check holding the lease moves an installation repository to the App's new installation; nothing else does", async () => {
    const manual = { kind: "manual", userId: null } as const;
    const { workspaceId, connectionId, managed, id } = await registered();
    const begun = await store.begin(workspaceId, id, manual, 60_000);
    if (begun.outcome !== "started") throw new Error(begun.outcome);
    const move = (generation: number, token = begun.token) =>
      store.moveInstallation({
        workspaceId,
        id,
        token,
        generation,
        installationId: 61,
      });
    // Read as public, it has no installation of its own to follow.
    expect(await move(1)).toBeNull();
    await store.setAccess({
      ...managed(),
      generation: 1,
      connectionId,
      installationId: 60,
    });
    expect(await move(1)).toBeNull();
    expect(await move(2, randomUUID())).toBeNull();
    expect(await move(2)).toMatchObject({
      access: "installation",
      installationId: 61,
      generation: 3,
    });
    expect(await store.find(workspaceId, id)).toMatchObject({
      installationId: 61,
      generation: 3,
    });
  });

  /** A skill approved from the repository has a source row that moves with it. */
  async function withSourceRow() {
    const setup = await registered();
    await db.insert(skillGitSources).values({
      workspaceId: setup.workspaceId,
      name: "skills:pdf",
      connectionId: setup.connectionId,
      installationId: 40,
      access: "public",
      repositoryId: 7,
      repository: "anthropics/skills",
      path: "skills/pdf",
      ref: "main",
      syncEnabled: false,
      repositorySourceId: setup.id,
      createdBy: setup.owner.userId,
    });
    const sources = async () =>
      (
        await db
          .select({
            access: skillGitSources.access,
            installationId: skillGitSources.installationId,
          })
          .from(skillGitSources)
          .where(eq(skillGitSources.repositorySourceId, setup.id))
      ).map((row) => [row.access, row.installationId]);
    return { ...setup, sources };
  }

  /** The source row refuses a write that points it at this installation. */
  const refuseSourceRowsAt = (installationId: number) =>
    client.exec(`
      CREATE FUNCTION refuse_source_row() RETURNS trigger AS $$
      BEGIN
        IF NEW.installation_id = ${installationId} THEN
          RAISE EXCEPTION 'source row refused';
        END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql;
      CREATE TRIGGER refuse_source_row BEFORE UPDATE ON skill_git_sources
        FOR EACH ROW EXECUTE FUNCTION refuse_source_row();
    `);

  test("a reinstall that cannot move the skills' source rows moves the repository row no further", async () => {
    const manual = { kind: "manual", userId: null } as const;
    const { workspaceId, connectionId, managed, id, sources } =
      await withSourceRow();
    await store.setAccess({
      ...managed(),
      generation: 1,
      connectionId,
      installationId: 60,
    });
    const begun = await store.begin(workspaceId, id, manual, 60_000);
    if (begun.outcome !== "started") throw new Error(begun.outcome);
    expect(await sources()).toEqual([["installation", 60]]);
    await refuseSourceRowsAt(61);
    await expect(
      store.moveInstallation({
        workspaceId,
        id,
        token: begun.token,
        generation: 2,
        installationId: 61,
      }),
    ).rejects.toThrow();
    expect(await store.find(workspaceId, id)).toMatchObject({
      access: "installation",
      installationId: 60,
      generation: 2,
    });
    expect(await sources()).toEqual([["installation", 60]]);
  });

  test("a switch to the installation that cannot move the skills' source rows leaves the repository public, with no receipt", async () => {
    const { workspaceId, connectionId, managed, id, sources } =
      await withSourceRow();
    const before = await receiptsOf(workspaceId);
    await refuseSourceRowsAt(60);
    await expect(
      store.setAccess({
        ...managed(),
        generation: 1,
        connectionId,
        installationId: 60,
      }),
    ).rejects.toThrow();
    expect(await store.find(workspaceId, id)).toMatchObject({
      access: "public",
      installationId: 40,
      generation: 1,
    });
    expect(await sources()).toEqual([["public", 40]]);
    expect(await receiptsOf(workspaceId)).toEqual(before);
  });
});

describe("a repository of another workspace", () => {
  /** Two workspaces, each with an admin; the repository is the first's. */
  async function twoWorkspaces() {
    const mine = await registered();
    const other = await workspace();
    const stranger = await person(other.workspaceId, "admin");
    const asStranger = {
      workspaceId: other.workspaceId,
      id: mine.id,
      receiptId: randomUUID(),
      principal: stranger.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    };
    return { mine, other, asStranger };
  }

  test("is not found by a manager of another workspace, and is left as it was", async () => {
    const { mine, other, asStranger } = await twoWorkspaces();
    const before = await store.find(mine.workspaceId, mine.id);
    const receiptsBefore = await receiptsOf(mine.workspaceId);
    expect(
      await store.setAccess({
        ...asStranger,
        generation: 1,
        connectionId: other.connectionId,
        installationId: 60,
      }),
    ).toEqual({ outcome: "not_found" });
    expect(
      await store.setRef({ ...asStranger, generation: 1, ref: "v2" }),
    ).toEqual({ outcome: "not_found" });
    expect(await store.find(mine.workspaceId, mine.id)).toEqual(before);
    expect(await receiptsOf(mine.workspaceId)).toEqual(receiptsBefore);
    expect(await receiptsOf(other.workspaceId)).toEqual([]);
  });
});

describe("a write sent with the generation it was read at", () => {
  const generation = (n: number) => skillRepositoryGenerationSchema.parse(n);
  const manual = { kind: "manual", userId: null } as const;

  /** Read at generation 1, then removed (2) and registered again (3). */
  async function crossed() {
    const setup = await registered();
    await store.remove(setup.managed());
    const restored = await setup.register();
    if (restored.outcome !== "restored") throw new Error(restored.outcome);
    const [skill] = await store.skills(setup.workspaceId, setup.id);
    if (!skill) throw new Error("no skill listed");
    return { ...setup, skillId: skill.id };
  }

  test("one read before a removal and a restore writes nothing, even where nothing would change", async () => {
    const { workspaceId, id, managed, skillId } = await crossed();
    const before = await receiptsOf(workspaceId);
    const stale = { ...managed(), ifMatch: generation(1) };
    const told = { outcome: "mismatch", current: 3 } as const;
    expect(await store.setSwitch({ ...stale, skillId, enabled: true })).toEqual(
      told,
    );
    expect(
      await store.setSwitch({ ...stale, skillId, enabled: false }),
    ).toEqual(told);
    expect(await store.setRef({ ...stale, ref: "v2", generation: 1 })).toEqual(
      told,
    );
    expect(
      await store.setRef({ ...stale, ref: "main", generation: 1 }),
    ).toEqual(told);
    expect(
      await store.begin(workspaceId, id, manual, 60_000, generation(1)),
    ).toEqual(told);

    expect(await store.find(workspaceId, id)).toMatchObject({
      ref: "main",
      generation: 3,
    });
    expect(
      (await store.skills(workspaceId, id)).map((skill) => skill.enabled),
    ).toEqual([false]);
    expect(await receiptsOf(workspaceId)).toEqual(before);
    // The refused check took no lease.
    expect((await store.begin(workspaceId, id, manual, 60_000)).outcome).toBe(
      "started",
    );
  });

  test("one read at the generation now goes through", async () => {
    const { workspaceId, id, managed, skillId } = await crossed();
    expect(
      await store.setSwitch({
        ...managed(),
        ifMatch: generation(3),
        skillId,
        enabled: true,
      }),
    ).toMatchObject({ outcome: "updated" });
    expect(
      await store.setRef({
        ...managed(),
        ifMatch: generation(3),
        ref: "v2",
        generation: 3,
      }),
    ).toMatchObject({ outcome: "updated", repository: { generation: 4 } });
    // Past the generation, on to what the call itself is about.
    expect(
      (await store.begin(workspaceId, id, manual, 60_000, generation(4)))
        .outcome,
    ).toBe("started");
  });

  test("one sent without a generation is not checked against one", async () => {
    const { workspaceId, id, managed, skillId } = await crossed();
    expect(
      await store.setSwitch({ ...managed(), skillId, enabled: true }),
    ).toMatchObject({ outcome: "updated" });
    expect(
      (await store.skills(workspaceId, id)).map((skill) => skill.enabled),
    ).toEqual([true]);
    expect(
      await store.setRef({ ...managed(), ref: "v2", generation: 3 }),
    ).toMatchObject({ outcome: "updated" });
    expect((await store.begin(workspaceId, id, manual, 60_000)).outcome).toBe(
      "started",
    );
  });

  test("a removed repository answers as removed, whatever the generation", async () => {
    const { workspaceId, id, managed } = await registered();
    const [skill] = await store.skills(workspaceId, id);
    await store.remove(managed());
    const stale = { ...managed(), ifMatch: generation(1) };
    const skillId = skill?.id ?? "";
    expect(await store.setSwitch({ ...stale, skillId, enabled: true })).toEqual(
      { outcome: "removed" },
    );
    expect(await store.setRef({ ...stale, ref: "v2", generation: 1 })).toEqual({
      outcome: "not_found",
    });
    expect(
      await store.begin(workspaceId, id, manual, 60_000, generation(1)),
    ).toEqual({ outcome: "not_found" });
  });
});

describe("a listing's lease and what it may write", () => {
  const manual = { kind: "manual", userId: null } as const;

  test("one listing holds the repository; a trigger that arrives meanwhile runs once more", async () => {
    const { workspaceId, id } = await registered();
    const begun = await store.begin(workspaceId, id, manual, 60_000);
    if (begun.outcome !== "started") throw new Error(begun.outcome);
    expect(
      await store.begin(workspaceId, id, { kind: "ref", userId: "u" }, 60_000),
    ).toEqual({ outcome: "queued" });
    expect(await store.finish(workspaceId, id, 60_000, begun.token)).toEqual({
      kind: "ref",
      userId: "u",
    });
    // Still held for the kept trigger's run.
    expect((await store.begin(workspaceId, id, manual, 60_000)).outcome).toBe(
      "queued",
    );
    expect(await store.finish(workspaceId, id, 60_000, begun.token)).toEqual(
      manual,
    );
    expect(await store.finish(workspaceId, id, 60_000, begun.token)).toBeNull();
    expect(
      await store.finish(workspaceId, id, 60_000, randomUUID()),
    ).toBeNull();
    expect((await store.begin(workspaceId, id, manual, 60_000)).outcome).toBe(
      "started",
    );
  });

  test("the repository reads as checking while a check holds it, the kept trigger's run too, and not once the hold ends or passes", async () => {
    const { workspaceId, id } = await registered();
    const checking = async () => (await store.find(workspaceId, id))?.checking;
    expect(await checking()).toBe(false);
    const begun = await store.begin(workspaceId, id, manual, 60_000);
    if (begun.outcome !== "started") throw new Error(begun.outcome);
    expect(await checking()).toBe(true);
    await store.begin(workspaceId, id, { kind: "ref", userId: "u" }, 60_000);
    await store.finish(workspaceId, id, 60_000, begun.token);
    expect(await checking()).toBe(true);
    await store.finish(workspaceId, id, 60_000, begun.token);
    expect(await checking()).toBe(false);
    // A host that stopped holding it: the hold has passed.
    await store.begin(workspaceId, id, manual, 0);
    expect(await checking()).toBe(false);
  });

  test("a lease that passed is taken over, and its holder then writes nothing", async () => {
    const { workspaceId, id } = await registered();
    const dead = await store.begin(workspaceId, id, manual, 0);
    const next = await store.begin(workspaceId, id, manual, 60_000);
    if (dead.outcome !== "started" || next.outcome !== "started") {
      throw new Error("a passed lease was not taken over");
    }
    const sync = {
      at: AT,
      trigger: manual,
      commit: COMMIT_B,
      result: "listed" as const,
      issues: [],
    };
    const read = {
      discovery: "folders" as const,
      plugins: [],
      commit: COMMIT_B,
      license: null,
      entries: [],
    };
    expect(
      await store.record({
        workspaceId,
        id,
        token: dead.token,
        generation: 1,
        sync,
        read,
      }),
    ).toBe(false);
    expect((await store.find(workspaceId, id))?.lastCommit).toBe(COMMIT_A);
    expect(
      await store.record({
        workspaceId,
        id,
        token: next.token,
        generation: 1,
        sync,
        read,
      }),
    ).toBe(true);
  });

  test("a listing writes over each path's row, marks the rest gone and leaves the switch alone", async () => {
    const { workspaceId, id } = await registered([
      entry("skills/pdf"),
      entry("skills/gone"),
    ]);
    const before = await store.skills(workspaceId, id);
    await db
      .update(skillRepositorySkills)
      .set({ enabled: true, enableGrantId: randomUUID() })
      .where(eq(skillRepositorySkills.path, "skills/pdf"));
    const begun = await store.begin(workspaceId, id, manual, 60_000);
    if (begun.outcome !== "started") throw new Error(begun.outcome);
    const later = new Date("2026-11-29T00:00:00.000Z");
    expect(
      await store.record({
        workspaceId,
        id,
        token: begun.token,
        generation: 1,
        sync: {
          at: later,
          trigger: manual,
          commit: COMMIT_B,
          result: "listed",
          issues: [],
        },
        read: {
          discovery: "folders" as const,
          plugins: [],
          commit: COMMIT_B,
          license: "MIT",
          entries: [
            entry("skills/pdf", {
              description: "New words.",
              treeSha: "d".repeat(40),
              issues: [{ path: "x", code: "denied_path", message: "no" }],
            }),
            entry("skills/docx"),
          ],
        },
      }),
    ).toBe(true);
    expect(await store.find(workspaceId, id)).toMatchObject({
      lastCommit: COMMIT_B,
      license: "MIT",
      generation: 1,
      skillCount: 2,
      lastSync: { at: later, commit: COMMIT_B, result: "listed" },
    });
    const after = await store.skills(workspaceId, id);
    expect(
      after.map((skill) => [skill.path, skill.present, skill.enabled]),
    ).toEqual([
      ["skills/docx", true, false],
      ["skills/gone", false, false],
      ["skills/pdf", true, true],
    ]);
    expect(after[2]).toMatchObject({
      id: before.find((skill) => skill.path === "skills/pdf")?.id,
      description: "New words.",
      treeSha: "d".repeat(40),
      issues: [{ path: "x", code: "denied_path", message: "no" }],
    });
    // A directory that comes back is present again, in its old row.
    await store.record({
      workspaceId,
      id,
      token: begun.token,
      generation: 1,
      sync: {
        at: later,
        trigger: manual,
        commit: COMMIT_A,
        result: "listed",
        issues: [],
      },
      read: {
        discovery: "folders" as const,
        plugins: [],
        commit: COMMIT_A,
        license: null,
        entries: [entry("skills/gone")],
      },
    });
    expect(
      (await store.skills(workspaceId, id)).map((skill) => [
        skill.path,
        skill.present,
        skill.id === before.find((one) => one.path === skill.path)?.id,
      ]),
    ).toEqual([
      ["skills/docx", false, false],
      ["skills/gone", true, true],
      ["skills/pdf", false, true],
    ]);
  });

  test("a failed listing records why and leaves the commit, the license and the skills", async () => {
    const { workspaceId, id } = await registered();
    const begun = await store.begin(workspaceId, id, manual, 60_000);
    if (begun.outcome !== "started") throw new Error(begun.outcome);
    expect(
      await store.record({
        workspaceId,
        id,
        token: begun.token,
        generation: 1,
        sync: {
          at: AT,
          trigger: manual,
          commit: COMMIT_B,
          result: "rejected",
          issues: [{ path: "", code: "tree_truncated", message: "cut" }],
        },
        read: null,
      }),
    ).toBe(true);
    expect(await store.find(workspaceId, id)).toMatchObject({
      lastCommit: COMMIT_A,
      license: "Apache-2.0",
      skillCount: 1,
      lastSync: {
        commit: COMMIT_B,
        result: "rejected",
        issues: [{ path: "", code: "tree_truncated", message: "cut" }],
      },
    });
  });

  test("a listing read under an older generation, or of a removed repository, writes nothing", async () => {
    const { workspaceId, managed, id } = await registered();
    const begun = await store.begin(workspaceId, id, manual, 60_000);
    if (begun.outcome !== "started") throw new Error(begun.outcome);
    const write = (generation: number) =>
      store.record({
        workspaceId,
        id,
        token: begun.token,
        generation,
        sync: {
          at: AT,
          trigger: manual,
          commit: COMMIT_B,
          result: "listed",
          issues: [],
        },
        read: {
          discovery: "folders" as const,
          plugins: [],
          commit: COMMIT_B,
          license: null,
          entries: [],
        },
      });
    await store.setRef({ ...managed(), ref: "v2", generation: 1 });
    expect(await write(1)).toBe(false);
    expect(await store.find(workspaceId, id)).toMatchObject({
      lastCommit: COMMIT_A,
      skillCount: 1,
    });
    // The holder's next run reads the row again and writes under the new one.
    expect(await write(2)).toBe(true);
    await store.remove(managed());
    expect(await write(3)).toBe(false);
    expect(await store.begin(workspaceId, id, manual, 60_000)).toEqual({
      outcome: "not_found",
    });
    expect(
      await store.begin(workspaceId, randomUUID(), manual, 60_000),
    ).toEqual({ outcome: "not_found" });
  });

  test("a result or trigger a later host wrote reads as the nearest one this host knows", async () => {
    const { workspaceId, id } = await registered();
    await db
      .update(skillRepositories)
      .set({
        lastSync: {
          at: AT.toISOString(),
          trigger: { kind: "webhook", user_id: null },
          commit: COMMIT_A,
          result: "archived_upstream",
          issues: [],
        },
      })
      .where(eq(skillRepositories.id, id));
    expect((await store.find(workspaceId, id))?.lastSync).toMatchObject({
      trigger: { kind: "manual", userId: null },
      result: "github_unavailable",
    });
  });

  test("a wait for GitHub's reset keeps the check's own time, retry_at and the listing, and the daily pass takes the row only after the reset", async () => {
    const { workspaceId, id } = await registered();
    const begun = await store.begin(workspaceId, id, manual, 60_000);
    if (begun.outcome !== "started") throw new Error(begun.outcome);
    expect(
      await store.record({
        workspaceId,
        id,
        token: begun.token,
        generation: 1,
        sync: {
          at: AT,
          trigger: manual,
          commit: null,
          result: "github_waiting",
          issues: [],
          retryAt: new Date("2026-11-28T00:10:00.000Z"),
        },
        read: null,
        dayFrom: new Date("2026-11-27T00:10:00.000Z"),
      }),
    ).toBe(true);
    await store.finish(workspaceId, id, 60_000, begun.token);
    const found = await store.find(workspaceId, id);
    expect(found?.lastSync?.at.toISOString()).toBe("2026-11-28T00:00:00.000Z");
    expect(found?.lastSync?.retryAt?.toISOString()).toBe(
      "2026-11-28T00:10:00.000Z",
    );
    expect(found).toMatchObject({
      lastCommit: COMMIT_A,
      skillCount: 1,
      listing: { discovery: "folders", plugins: [] },
      lastSync: { result: "github_waiting", commit: null },
    });
    expect(
      (await store.skills(workspaceId, id)).map((skill) => [
        skill.path,
        skill.present,
      ]),
    ).toEqual([["skills/pdf", true]]);
    // `before` is a day before the pass runs: 00:09:59 and 00:10:01 on 11-28.
    expect(
      await store.due(new Date("2026-11-27T00:09:59.000Z"), 10, 60_000),
    ).toEqual([]);
    expect(
      await store.due(new Date("2026-11-27T00:10:01.000Z"), 10, 60_000),
    ).toEqual([{ workspaceId, id }]);
  });
});

describe("who holds a listed name", () => {
  test("a workspace skill of that name, by its source; and another directory of its repository listed under that name", async () => {
    const one = await registered([
      entry("skills/pdf"),
      entry("copy/pdf"),
      entry("skills/docx"),
      entry("skills/notes"),
      entry("skills/solo"),
    ]);
    // Another repository of the same workspace lists docx too.
    const other = await one.register({
      github: { repositoryId: 8, repository: "acme/more", ownerId: 71 },
      read: {
        discovery: "folders" as const,
        plugins: [],
        commit: COMMIT_A,
        license: null,
        entries: [entry("skills/docx"), entry("skills/solo")],
      },
    });
    if (other.outcome !== "registered") throw new Error(other.outcome);
    // And another workspace's listing and skills never count.
    const elsewhere = await registered([entry("skills/notes")], 9);
    // Another repository's directories are under its own source name.
    expect(other.repository.sourceName).toBe("more");
    for (const [workspaceId, name, source] of [
      [one.workspaceId, "skills:notes", "upload"],
      [one.workspaceId, "skills:docx", "github"],
      // A bare name is not a repository skill's.
      [one.workspaceId, "pdf", "upload"],
      [elsewhere.workspaceId, "skills:solo", "upload"],
    ] as const) {
      await db.insert(extensionBundles).values({
        id: randomUUID(),
        workspaceId,
        name,
        digest: randomUUID().replaceAll("-", "").repeat(2),
        label: name,
        source,
        sizeBytes: 1,
        manifest: {},
        registeredBy: one.owner.userId,
        ...(source === "github" ? { git: {} } : {}),
        version: 1,
      });
    }
    const shown = async () =>
      (await store.skills(one.workspaceId, one.id)).map((skill) => [
        skill.path,
        skill.nameOwner,
        skill.nameShared,
      ]);
    expect(await shown()).toEqual([
      ["copy/pdf", null, true],
      ["skills/docx", "github", false],
      ["skills/notes", "upload", false],
      ["skills/pdf", null, true],
      ["skills/solo", null, false],
    ]);
  });
});

describe("the source name a registration takes", () => {
  test("its name, then <owner>-<name>; both held is refused with nothing written; a removed repository keeps its name, and takes it back restored", async () => {
    const one = await registered();
    expect(one.first.repository.sourceName).toBe("skills");
    const read = {
      discovery: "folders" as const,
      plugins: [],
      commit: COMMIT_A,
      license: null,
      entries: [entry("skills/pdf")],
    };
    const second = await one.register({
      github: { repositoryId: 8, repository: "acme/skills", ownerId: 71 },
      read,
    });
    if (second.outcome !== "registered") throw new Error(second.outcome);
    expect(second.repository.sourceName).toBe("acme-skills");
    expect(
      await one.register({
        github: { repositoryId: 9, repository: "acme/skills", ownerId: 71 },
        read,
      }),
    ).toEqual({
      outcome: "source_name_taken",
      holders: [
        {
          id: one.first.repository.id as SkillRepositoryId,
          repository: "anthropics/skills",
          sourceName: "skills",
        },
        {
          id: second.repository.id as SkillRepositoryId,
          repository: "acme/skills",
          sourceName: "acme-skills",
        },
      ],
    });
    expect(await store.list(one.workspaceId)).toHaveLength(2);

    await store.remove(one.managed(one.id));
    const third = await one.register({
      github: { repositoryId: 10, repository: "other/skills", ownerId: 72 },
      read,
    });
    if (third.outcome !== "registered") throw new Error(third.outcome);
    expect(third.repository.sourceName).toBe("other-skills");
    const back = await one.register({ read });
    if (back.outcome !== "restored") throw new Error(back.outcome);
    expect(back.repository).toMatchObject({ id: one.id, sourceName: "skills" });
  });
});

describe("what the tables refuse", () => {
  test("an access other than public or installation, a switch on without its grant, a second row of one GitHub repository", async () => {
    const { workspaceId, connectionId, owner, id } = await registered();
    const refused = async (run: Promise<unknown>) =>
      String(
        ((await run.catch((error: unknown) => error)) as { cause?: unknown })
          .cause ?? "",
      );
    expect(
      await refused(
        db
          .update(skillRepositories)
          .set({ access: "connection" })
          .where(eq(skillRepositories.id, id))
          .execute(),
      ),
    ).toContain("skill_repositories_access_check");
    expect(
      await refused(
        db
          .update(skillRepositories)
          .set({ access: "other" })
          .where(eq(skillRepositories.id, id))
          .execute(),
      ),
    ).toContain("skill_repositories_access_check");
    expect(
      await refused(
        db
          .update(skillRepositorySkills)
          .set({ enabled: true })
          .where(eq(skillRepositorySkills.skillRepositoryId, id))
          .execute(),
      ),
    ).toContain("skill_repository_skills_enabled_check");
    expect(
      await refused(
        db
          .insert(skillRepositories)
          .values({
            id: randomUUID(),
            workspaceId,
            repositoryId: 7,
            repository: "a/b",
            sourceName: "b",
            ref: "main",
            connectionId,
            installationId: 1,
            ownerId: 1,
            createdBy: owner.userId,
          })
          .execute(),
      ),
    ).toContain("skill_repositories_workspace_repository_uniq");
  });
});

describe("a registration whose source names overlap others' by key", () => {
  const read = {
    discovery: "folders" as const,
    plugins: [],
    commit: COMMIT_A,
    license: null,
    entries: [entry("skills/pdf")],
  };

  test.each([
    [
      "cut to 63, the same",
      // The first keeps the hyphen its cut ended on; its key does not.
      [`one/${"a".repeat(62)}-tail`, `two/acme-${"a".repeat(70)}`],
      `acme/${"a".repeat(62)}`,
    ],
    [
      "cut to 63, the other way",
      // Held whole; the newcomer's cut ends on a hyphen its key drops.
      [`acme/${"a".repeat(62)}`, `two/one-${"a".repeat(70)}`],
      `one/${"a".repeat(62)}-tail`,
    ],
    ["lowered, the same", ["one/tools", "two/ACME-Tools"], "ACME/Tools"],
    [
      "NFC and NFD of one name",
      ["one/caf\u{e9}", "two/acme-caf\u{e9}"],
      "acme/cafe\u{301}",
    ],
  ])(
    "%s: refused with nothing written, naming the repositories that hold them",
    async (_case, holders, repository) => {
      const one = await registered();
      const held = [];
      for (const [at, name] of holders.entries()) {
        const result = await one.register({
          github: { repositoryId: 20 + at, repository: name, ownerId: 80 },
          read,
        });
        if (result.outcome !== "registered") throw new Error(result.outcome);
        held.push({
          id: result.repository.id as SkillRepositoryId,
          repository: name,
          sourceName: result.repository.sourceName,
        });
      }
      const before = await db.select().from(skillRepositories);
      expect(
        await one.register({
          github: { repositoryId: 30, repository, ownerId: 81 },
          read,
        }),
      ).toEqual({ outcome: "source_name_taken", holders: held });
      expect(await db.select().from(skillRepositories)).toEqual(before);
    },
  );
});

describe("the repositories a push wakes", () => {
  /** Repository 7 read through installation 60, its one skill switched on. */
  async function following() {
    const all = await registered();
    await db
      .update(skillRepositories)
      .set({ access: "installation", installationId: 60 })
      .where(eq(skillRepositories.id, all.id));
    await db
      .update(skillRepositorySkills)
      .set({ enabled: true, enableGrantId: randomUUID() })
      .where(eq(skillRepositorySkills.skillRepositoryId, all.id));
    const push = (
      over: Partial<Parameters<SkillRepositoryStore["pushTargets"]>[0]> = {},
    ) =>
      store.pushTargets({
        connectionIds: [all.connectionId],
        installationId: 60,
        repositoryId: 7,
        ref: "refs/heads/main",
        ...over,
      });
    const set = (values: Partial<typeof skillRepositories.$inferInsert>) =>
      db
        .update(skillRepositories)
        .set(values)
        .where(eq(skillRepositories.id, all.id));
    return { ...all, id: all.id as SkillRepositoryId, push, set };
  }

  test("an installation repository with a skill switched on, pushed to on the branch or tag it follows", async () => {
    const { workspaceId, id, push, set } = await following();
    expect(await push()).toEqual([{ workspaceId, id }]);
    await set({ ref: "v1" });
    expect(await push({ ref: "refs/tags/v1" })).toEqual([{ workspaceId, id }]);
    expect(await push()).toEqual([]);
  });

  test("not another connection's, installation's, repository's or ref's", async () => {
    const { push } = await following();
    expect(await push({ connectionIds: [] })).toEqual([]);
    expect(await push({ connectionIds: [randomUUID()] })).toEqual([]);
    expect(await push({ installationId: 61 })).toEqual([]);
    expect(await push({ repositoryId: 8 })).toEqual([]);
    expect(await push({ ref: "refs/heads/other" })).toEqual([]);
    expect(await push({ ref: "refs/heads/mainline" })).toEqual([]);
  });

  test("not one read as public, removed, pinned to a commit, with every skill off, or last stopped by access_lost or owner_changed", async () => {
    const { workspaceId, id, owner, push, set } = await following();
    await set({ access: "public" });
    expect(await push()).toEqual([]);
    await set({ access: "installation" });

    await set({ removedAt: AT, removedBy: owner.userId });
    expect(await push()).toEqual([]);
    await set({ removedAt: null, removedBy: null });

    await set({ ref: COMMIT_B });
    expect(await push({ ref: `refs/heads/${COMMIT_B}` })).toEqual([]);
    await set({ ref: "main" });

    await db
      .update(skillRepositorySkills)
      .set({ enabled: false, enableGrantId: null })
      .where(eq(skillRepositorySkills.skillRepositoryId, id));
    expect(await push()).toEqual([]);
    await db
      .update(skillRepositorySkills)
      .set({ enabled: true, enableGrantId: randomUUID() })
      .where(eq(skillRepositorySkills.skillRepositoryId, id));

    for (const [result, woken] of [
      ["access_lost", false],
      ["owner_changed", false],
      ["github_unavailable", true],
      ["listed", true],
    ] as const) {
      await set({
        lastSync: sql`jsonb_set(${skillRepositories.lastSync}, '{result}', to_jsonb(${result}::text))`,
      });
      expect(await push()).toEqual(woken ? [{ workspaceId, id }] : []);
    }
  });

  test("two workspaces that follow one repository are each woken only through their own connection", async () => {
    const one = await following();
    const two = await following();
    expect(await one.push()).toEqual([
      { workspaceId: one.workspaceId, id: one.id },
    ]);
    const both = await one.push({
      connectionIds: [one.connectionId, two.connectionId],
    });
    expect(new Set(both.map((row) => row.id))).toEqual(
      new Set([one.id, two.id]),
    );
  });
});
