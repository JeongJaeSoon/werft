import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole, type WorkspaceRole } from "@werft-ai/contracts";
import {
  type BundleInputFile,
  callerFor,
  createExtensionBundleService,
  EXTENSION_MANAGER_ROLES,
  type ExtensionBundleStore,
  gateSkillVersion,
  plainTextHostExtractor,
  type RepositorySkillGate,
  type SecretFinding,
  type SkillListingEntry,
  type SkillRepositorySkillCheck,
  type SkillRepositoryTrigger,
} from "@werft-ai/platform";
import { createMemoryCheckpointObjectStore } from "@werft-ai/testkit/checkpoint-objects";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../../schema.ts";
import {
  agents,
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
import { fixtureRelease } from "../../testing/spec-pins.ts";
import { createPostgresExtensionBundleStore } from "../bundles/extension-bundles.ts";
import { createPostgresSkillGitSourceStore } from "./skill-git-sources.ts";
import { createPostgresSkillRepositoryStore } from "./skill-repositories.ts";

// A registered repository's skill, from its switch to its versions: what the
// switch writes, and what a check's write reads again under its locks before
// a version becomes the current one. One connection; what two replicas do to
// each other is in apps/control-host's skill-repositories.integration.test.ts.

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const TREE = "c".repeat(40);
const AT = new Date("2026-11-28T00:00:00.000Z");

let client: PGlite;
let db: PgliteDatabase<typeof schema>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
});

afterEach(async () => {
  await client.close();
});

const text = (value: string) => new TextEncoder().encode(value);
const files = (
  name: string,
  body: string,
  description = `Use for ${name}`,
): BundleInputFile[] => [
  {
    path: `skills/${name}/SKILL.md`,
    kind: "file",
    mode: 0o644,
    bytes: text(
      `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`,
    ),
  },
];

const entry = (
  path: string,
  over: Partial<SkillListingEntry> = {},
): SkillListingEntry => ({
  path,
  name: path.split("/").at(-1) ?? null,
  description: `What ${path} does.`,
  license: "MIT",
  treeSha: TREE,
  fileCount: 1,
  totalBytes: 60,
  hasScripts: false,
  issues: [],
  ...over,
});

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

/** A workspace that registered GitHub repository 7, every skill off. */
async function registered(
  entries: SkillListingEntry[] = [entry("skills/pdf")],
) {
  const workspaceId = randomUUID();
  const slug = `ws-${workspaceId.slice(0, 8)}`;
  await db.insert(workspaces).values({ id: workspaceId, slug, name: slug });
  const connectionId = randomUUID();
  await client.query(
    `INSERT INTO github_apps (id, workspace_id, role, app_id, slug, name, html_url, api_base)
     VALUES ($1, $2, 'author', 54, 's', 'n', 'https://github.com/apps/s', 'https://api.github.com')`,
    [connectionId, workspaceId],
  );
  const owner = await person(workspaceId, "owner");
  const repositories = createPostgresSkillRepositoryStore(db);
  const managed = () => ({
    workspaceId,
    receiptId: randomUUID(),
    principal: owner.caller,
    managerRoles: EXTENSION_MANAGER_ROLES,
  });
  const first = await repositories.register({
    ...managed(),
    id: randomUUID(),
    url: "https://github.com/anthropics/skills",
    github: { repositoryId: 7, repository: "anthropics/skills", ownerId: 70 },
    ref: "main",
    connectionId,
    installationId: 40,
    read: {
      discovery: "folders" as const,
      plugins: [],
      commit: COMMIT_A,
      license: "Apache-2.0",
      entries,
    },
    at: AT,
  });
  if (first.outcome !== "registered") throw new Error(first.outcome);
  const id = first.repository.id;
  const skills = () => repositories.skills(workspaceId, id);
  const skill = async (path = "skills/pdf") => {
    const found = (await skills()).find((one) => one.path === path);
    if (!found) throw new Error(`no directory ${path}`);
    return found;
  };
  const turn = async (enabled: boolean, path = "skills/pdf") =>
    repositories.setSwitch({
      ...managed(),
      id,
      skillId: (await skill(path)).id,
      enabled,
    });
  const receiptsOf = async () =>
    (
      await db
        .select()
        .from(receipts)
        .where(eq(receipts.ownerId, workspaceId))
        .orderBy(receipts.createdAt)
    ).map(receiptFromRow);
  return {
    workspaceId,
    connectionId,
    owner,
    repositories,
    managed,
    id,
    skills,
    skill,
    turn,
    receiptsOf,
  };
}

/** The same, with skills/pdf switched on and the repository held for a check of it. */
async function switchedOn() {
  const ws = await registered();
  const on = await ws.turn(true);
  if (on.outcome !== "updated") throw new Error(on.outcome);
  const trigger: SkillRepositoryTrigger = {
    kind: "enable",
    userId: ws.owner.userId,
  };
  const begun = await ws.repositories.begin(
    ws.workspaceId,
    ws.id,
    trigger,
    60_000,
  );
  if (begun.outcome !== "started") throw new Error(begun.outcome);
  const store = createPostgresExtensionBundleStore(db);
  const state = {
    gateRuns: 0,
    secrets: [] as SecretFinding[],
    /** Runs once, after the gate judged and before the version's write. */
    meanwhile: null as (() => Promise<unknown>) | null,
  };
  const raced: ExtensionBundleStore = {
    ...store,
    async register(input) {
      const meanwhile = state.meanwhile;
      state.meanwhile = null;
      await meanwhile?.();
      return store.register(input);
    },
  };
  const gate: RepositorySkillGate = {
    runner: {
      async run(input) {
        state.gateRuns += 1;
        return { kind: "judged", result: gateSkillVersion(input) };
      },
    },
    secrets: {
      async scan() {
        return { kind: "scanned", findings: state.secrets };
      },
    },
    allowedHosts: () => new Set(),
  };
  const objects = createMemoryCheckpointObjectStore();
  const service = createExtensionBundleService({
    store: raced,
    objects,
    hosts: plainTextHostExtractor,
    gate,
  });
  const skillId = (await ws.skill()).id;
  /** One check's write of skills/pdf as `body`, as the repository service asks for it. */
  const check = (
    body: string,
    over: {
      commit?: string;
      generation?: number;
      leaseToken?: string;
      grantId?: string;
      path?: string;
      checkedAt?: Date;
      description?: string;
      skillId?: string;
      name?: string;
    } = {},
  ) =>
    service.register({
      principal: { ownerId: ws.workspaceId },
      slug: over.name ?? "pdf",
      files: files(over.name ?? "pdf", body, over.description),
      label: over.name ?? "pdf",
      source: "github",
      skill: true,
      git: {
        location: {
          repositoryId: 7,
          path: over.path ?? "skills/pdf",
          ref: "main",
          commit: over.commit ?? COMMIT_A,
        },
        trigger: { kind: "register", deliveryId: null, userId: trigger.userId },
        checkedAt: over.checkedAt ?? AT,
        repository: {
          skillRepositoryId: ws.id,
          skillId: over.skillId ?? skillId,
          generation: over.generation ?? 1,
          leaseToken: over.leaseToken ?? begun.token,
          grantId: over.grantId ?? on.receiptId,
          trigger,
          treeSha: TREE,
          rootFiles: ["LICENSE"],
        },
      },
    });
  const versions = () =>
    db
      .select({
        id: extensionBundles.id,
        version: extensionBundles.version,
        review: extensionBundles.review,
        current: extensionBundles.current,
        registeredBy: extensionBundles.registeredBy,
        reviewedBy: extensionBundles.reviewedBy,
      })
      .from(extensionBundles)
      .where(eq(extensionBundles.workspaceId, ws.workspaceId))
      .orderBy(asc(extensionBundles.version));
  const lastCheck = async () => (await ws.skill()).lastCheck;
  return {
    ...ws,
    store,
    service,
    objects,
    state,
    trigger,
    token: begun.token,
    grantId: on.receiptId,
    skillId,
    check,
    versions,
    lastCheck,
  };
}

/** Version 1 approved and current; version 2 waiting, as a host from before repositories leaves one. */
async function withOldPending() {
  const ws = await switchedOn();
  const one = await ws.check("First.");
  const two = await ws.check("Second.", { commit: COMMIT_B });
  if (one.outcome !== "registered" || two.outcome !== "registered") {
    throw new Error(`${one.outcome} ${two.outcome}`);
  }
  await db
    .update(extensionBundles)
    .set({ review: "pending", reviewedAt: null, current: false })
    .where(eq(extensionBundles.id, two.bundle.id));
  await db
    .update(extensionBundles)
    .set({ current: true })
    .where(eq(extensionBundles.id, one.bundle.id));
  return { ...ws, one: one.bundle, two: two.bundle };
}

describe("the switch", () => {
  test("on takes a grant and a receipt naming what was approved; off clears the grant; the same again changes nothing", async () => {
    const ws = await registered();
    const before = await ws.skill();
    const on = await ws.turn(true);
    if (on.outcome !== "updated") throw new Error(on.outcome);
    expect(await ws.skill()).toMatchObject({
      enabled: true,
      grantId: on.receiptId,
      lastCheck: null,
      currentVersionId: null,
    });
    expect(await ws.turn(true)).toEqual({ outcome: "unchanged" });
    const off = await ws.turn(false);
    if (off.outcome !== "updated") throw new Error(off.outcome);
    expect(await ws.skill()).toMatchObject({ enabled: false, grantId: null });
    expect(await ws.turn(false)).toEqual({ outcome: "unchanged" });
    // A switch turned on again is a new grant: a check that read the first
    // one writes nothing under it.
    const again = await ws.turn(true);
    if (again.outcome !== "updated") throw new Error(again.outcome);
    expect(again.receiptId).not.toBe(on.receiptId);
    expect((await ws.receiptsOf()).slice(1)).toMatchObject([
      {
        id: on.receiptId,
        operation: "set_skill_repository_switch",
        status: "succeeded",
        result: {
          action: "on",
          skill_repository_id: ws.id,
          repository_id: 7,
          repository: "anthropics/skills",
          generation: 1,
          skill_id: before.id,
          path: "skills/pdf",
          name: "pdf",
          ref: "main",
          commit: COMMIT_A,
          tree_sha: TREE,
          license: { repository: "Apache-2.0", skill: "MIT" },
        },
      },
      {
        id: off.receiptId,
        operation: "set_skill_repository_switch",
        result: { action: "off", skill_id: before.id, name: "pdf" },
      },
      { id: again.receiptId, result: { action: "on" } },
    ]);
  });

  test("is refused for a directory the listing refuses or no longer finds, a removed repository, and a member", async () => {
    const ws = await registered([
      entry("skills/pdf"),
      entry("skills/broken", {
        name: null,
        issues: [{ path: "SKILL.md", code: "bad_frontmatter", message: "no" }],
      }),
      entry("skills/big", {
        issues: [{ path: "", code: "too_large", message: "no" }],
      }),
    ]);
    expect(await ws.turn(true, "skills/broken")).toEqual({
      outcome: "unavailable",
    });
    expect(await ws.turn(true, "skills/big")).toEqual({
      outcome: "unavailable",
    });
    const pdf = await ws.skill();
    expect(
      await ws.repositories.setSwitch({
        ...ws.managed(),
        id: ws.id,
        skillId: randomUUID(),
        enabled: true,
      }),
    ).toEqual({ outcome: "not_found" });
    const member = await person(ws.workspaceId, "member");
    expect(
      await ws.repositories.setSwitch({
        ...ws.managed(),
        principal: member.caller,
        id: ws.id,
        skillId: pdf.id,
        enabled: true,
      }),
    ).toEqual({ outcome: "outranked" });
    await db
      .update(skillRepositorySkills)
      .set({ present: false })
      .where(eq(skillRepositorySkills.id, pdf.id));
    expect(await ws.turn(true)).toEqual({ outcome: "missing" });
    await ws.repositories.remove({ ...ws.managed(), id: ws.id });
    expect(await ws.turn(true)).toEqual({ outcome: "removed" });
    expect((await ws.skills()).map((skill) => skill.enabled)).toEqual([
      false,
      false,
      false,
    ]);
    // Only the registration and the removal were written.
    expect((await ws.receiptsOf()).map((one) => one.operation)).toEqual([
      "register_skill_repository",
      "remove_skill_repository",
    ]);
  });

  test("on is refused for a name another skill of the workspace holds", async () => {
    const ws = await registered();
    const uploads = createExtensionBundleService({
      store: createPostgresExtensionBundleStore(db),
      objects: createMemoryCheckpointObjectStore(),
      hosts: plainTextHostExtractor,
    });
    const upload = await uploads.register({
      principal: ws.owner.caller,
      slug: "pdf",
      files: files("pdf", "Mine."),
      label: "pdf",
      source: "upload",
      skill: true,
    });
    expect(upload.outcome).toBe("registered");
    expect(await ws.turn(true)).toEqual({
      outcome: "name_conflict",
      owner: "upload",
    });
    expect((await ws.skill()).enabled).toBe(false);
  });
});

describe("the first version of a skill switched on", () => {
  test("is written approved and current under who switched it on, with a source row no host syncs", async () => {
    const ws = await switchedOn();
    const result = await ws.check("First.");
    if (result.outcome !== "registered") throw new Error(result.outcome);
    expect(result.bundle).toMatchObject({
      name: "pdf",
      version: 1,
      review: "approved",
      current: true,
      registeredBy: ws.owner.userId,
      reviewedBy: null,
    });
    expect(
      await db
        .select()
        .from(skillGitSources)
        .where(eq(skillGitSources.workspaceId, ws.workspaceId)),
    ).toMatchObject([
      {
        name: "pdf",
        connectionId: ws.connectionId,
        installationId: 40,
        access: "public",
        repositoryId: 7,
        repository: "anthropics/skills",
        path: "skills/pdf",
        ref: "main",
        syncEnabled: false,
        autoApprove: "off",
        repositorySourceId: ws.id,
        createdBy: ws.owner.userId,
      },
    ]);
    expect(await ws.skill()).toMatchObject({
      enabled: true,
      skillName: "pdf",
      currentVersionId: result.bundle.id,
      nameOwner: "github",
      lastCheck: {
        at: AT,
        trigger: ws.trigger,
        commit: COMMIT_A,
        result: "passed",
        versionId: result.bundle.id,
        blocks: [],
      },
    });
    const [row] = await db
      .select({ passed: skillRepositorySkills.passedTreeSha })
      .from(skillRepositorySkills)
      .where(eq(skillRepositorySkills.id, ws.skillId));
    expect(row?.passed).toBe(TREE);
    // Both receipts say no person approved it, and what did.
    expect((await ws.receiptsOf()).slice(2)).toMatchObject([
      {
        operation: "register_extension",
        result: {
          name: "pdf",
          version: 1,
          by: "sync",
          basis: "repository",
          skill_repository_id: ws.id,
        },
      },
      {
        operation: "approve_extension",
        result: {
          from: null,
          review: "approved",
          by: "sync",
          basis: "repository",
          skill_repository_id: ws.id,
          repository_id: 7,
          commit: COMMIT_A,
          license: { repository: "Apache-2.0", skill: "MIT" },
          current: { from: null, to: 1 },
        },
      },
    ]);
  });

  test("is offered to a new session while the switch is on, hidden while off, withdrawn once the repository is removed", async () => {
    const ws = await switchedOn();
    const result = await ws.check("First.");
    if (result.outcome !== "registered") throw new Error(result.outcome);
    await fixtureRelease(db, ws.workspaceId);
    const [agent] = await db
      .select({ id: agents.id })
      .from(agents)
      .where(eq(agents.workspaceId, ws.workspaceId));
    if (!agent) throw new Error("no fixture agent");
    const attached = await ws.store.recordAttachment({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: result.bundle.id,
      scope: "agent",
      agentId: agent.id,
      mode: "optional",
      kind: "attach",
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    expect(attached.outcome).toBe("recorded");
    const availability = async () =>
      (
        await ws.store.listAttachments({
          workspaceId: ws.workspaceId,
          agentId: agent.id,
        })
      ).map((row) => [row.name, row.availability]);
    expect(await availability()).toEqual([["pdf", "ok"]]);
    expect(await ws.store.repositorySkills(ws.workspaceId)).toEqual(
      new Map([["pdf", "ok"]]),
    );
    await ws.turn(false);
    expect(await availability()).toEqual([["pdf", "hidden"]]);
    await ws.turn(true);
    expect(await availability()).toEqual([["pdf", "ok"]]);
    await ws.repositories.remove({ ...ws.managed(), id: ws.id });
    expect(await availability()).toEqual([["pdf", "withdrawn"]]);
  });
});

describe("content a version already holds", () => {
  test("the current version checked again writes no version and no receipt, and is not judged again", async () => {
    const ws = await switchedOn();
    const first = await ws.check("First.");
    if (first.outcome !== "registered") throw new Error(first.outcome);
    const written = (await ws.receiptsOf()).length;
    const again = await ws.check("First.", { commit: COMMIT_B });
    expect(again).toMatchObject({
      outcome: "already_registered",
      bundle: { id: first.bundle.id, current: true },
    });
    expect(ws.state.gateRuns).toBe(1);
    expect(await ws.versions()).toHaveLength(1);
    expect((await ws.receiptsOf()).length).toBe(written);
    expect(await ws.lastCheck()).toMatchObject({
      result: "passed",
      commit: COMMIT_B,
      versionId: first.bundle.id,
    });
  });

  test("an update becomes the current version with no person behind it; upstream going back makes the earlier one current again", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("Second.", { commit: COMMIT_B });
    if (one.outcome !== "registered" || two.outcome !== "registered") {
      throw new Error(`${one.outcome} ${two.outcome}`);
    }
    expect(await ws.versions()).toMatchObject([
      { version: 1, review: "approved", current: false },
      {
        version: 2,
        review: "approved",
        current: true,
        registeredBy: null,
        reviewedBy: null,
      },
    ]);
    const back = await ws.check("First.");
    expect(back).toMatchObject({
      outcome: "already_registered",
      bundle: { id: one.bundle.id, current: true },
    });
    // Approved in its day: not judged a second time.
    expect(ws.state.gateRuns).toBe(2);
    expect(await ws.versions()).toMatchObject([
      { version: 1, current: true },
      { version: 2, review: "approved", current: false },
    ]);
    expect((await ws.receiptsOf()).at(-1)).toMatchObject({
      operation: "approve_extension",
      result: {
        from: "approved",
        basis: "repository",
        current: { from: 2, to: 1 },
      },
    });
    expect((await ws.skill()).currentVersionId).toBe(one.bundle.id);
  });

  test("a version a manager rejected stays out, whatever upstream holds", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    if (one.outcome !== "registered") throw new Error(one.outcome);
    const rejected = await ws.store.review({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: one.bundle.id,
      review: "rejected",
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    expect(rejected.outcome).toBe("reviewed");
    const again = await ws.check("First.");
    expect(again).toMatchObject({
      outcome: "withheld",
      bundle: { id: one.bundle.id, review: "rejected", current: false },
    });
    expect(ws.state.gateRuns).toBe(1);
    expect(await ws.lastCheck()).toMatchObject({
      result: "withheld",
      versionId: one.bundle.id,
    });
    expect((await ws.skill()).currentVersionId).toBeNull();
  });
});

describe("a version left waiting by a host from before repositories", () => {
  test("is approved and made current only by this gate's pass", async () => {
    const ws = await withOldPending();
    // The gate refuses it: it stays as it is.
    ws.state.secrets = [{ rule: "generic-api-key", path: "x", line: 1 }];
    expect(await ws.check("Second.", { commit: COMMIT_B })).toMatchObject({
      outcome: "blocked",
      blocks: [{ rule: "secret", samples: ["generic-api-key"] }],
    });
    expect(await ws.versions()).toMatchObject([
      { version: 1, current: true },
      { version: 2, review: "pending", current: false },
    ]);
    // No person may approve it in the gate's place.
    expect(
      await ws.store.review({
        receiptId: randomUUID(),
        workspaceId: ws.workspaceId,
        bundleId: ws.two.id,
        review: "approved",
        principal: ws.owner.caller,
        managerRoles: EXTENSION_MANAGER_ROLES,
      }),
    ).toEqual({ outcome: "repository_skill" });
    ws.state.secrets = [];
    expect(await ws.check("Second.", { commit: COMMIT_B })).toMatchObject({
      outcome: "already_registered",
      bundle: { id: ws.two.id, review: "approved", current: true },
    });
    expect((await ws.receiptsOf()).at(-1)).toMatchObject({
      operation: "approve_extension",
      result: { from: "pending", basis: "repository", by: "sync" },
    });
  });

  test("stays waiting when the version it was judged against is no longer the last approved one", async () => {
    const ws = await withOldPending();
    ws.state.meanwhile = () =>
      ws.store.review({
        receiptId: randomUUID(),
        workspaceId: ws.workspaceId,
        bundleId: ws.one.id,
        review: "rejected",
        principal: ws.owner.caller,
        managerRoles: EXTENSION_MANAGER_ROLES,
      });
    expect(await ws.check("Second.", { commit: COMMIT_B })).toEqual({
      outcome: "baseline_changed",
    });
    expect(await ws.versions()).toMatchObject([
      { version: 1, review: "rejected" },
      { version: 2, review: "pending", current: false },
    ]);
    expect(await ws.lastCheck()).toMatchObject({
      result: "baseline_changed",
      versionId: null,
    });
  });
});

describe("a version a person approved on a host from before repositories", () => {
  /** Stamps the version as that host's review does: no gate ran. */
  const approvedByPerson = (userId: string, bundleId: string) =>
    db
      .update(extensionBundles)
      .set({ reviewedBy: userId })
      .where(eq(extensionBundles.id, bundleId));

  test("comes back as the current version only by this gate's pass", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("Second.", { commit: COMMIT_B });
    if (one.outcome !== "registered" || two.outcome !== "registered") {
      throw new Error(`${one.outcome} ${two.outcome}`);
    }
    await approvedByPerson(ws.owner.userId, one.bundle.id);
    // Upstream goes back to it and the gate refuses it: version 2 stays.
    ws.state.secrets = [{ rule: "generic-api-key", path: "x", line: 1 }];
    expect(await ws.check("First.")).toMatchObject({
      outcome: "blocked",
      blocks: [{ rule: "secret" }],
    });
    expect(ws.state.gateRuns).toBe(3);
    expect(await ws.versions()).toMatchObject([
      { version: 1, review: "approved", current: false },
      { version: 2, current: true },
    ]);
    ws.state.secrets = [];
    expect(await ws.check("First.")).toMatchObject({
      outcome: "already_registered",
      bundle: { id: one.bundle.id, current: true },
    });
    expect(ws.state.gateRuns).toBe(4);
  });

  test("is not what a rejection of the current version falls back to", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("Second.", { commit: COMMIT_B });
    const three = await ws.check("Third.");
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered"
    ) {
      throw new Error(`${one.outcome} ${two.outcome} ${three.outcome}`);
    }
    await approvedByPerson(ws.owner.userId, two.bundle.id);
    const rejected = await ws.store.review({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: three.bundle.id,
      review: "rejected",
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    expect(rejected.outcome).toBe("reviewed");
    // Past version 2, to the one the gate approved.
    expect(await ws.versions()).toMatchObject([
      { version: 1, review: "approved", current: true },
      { version: 2, review: "approved", current: false },
      { version: 3, review: "rejected", current: false },
    ]);
    expect((await ws.skill()).currentVersionId).toBe(one.bundle.id);
  });

  test("is not made current by a check that read it as the current version, once another has taken its place", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    if (one.outcome !== "registered") throw new Error(one.outcome);
    await approvedByPerson(ws.owner.userId, one.bundle.id);
    // Read as the current version, so not judged; then no longer current
    // when the write comes.
    ws.state.meanwhile = () => ws.check("Second.", { commit: COMMIT_B });
    expect(await ws.check("First.")).toEqual({ outcome: "baseline_changed" });
    expect(await ws.versions()).toMatchObject([
      { version: 1, review: "approved", current: false },
      { version: 2, current: true },
    ]);
  });

  test("is left as it is while it is the current version", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    if (one.outcome !== "registered") throw new Error(one.outcome);
    await approvedByPerson(ws.owner.userId, one.bundle.id);
    expect(await ws.check("First.", { commit: COMMIT_B })).toMatchObject({
      outcome: "already_registered",
      bundle: { id: one.bundle.id, current: true },
    });
    expect(ws.state.gateRuns).toBe(1);
    expect(await ws.versions()).toMatchObject([
      { version: 1, review: "approved", current: true },
    ]);
    // No gate judged it at that commit, and the last check does not say one did.
    expect(await ws.lastCheck()).toMatchObject({ commit: COMMIT_A });
  });

  test("is given to an agent by its version id only while it is the current version", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("Second.", { commit: COMMIT_B });
    const three = await ws.check("Third.");
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered"
    ) {
      throw new Error(`${one.outcome} ${two.outcome} ${three.outcome}`);
    }
    await approvedByPerson(ws.owner.userId, two.bundle.id);
    await approvedByPerson(ws.owner.userId, three.bundle.id);
    await fixtureRelease(db, ws.workspaceId);
    const [agent] = await db
      .select({ id: agents.id })
      .from(agents)
      .where(eq(agents.workspaceId, ws.workspaceId));
    if (!agent) throw new Error("no fixture agent");
    const pin = async (bundleId: string, mode: "required" | "forbidden") =>
      (
        await ws.store.recordAttachment({
          receiptId: randomUUID(),
          workspaceId: ws.workspaceId,
          bundleId,
          scope: "agent",
          agentId: agent.id,
          mode,
          kind: "attach",
          principal: ws.owner.caller,
          managerRoles: EXTENSION_MANAGER_ROLES,
        })
      ).outcome;
    // Version 2 stands for one a person approved, and is not current; version 1 is the gate's.
    expect(await pin(two.bundle.id, "required")).toBe("not_approved");
    expect(await pin(two.bundle.id, "forbidden")).toBe("recorded");
    expect(await pin(one.bundle.id, "required")).toBe("recorded");
    expect(await pin(three.bundle.id, "required")).toBe("recorded");
  });
});

describe("what changed between the gate's answer and the write", () => {
  test("the last approved version: nothing is written, and the next check judges again", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    if (one.outcome !== "registered") throw new Error(one.outcome);
    ws.state.meanwhile = () =>
      ws.store.review({
        receiptId: randomUUID(),
        workspaceId: ws.workspaceId,
        bundleId: one.bundle.id,
        review: "rejected",
        principal: ws.owner.caller,
        managerRoles: EXTENSION_MANAGER_ROLES,
      });
    expect(await ws.check("Second.", { commit: COMMIT_B })).toEqual({
      outcome: "baseline_changed",
    });
    expect(await ws.versions()).toHaveLength(1);
    expect(await ws.lastCheck()).toMatchObject({ result: "baseline_changed" });
    // Judged against no approved version now, it passes on its own.
    expect(await ws.check("Second.", { commit: COMMIT_B })).toMatchObject({
      outcome: "registered",
      bundle: { version: 2, current: true },
    });
  });

  test("another check took the repository over: nothing is written", async () => {
    const ws = await switchedOn();
    ws.state.meanwhile = () =>
      db
        .update(skillRepositories)
        .set({ checkingToken: randomUUID() })
        .where(eq(skillRepositories.id, ws.id));
    expect(await ws.check("First.")).toEqual({ outcome: "lease_lost" });
    expect(await ws.versions()).toEqual([]);
    expect(await ws.lastCheck()).toBeNull();
    expect(
      await db
        .select()
        .from(skillGitSources)
        .where(eq(skillGitSources.workspaceId, ws.workspaceId)),
    ).toEqual([]);
  });

  test.each([
    [
      "the switch turned off",
      async (ws: Awaited<ReturnType<typeof switchedOn>>) => ws.turn(false),
    ],
    [
      "the switch turned off and on again",
      async (ws: Awaited<ReturnType<typeof switchedOn>>) => {
        await ws.turn(false);
        await ws.turn(true);
      },
    ],
    [
      "the repository removed",
      async (ws: Awaited<ReturnType<typeof switchedOn>>) =>
        ws.repositories.remove({ ...ws.managed(), id: ws.id }),
    ],
    [
      // A removal raises the generation too; the mark alone stops the write.
      "the repository marked removed",
      async (ws: Awaited<ReturnType<typeof switchedOn>>) =>
        db
          .update(skillRepositories)
          .set({ removedAt: new Date(), removedBy: ws.owner.userId })
          .where(eq(skillRepositories.id, ws.id)),
    ],
    [
      "the ref changed",
      async (ws: Awaited<ReturnType<typeof switchedOn>>) =>
        ws.repositories.setRef({
          ...ws.managed(),
          id: ws.id,
          ref: "v2",
          generation: 1,
        }),
    ],
  ])("%s: nothing is written", async (_what, change) => {
    const ws = await switchedOn();
    ws.state.meanwhile = () => change(ws);
    expect(await ws.check("First.")).toEqual({ outcome: "stale" });
    expect(await ws.versions()).toEqual([]);
    expect(
      await db
        .select()
        .from(skillGitSources)
        .where(eq(skillGitSources.workspaceId, ws.workspaceId)),
    ).toEqual([]);
  });

  test("a check of another directory's path writes nothing", async () => {
    const ws = await switchedOn();
    expect(await ws.check("First.", { path: "skills/other" })).toEqual({
      outcome: "stale",
    });
    expect(await ws.versions()).toEqual([]);
  });

  test("the name taken by an upload: the switch goes off with a receipt, and stays refused", async () => {
    const ws = await switchedOn();
    ws.state.meanwhile = async () => {
      const upload = await createExtensionBundleService({
        store: ws.store,
        objects: ws.objects,
        hosts: plainTextHostExtractor,
      }).register({
        principal: ws.owner.caller,
        slug: "pdf",
        files: files("pdf", "Mine."),
        label: "pdf",
        source: "upload",
        skill: true,
      });
      if (upload.outcome !== "registered") throw new Error(upload.outcome);
    };
    expect(await ws.check("First.")).toEqual({ outcome: "name_conflict" });
    expect(await ws.skill()).toMatchObject({
      enabled: false,
      grantId: null,
      skillName: null,
      nameOwner: "upload",
      lastCheck: { result: "name_conflict", versionId: null },
    });
    expect(await ws.versions()).toMatchObject([
      { version: 1, review: "pending" },
    ]);
    expect((await ws.receiptsOf()).at(-1)).toMatchObject({
      operation: "set_skill_repository_switch",
      result: {
        action: "off",
        by: "sync",
        reason: "name_conflict",
        skill_id: ws.skillId,
        name: "pdf",
      },
    });
    expect(await ws.turn(true)).toEqual({
      outcome: "name_conflict",
      owner: "upload",
    });
  });
});

describe("the per-skill controls of a host that knows no repositories", () => {
  test("write nothing to a repository's skill: no version, no sync, no auto-approve, no step back", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    if (one.outcome !== "registered") throw new Error(one.outcome);
    const sources = createPostgresSkillGitSourceStore(db);
    const legacy = createExtensionBundleService({
      store: ws.store,
      objects: ws.objects,
      hosts: plainTextHostExtractor,
    });
    const location = {
      repositoryId: 7,
      path: "skills/pdf",
      ref: "main",
      commit: COMMIT_B,
    };
    const manual = {
      kind: "manual" as const,
      deliveryId: null,
      userId: ws.owner.userId,
    };
    // The per-skill sync, an upload and a second registration.
    expect(
      await legacy.register({
        principal: { ownerId: ws.workspaceId },
        slug: "pdf",
        files: files("pdf", "Second."),
        label: "pdf",
        source: "github",
        skill: true,
        git: { location, trigger: manual, checkedAt: AT, leaseToken: "t" },
      }),
    ).toEqual({ outcome: "source_mismatch" });
    expect(
      await legacy.register({
        principal: ws.owner.caller,
        slug: "pdf",
        files: files("pdf", "Second."),
        label: "pdf",
        source: "upload",
        skill: true,
      }),
    ).toEqual({ outcome: "source_mismatch" });
    expect(
      await legacy.register({
        principal: ws.owner.caller,
        slug: "pdf",
        files: files("pdf", "Second."),
        label: "pdf",
        source: "github",
        skill: true,
        git: {
          location,
          trigger: manual,
          checkedAt: AT,
          newSource: {
            connectionId: ws.connectionId,
            installationId: 40,
            access: "public",
            repositoryId: 7,
            repository: "anthropics/skills",
          },
        },
      }),
    ).toEqual({ outcome: "source_mismatch" });
    expect(await ws.versions()).toHaveLength(1);

    const managed = {
      workspaceId: ws.workspaceId,
      name: "pdf",
      receiptId: randomUUID(),
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    };
    expect(await sources.setEnabled({ ...managed, enabled: true })).toEqual({
      outcome: "repository_skill",
    });
    expect(await sources.setAutoApprove({ ...managed, action: "on" })).toEqual({
      outcome: "repository_skill",
    });
    expect(await sources.begin(ws.workspaceId, "pdf", manual, 1_000)).toEqual({
      outcome: "repository_skill",
    });
    // Neither the daily pass nor a push finds it.
    expect(
      await sources.due(new Date(AT.getTime() + 864e5 * 365), 10, 1_000),
    ).toEqual([]);
    expect(
      await sources.matching({
        connectionIds: [ws.connectionId],
        installationId: 40,
        repositoryId: 7,
        ref: "main",
      }),
    ).toEqual([]);
    expect(
      await ws.store.revert({
        receiptId: randomUUID(),
        workspaceId: ws.workspaceId,
        name: "pdf",
        principal: ws.owner.caller,
        managerRoles: EXTENSION_MANAGER_ROLES,
      }),
    ).toEqual({ outcome: "repository_skill" });
  });

  test("the sync column of a repository's skill cannot be turned on, by any host", async () => {
    const ws = await switchedOn();
    expect((await ws.check("First.")).outcome).toBe("registered");
    await expect(
      client.query(
        "UPDATE skill_git_sources SET sync_enabled = true WHERE workspace_id = $1",
        [ws.workspaceId],
      ),
    ).rejects.toThrow(/skill_git_sources_repository_sync_check/);
  });
});

describe("a check that wrote no version", () => {
  const blocked = (
    over: Partial<SkillRepositorySkillCheck> = {},
  ): SkillRepositorySkillCheck => ({
    at: AT,
    trigger: { kind: "daily", userId: null },
    commit: COMMIT_B,
    result: "blocked",
    versionId: null,
    issues: [],
    blocks: [{ rule: "secret", paths: ["skills/pdf/a.md"], samples: ["aws"] }],
    warnings: [],
    notices: [],
    ...over,
  });

  test("is kept on the skill, and on its source row in the words an older host reads", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    if (one.outcome !== "registered") throw new Error(one.outcome);
    const record = (over: Record<string, unknown> = {}) =>
      ws.repositories.recordSkillCheck({
        workspaceId: ws.workspaceId,
        id: ws.id,
        skillId: ws.skillId,
        token: ws.token,
        generation: 1,
        grantId: ws.grantId,
        check: blocked(),
        sourceCheck: {
          trigger: { kind: "daily", deliveryId: null, userId: null },
          result: "rejected",
          issues: [{ path: "a.md", code: "secret", message: "no" }],
        },
        ...over,
      });
    expect(await record()).toBe(true);
    expect(await ws.lastCheck()).toEqual(blocked());
    // The version it has stays the current one.
    expect((await ws.skill()).currentVersionId).toBe(one.bundle.id);
    const sources = createPostgresSkillGitSourceStore(db);
    expect((await sources.get(ws.workspaceId, "pdf"))?.lastCheck).toMatchObject(
      {
        result: "rejected",
        commit: COMMIT_B,
        versionId: null,
        issues: [{ path: "a.md", code: "secret", message: "no" }],
      },
    );

    // Not this check's to write: another lease, generation or grant.
    const later = blocked({ result: "gate_unavailable", blocks: [] });
    expect(await record({ check: later, token: randomUUID() })).toBe(false);
    expect(await record({ check: later, generation: 2 })).toBe(false);
    expect(await record({ check: later, grantId: randomUUID() })).toBe(false);
    expect(await record({ check: later, skillId: randomUUID() })).toBe(false);
    await ws.turn(false);
    expect(await record({ check: later })).toBe(false);
    expect(await ws.lastCheck()).toEqual(blocked());
  });

  test("a result a later host wrote reads as the gate not answering", async () => {
    const ws = await switchedOn();
    await db
      .update(skillRepositorySkills)
      .set({
        lastGate: {
          at: AT.toISOString(),
          trigger: { kind: "webhook", user_id: null },
          commit: COMMIT_A,
          result: "passed_with_review",
        },
      })
      .where(eq(skillRepositorySkills.id, ws.skillId));
    expect(await ws.lastCheck()).toEqual({
      at: AT,
      trigger: { kind: "manual", userId: null },
      commit: COMMIT_A,
      result: "gate_unavailable",
      versionId: null,
      issues: [],
      blocks: [],
      warnings: [],
      notices: [],
    });
  });
});

describe("holding a repository across its skills", () => {
  test("the holder extends its lease; another does not", async () => {
    const ws = await switchedOn();
    const until = async () =>
      (
        await db
          .select({ until: skillRepositories.checkingUntil })
          .from(skillRepositories)
          .where(eq(skillRepositories.id, ws.id))
      )[0]?.until?.getTime() ?? 0;
    const before = await until();
    expect(
      await ws.repositories.extend(ws.workspaceId, ws.id, 600_000, ws.token),
    ).toBe(true);
    expect(await until()).toBeGreaterThan(before + 500_000);
    const held = await until();
    expect(
      await ws.repositories.extend(
        ws.workspaceId,
        ws.id,
        6_000_000,
        randomUUID(),
      ),
    ).toBe(false);
    expect(await until()).toBe(held);
  });

  test("a person's kept trigger is not replaced by the daily pass's; the daily pass's is replaced by a person's", async () => {
    const ws = await switchedOn();
    const daily: SkillRepositoryTrigger = { kind: "daily", userId: null };
    const manual: SkillRepositoryTrigger = {
      kind: "manual",
      userId: ws.owner.userId,
    };
    const keep = (trigger: SkillRepositoryTrigger) =>
      ws.repositories.begin(ws.workspaceId, ws.id, trigger, 60_000);
    expect(await keep(manual)).toEqual({ outcome: "queued" });
    expect(await keep(daily)).toEqual({ outcome: "queued" });
    expect(
      await ws.repositories.finish(ws.workspaceId, ws.id, 60_000, ws.token),
    ).toEqual(manual);
    expect(await keep(daily)).toEqual({ outcome: "queued" });
    expect(await keep(manual)).toEqual({ outcome: "queued" });
    expect(
      await ws.repositories.finish(ws.workspaceId, ws.id, 60_000, ws.token),
    ).toEqual(manual);
  });
});

describe("the daily pass", () => {
  test("claims active repositories that follow a branch or tag and were last checked before the day began", async () => {
    const branch = await registered();
    const pinned = await registered();
    const removed = await registered();
    const fresh = await registered();
    await db
      .update(skillRepositories)
      .set({ ref: COMMIT_A })
      .where(eq(skillRepositories.id, pinned.id));
    await removed.repositories.remove({ ...removed.managed(), id: removed.id });
    const day = 864e5;
    await db
      .update(skillRepositories)
      .set({ lastCheckedAt: new Date(AT.getTime() + 2 * day) })
      .where(eq(skillRepositories.id, fresh.id));
    const before = new Date(AT.getTime() + day);
    const due = () => branch.repositories.due(before, 10, 60_000);
    expect(await due()).toEqual([
      { workspaceId: branch.workspaceId, id: branch.id },
    ]);
    // Claimed: another replica's pass leaves it until the claim runs out.
    expect(await due()).toEqual([]);
    expect(
      await branch.repositories.due(new Date(before.getTime() + 60_001), 10, 1),
    ).toEqual([{ workspaceId: branch.workspaceId, id: branch.id }]);
  });
});

describe("a listing that reads another name for a directory switched on", () => {
  const listing = (ws: Awaited<ReturnType<typeof switchedOn>>, name: string) =>
    ws.repositories.record({
      workspaceId: ws.workspaceId,
      id: ws.id,
      token: ws.token,
      generation: 1,
      sync: {
        at: AT,
        trigger: { kind: "daily", userId: null },
        commit: COMMIT_B,
        result: "listed",
        issues: [],
      },
      read: {
        discovery: "folders" as const,
        plugins: [],
        commit: COMMIT_B,
        license: "Apache-2.0",
        entries: [entry("skills/pdf", { name })],
      },
    });

  test("switches it off while it has no version, with a receipt; one with a version keeps its switch and its name", async () => {
    const fresh = await switchedOn();
    expect(await listing(fresh, "reader")).toBe(true);
    expect(await fresh.skill()).toMatchObject({
      name: "reader",
      enabled: false,
      grantId: null,
      lastCheck: {
        result: "rejected",
        issues: [{ path: "SKILL.md", code: "name_changed" }],
      },
    });
    expect((await fresh.receiptsOf()).at(-1)).toMatchObject({
      operation: "set_skill_repository_switch",
      result: {
        action: "off",
        by: "sync",
        reason: "name_changed",
        name: "pdf",
        renamed_to: "reader",
      },
    });

    const versioned = await switchedOn();
    expect((await versioned.check("First.")).outcome).toBe("registered");
    expect(await listing(versioned, "reader")).toBe(true);
    expect(await versioned.skill()).toMatchObject({
      name: "reader",
      skillName: "pdf",
      enabled: true,
      lastCheck: { result: "passed" },
    });
  });
});

describe("a skill moved to another directory of its repository", () => {
  const listing = (
    ws: Awaited<ReturnType<typeof switchedOn>>,
    paths: string[],
    names: Record<string, string> = {},
  ) =>
    ws.repositories.record({
      workspaceId: ws.workspaceId,
      id: ws.id,
      token: ws.token,
      generation: 1,
      sync: {
        at: AT,
        trigger: { kind: "daily", userId: null },
        commit: COMMIT_B,
        result: "listed",
        issues: [],
      },
      read: {
        discovery: "folders" as const,
        plugins: [],
        commit: COMMIT_B,
        license: "Apache-2.0",
        entries: paths.map((path) =>
          entry(path, { name: names[path] ?? "pdf" }),
        ),
      },
    });

  /** skills/pdf with a version an agent requires, then moved to skills/pdf-moved. */
  async function moved() {
    const ws = await switchedOn();
    const first = await ws.check("First.");
    if (first.outcome !== "registered") throw new Error(first.outcome);
    await fixtureRelease(db, ws.workspaceId);
    const [agent] = await db
      .select({ id: agents.id })
      .from(agents)
      .where(eq(agents.workspaceId, ws.workspaceId));
    if (!agent) throw new Error("no fixture agent");
    const attached = await ws.store.recordAttachment({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: first.bundle.id,
      scope: "agent",
      agentId: agent.id,
      mode: "required",
      kind: "attach",
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    expect(attached.outcome).toBe("recorded");
    expect(await listing(ws, ["skills/pdf-moved"])).toBe(true);
    const attachments = () =>
      ws.store.listAttachments({
        workspaceId: ws.workspaceId,
        agentId: agent.id,
      });
    return { ...ws, first: first.bundle, agentId: agent.id, attachments };
  }

  test("the directory it left lets go of the name: the new one is switched on, the old one goes off, and no agent keeps it", async () => {
    const ws = await moved();
    expect(await ws.skill()).toMatchObject({ present: false, enabled: true });
    // Listed as free to switch on, not as a name conflict: the console
    // locks a conflict's switch.
    expect(await ws.skill("skills/pdf-moved")).toMatchObject({
      present: true,
      enabled: false,
      name: "pdf",
      nameOwner: null,
    });

    const on = await ws.turn(true, "skills/pdf-moved");
    // The attachment named the skill: left, it would have followed the name
    // to the new directory.
    expect(
      (await ws.attachments()).map((row) => [row.name, row.availability]),
    ).toEqual([]);
    expect(on).toMatchObject({
      outcome: "updated",
      detached: [{ agentId: ws.agentId, mode: "required" }],
    });
    // Gone from the source, not a conflict: the name went with it.
    expect(await ws.skill()).toMatchObject({
      present: false,
      enabled: false,
      grantId: null,
      nameOwner: null,
      nameShared: false,
    });
    expect(await ws.skill("skills/pdf-moved")).toMatchObject({
      enabled: true,
      skillName: "pdf",
      currentVersionId: ws.first.id,
    });
    expect(await ws.store.repositorySkills(ws.workspaceId)).toEqual(
      new Map([["pdf", "ok"]]),
    );
    expect((await ws.receiptsOf()).at(-1)).toMatchObject({
      operation: "set_skill_repository_switch",
      result: {
        action: "on",
        path: "skills/pdf-moved",
        name: "pdf",
        moved_from: { skill_id: ws.skillId, path: "skills/pdf" },
        detached: { required: [ws.agentId], optional: [] },
      },
    });

    // The new directory's check writes to the same skill: the content moved
    // unchanged, so it is the version the skill has.
    if (on.outcome !== "updated") throw new Error(on.outcome);
    const newId = (await ws.skill("skills/pdf-moved")).id;
    const checked = await ws.check("First.", {
      path: "skills/pdf-moved",
      skillId: newId,
      grantId: on.receiptId,
    });
    expect(checked.outcome).toBe("already_registered");
    expect((await ws.skill("skills/pdf-moved")).lastCheck).toMatchObject({
      result: "passed",
      versionId: ws.first.id,
    });
  });

  test("while both directories are listed, the name stays with the one that holds it", async () => {
    const ws = await moved();
    expect(await listing(ws, ["skills/pdf", "skills/pdf-moved"])).toBe(true);
    expect(await ws.skill("skills/pdf-moved")).toMatchObject({
      nameOwner: "github",
    });
    expect(await ws.turn(true, "skills/pdf-moved")).toEqual({
      outcome: "name_conflict",
      owner: "github",
    });
    expect(await ws.attachments()).toHaveLength(1);
  });

  test("a notice not yet acknowledged moves with the skill to its new directory", async () => {
    const ws = await switchedOn();
    const first = await ws.check("First.");
    const second = await ws.check("Second.", {
      commit: COMMIT_B,
      description: "Use for something else",
    });
    if (first.outcome !== "registered" || second.outcome !== "registered") {
      throw new Error(`${first.outcome} ${second.outcome}`);
    }
    expect((await ws.skill()).notice?.findings.map((f) => f.rule)).toEqual([
      "description_changed",
    ]);
    expect(await listing(ws, ["skills/pdf-moved"])).toBe(true);
    expect((await ws.turn(true, "skills/pdf-moved")).outcome).toBe("updated");
    expect(
      (await ws.skill("skills/pdf-moved")).notice?.findings.map((f) => f.rule),
    ).toEqual(["description_changed"]);
    expect((await ws.skill()).notice).toBeNull();
  });

  test("a directory that is another skill does not take the name of one gone", async () => {
    const ws = await switchedOn();
    const first = await ws.check("First.");
    if (first.outcome !== "registered") throw new Error(first.outcome);
    expect(
      await listing(ws, ["skills/pdf", "skills/docx"], {
        "skills/docx": "docx",
      }),
    ).toBe(true);
    const docx = await ws.turn(true, "skills/docx");
    if (docx.outcome !== "updated") throw new Error(docx.outcome);
    const registered = await ws.check("Docx.", {
      name: "docx",
      path: "skills/docx",
      skillId: (await ws.skill("skills/docx")).id,
      grantId: docx.receiptId,
    });
    expect(registered.outcome).toBe("registered");
    expect((await ws.turn(false, "skills/docx")).outcome).toBe("updated");
    // Upstream, skills/docx now reads pdf and skills/pdf is gone.
    expect(await listing(ws, ["skills/docx"])).toBe(true);
    expect(await ws.skill("skills/docx")).toMatchObject({
      enabled: false,
      name: "pdf",
      skillName: "docx",
      nameOwner: "github",
    });
    expect(await ws.turn(true, "skills/docx")).toEqual({
      outcome: "name_conflict",
      owner: "github",
    });
  });

  test("moved back, the name stays where it went until the directory it came back to is switched on", async () => {
    const ws = await moved();
    expect((await ws.turn(true, "skills/pdf-moved")).outcome).toBe("updated");
    expect(await listing(ws, ["skills/pdf"])).toBe(true);
    expect(await ws.skill()).toMatchObject({
      present: true,
      enabled: false,
      nameOwner: null,
    });
    expect(await ws.skill("skills/pdf-moved")).toMatchObject({
      present: false,
      enabled: true,
      skillName: "pdf",
    });
    expect(await ws.turn(true)).toMatchObject({
      outcome: "updated",
      detached: [],
    });
    expect(await ws.skill()).toMatchObject({ enabled: true, skillName: "pdf" });
    expect(await ws.skill("skills/pdf-moved")).toMatchObject({
      enabled: false,
      skillName: null,
    });
  });
});

describe("an update's notice", () => {
  const COMMIT_C = "d".repeat(40);
  const COMMIT_D = "e".repeat(40);
  const acknowledge = (
    ws: Awaited<ReturnType<typeof switchedOn>>,
    versionId: string,
  ) =>
    ws.repositories.acknowledge({
      ...ws.managed(),
      id: ws.id,
      skillId: ws.skillId,
      versionId,
    });

  test("an update that changed what a manager should know raises one; the first version and one going back raise none", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    if (one.outcome !== "registered") throw new Error(one.outcome);
    expect((await ws.skill()).notice).toBeNull();
    // Nothing a notice names: the description and the scripts are as they were.
    const two = await ws.check("Second.", { commit: COMMIT_B });
    if (two.outcome !== "registered") throw new Error(two.outcome);
    expect((await ws.skill()).notice).toBeNull();
    const three = await ws.check("See https://a.example/x.", {
      commit: COMMIT_C,
    });
    if (three.outcome !== "registered") throw new Error(three.outcome);
    const raised = (await ws.skill()).notice;
    expect(raised).toMatchObject({
      at: AT,
      from: { versionId: two.bundle.id, version: 2, commit: COMMIT_B },
      to: { versionId: three.bundle.id, version: 3, commit: COMMIT_C },
      acknowledgedAt: null,
      acknowledgedBy: null,
    });
    expect(raised?.findings).toContainEqual({
      rule: "new_url",
      paths: ["skills/pdf/SKILL.md"],
      samples: ["a.example"],
    });
    // Back to the second version's content, where the notice started: it
    // has nothing left to tell.
    const back = await ws.check("Second.", { commit: COMMIT_D });
    expect(back.outcome).toBe("already_registered");
    expect((await ws.skill()).notice).toBeNull();
  });

  test("one not acknowledged spans on to the next update; one acknowledgement covers it all with the range in its receipt", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("See https://a.example/x.", {
      commit: COMMIT_B,
    });
    const three = await ws.check("See https://b.example/y.", {
      commit: COMMIT_C,
    });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered"
    ) {
      throw new Error(`${one.outcome} ${two.outcome} ${three.outcome}`);
    }
    const spanned = (await ws.skill()).notice;
    expect(spanned).toMatchObject({
      from: { versionId: one.bundle.id, version: 1, commit: COMMIT_A },
      to: { versionId: three.bundle.id, version: 3, commit: COMMIT_C },
    });
    expect(
      spanned?.findings.find((finding) => finding.rule === "new_url"),
    ).toEqual({
      rule: "new_url",
      paths: ["skills/pdf/SKILL.md"],
      samples: ["a.example", "b.example"],
    });

    // Read at the second version, the notice has moved on.
    expect(await acknowledge(ws, two.bundle.id)).toEqual({
      outcome: "changed",
    });
    const before = (await ws.receiptsOf()).length;
    const done = await acknowledge(ws, three.bundle.id);
    expect(done).toEqual({
      outcome: "acknowledged",
      receiptId: expect.any(String),
    });
    const receipts = await ws.receiptsOf();
    expect(receipts).toHaveLength(before + 1);
    expect(receipts.at(-1)).toMatchObject({
      operation: "acknowledge_skill_repository_notice",
      result: {
        skill_repository_id: ws.id,
        repository_id: 7,
        skill_id: ws.skillId,
        path: "skills/pdf",
        name: "pdf",
        range: "v1...v3",
        from: { version_id: one.bundle.id, version: 1, commit: COMMIT_A },
        to: { version_id: three.bundle.id, version: 3, commit: COMMIT_C },
        rules: expect.arrayContaining(["new_url"]),
      },
    });
    expect((await ws.skill()).notice).toMatchObject({
      acknowledgedAt: expect.any(Date),
      acknowledgedBy: ws.owner.userId,
    });
    expect(await acknowledge(ws, three.bundle.id)).toEqual({
      outcome: "unchanged",
    });

    // The next update after an acknowledgement starts a notice of its own.
    const four = await ws.check("See https://c.example/z.", {
      commit: COMMIT_D,
    });
    if (four.outcome !== "registered") throw new Error(four.outcome);
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: three.bundle.id, version: 3 },
      to: { versionId: four.bundle.id, version: 4 },
      acknowledgedAt: null,
      acknowledgedBy: null,
    });
  });

  test("one not acknowledged moves on to an update with nothing to tell, so the earlier version is refused; an id in capitals names the same version", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("See https://a.example/x.", {
      commit: COMMIT_B,
    });
    const three = await ws.check("See https://a.example/x. Again.", {
      commit: COMMIT_C,
    });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered"
    ) {
      throw new Error(`${one.outcome} ${two.outcome} ${three.outcome}`);
    }
    const moved = (await ws.skill()).notice;
    expect(moved).toMatchObject({
      from: { versionId: one.bundle.id, version: 1 },
      to: { versionId: three.bundle.id, version: 3, commit: COMMIT_C },
    });
    expect(moved?.findings.map((finding) => finding.rule)).toEqual(["new_url"]);
    expect(await acknowledge(ws, two.bundle.id)).toEqual({
      outcome: "changed",
    });
    expect(await acknowledge(ws, three.bundle.id.toUpperCase())).toEqual({
      outcome: "acknowledged",
      receiptId: expect.any(String),
    });
    // Acknowledged, an update with nothing to tell raises nothing.
    const four = await ws.check("See https://a.example/x. Once more.", {
      commit: COMMIT_D,
    });
    if (four.outcome !== "registered") throw new Error(four.outcome);
    expect((await ws.skill()).notice).toMatchObject({
      to: { versionId: three.bundle.id },
      acknowledgedAt: expect.any(Date),
    });
  });

  test("one a host from before notices left behind the current version catches up when that content is checked again; going back to an approved version moves it there", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("See https://a.example/x.", {
      commit: COMMIT_B,
    });
    if (one.outcome !== "registered" || two.outcome !== "registered") {
      throw new Error(`${one.outcome} ${two.outcome}`);
    }
    const row = eq(schema.skillRepositorySkills.id, ws.skillId);
    const [left] = await db
      .select({ notice: schema.skillRepositorySkills.notice })
      .from(schema.skillRepositorySkills)
      .where(row);
    const three = await ws.check("See https://a.example/x. Again.", {
      commit: COMMIT_C,
    });
    if (three.outcome !== "registered") throw new Error(three.outcome);
    // As that host leaves it: the current version moved on, the notice not.
    await db
      .update(schema.skillRepositorySkills)
      .set({ notice: left?.notice })
      .where(row);
    expect((await ws.skill()).notice?.to.versionId).toBe(two.bundle.id);
    // Behind the current version, it is not acknowledged until it catches up.
    expect(await acknowledge(ws, two.bundle.id)).toEqual({
      outcome: "changed",
    });

    const again = await ws.check("See https://a.example/x. Again.", {
      commit: COMMIT_C,
    });
    expect(again.outcome).toBe("already_registered");
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: one.bundle.id },
      to: { versionId: three.bundle.id, version: 3 },
    });
    expect(await acknowledge(ws, two.bundle.id)).toEqual({
      outcome: "changed",
    });
    // Checked again later, it already follows: when it got there stays.
    await ws.check("See https://a.example/x. Again.", {
      commit: COMMIT_C,
      checkedAt: new Date(AT.getTime() + 60_000),
    });
    expect((await ws.skill()).notice?.at).toEqual(AT);

    const back = await ws.check("See https://a.example/x.", {
      commit: COMMIT_D,
    });
    expect(back.outcome).toBe("already_registered");
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: one.bundle.id },
      to: { versionId: two.bundle.id, version: 2, commit: COMMIT_B },
    });
  });

  test("one ending at a version a manager then rejects goes back with it, and clears when that is where it started", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("See https://a.example/x.", {
      commit: COMMIT_B,
    });
    if (one.outcome !== "registered" || two.outcome !== "registered") {
      throw new Error(`${one.outcome} ${two.outcome}`);
    }
    const rejected = await ws.store.review({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: two.bundle.id,
      review: "rejected",
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    expect(rejected.outcome).toBe("reviewed");
    expect((await ws.skill()).currentVersionId).toBe(one.bundle.id);
    // Back where it started, the rejection cleared it.
    expect((await ws.skill()).notice).toBeNull();
    expect(await acknowledge(ws, two.bundle.id)).toEqual({
      outcome: "no_notice",
    });
    const again = await ws.check("See https://a.example/x.", {
      commit: COMMIT_B,
    });
    expect(again.outcome).toBe("withheld");
    expect((await ws.skill()).notice).toBeNull();
  });

  test("one whose current version falls back before where it started is cleared", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("Second.", { commit: COMMIT_B });
    const three = await ws.check("See https://a.example/x.", {
      commit: COMMIT_C,
    });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered"
    ) {
      throw new Error(`${one.outcome} ${two.outcome} ${three.outcome}`);
    }
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: two.bundle.id },
      to: { versionId: three.bundle.id },
    });
    for (const bundleId of [two.bundle.id, three.bundle.id]) {
      const rejected = await ws.store.review({
        receiptId: randomUUID(),
        workspaceId: ws.workspaceId,
        bundleId,
        review: "rejected",
        principal: ws.owner.caller,
        managerRoles: EXTENSION_MANAGER_ROLES,
      });
      expect(rejected.outcome).toBe("reviewed");
    }
    expect((await ws.skill()).currentVersionId).toBe(one.bundle.id);
    const again = await ws.check("See https://a.example/x.", {
      commit: COMMIT_C,
    });
    expect(again.outcome).toBe("withheld");
    expect((await ws.skill()).notice).toBeNull();
  });

  test("one whose start a manager rejected is measured again from the version the gate measured from", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("Second.", { commit: COMMIT_B });
    const three = await ws.check("See https://a.example/x.", {
      commit: COMMIT_C,
    });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered"
    ) {
      throw new Error(`${one.outcome} ${two.outcome} ${three.outcome}`);
    }
    for (const bundleId of [two.bundle.id, three.bundle.id]) {
      const rejected = await ws.store.review({
        receiptId: randomUUID(),
        workspaceId: ws.workspaceId,
        bundleId,
        review: "rejected",
        principal: ws.owner.caller,
        managerRoles: EXTENSION_MANAGER_ROLES,
      });
      expect(rejected.outcome).toBe("reviewed");
    }
    // Its start and its end both rejected: there is no notice, not another one.
    expect(await acknowledge(ws, three.bundle.id)).toEqual({
      outcome: "no_notice",
    });
    // New content with nothing to tell against the first version.
    const four = await ws.check("Fourth.", { commit: COMMIT_D });
    if (four.outcome !== "registered") throw new Error(four.outcome);
    expect((await ws.skill()).currentVersionId).toBe(four.bundle.id);
    expect((await ws.skill()).notice).toBeNull();
  });

  test("one whose start a manager rejects still tells what the versions after it brought, and can be acknowledged", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("Second.", { commit: COMMIT_B });
    const three = await ws.check("See https://a.example/x.", {
      commit: COMMIT_C,
    });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered"
    ) {
      throw new Error(`${one.outcome} ${two.outcome} ${three.outcome}`);
    }
    const rejected = await ws.store.review({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: two.bundle.id,
      review: "rejected",
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    expect(rejected.outcome).toBe("reviewed");
    expect((await ws.skill()).currentVersionId).toBe(three.bundle.id);
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: two.bundle.id },
      to: { versionId: three.bundle.id },
      findings: [{ rule: "new_url", samples: ["a.example"] }],
    });
    const four = await ws.check("See https://a.example/x. Again.", {
      commit: COMMIT_D,
    });
    if (four.outcome !== "registered") throw new Error(four.outcome);
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: two.bundle.id },
      to: { versionId: four.bundle.id },
      findings: [{ rule: "new_url", samples: ["a.example"] }],
    });
    expect(await acknowledge(ws, four.bundle.id)).toMatchObject({
      outcome: "acknowledged",
    });
  });

  test("one starting from a version a manager archived holds: the gate still measures from it", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("Second.", { commit: COMMIT_B });
    if (one.outcome !== "registered" || two.outcome !== "registered") {
      throw new Error(`${one.outcome} ${two.outcome}`);
    }
    // Upstream goes back to the first version, so the second can be archived.
    const back = await ws.check("First.", { commit: COMMIT_C });
    expect(back.outcome).toBe("already_registered");
    expect((await ws.skill()).currentVersionId).toBe(one.bundle.id);
    const archived = await ws.store.archive({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: two.bundle.id,
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    expect(archived.outcome).toBe("archived");
    const three = await ws.check("See https://a.example/x.", {
      commit: COMMIT_D,
    });
    if (three.outcome !== "registered") throw new Error(three.outcome);
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: two.bundle.id, version: 2 },
      to: { versionId: three.bundle.id, version: 3 },
      acknowledgedAt: null,
    });
    // Not acknowledged: the next version keeps the archived start.
    const four = await ws.check("See https://a.example/x. Again.", {
      commit: "f".repeat(40),
    });
    if (four.outcome !== "registered") throw new Error(four.outcome);
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: two.bundle.id, version: 2 },
      to: { versionId: four.bundle.id, version: 4 },
    });
    expect(await acknowledge(ws, four.bundle.id)).toMatchObject({
      outcome: "acknowledged",
    });
  });

  test("the first version to pass after every one was rejected starts no notice from them", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("See https://a.example/x.", {
      commit: COMMIT_B,
    });
    if (one.outcome !== "registered" || two.outcome !== "registered") {
      throw new Error(`${one.outcome} ${two.outcome}`);
    }
    for (const bundleId of [two.bundle.id, one.bundle.id]) {
      await ws.store.review({
        receiptId: randomUUID(),
        workspaceId: ws.workspaceId,
        bundleId,
        review: "rejected",
        principal: ws.owner.caller,
        managerRoles: EXTENSION_MANAGER_ROLES,
      });
    }
    const three = await ws.check("Third.", { commit: COMMIT_C });
    if (three.outcome !== "registered") throw new Error(three.outcome);
    expect((await ws.skill()).currentVersionId).toBe(three.bundle.id);
    const [row] = await db
      .select({ notice: schema.skillRepositorySkills.notice })
      .from(schema.skillRepositorySkills)
      .where(eq(schema.skillRepositorySkills.id, ws.skillId));
    expect(row?.notice).toBeNull();
  });

  test("one whose versions are all rejected, so none is current, is dropped", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("See https://a.example/x.", {
      commit: COMMIT_B,
    });
    if (one.outcome !== "registered" || two.outcome !== "registered") {
      throw new Error(`${one.outcome} ${two.outcome}`);
    }
    for (const bundleId of [two.bundle.id, one.bundle.id]) {
      const rejected = await ws.store.review({
        receiptId: randomUUID(),
        workspaceId: ws.workspaceId,
        bundleId,
        review: "rejected",
        principal: ws.owner.caller,
        managerRoles: EXTENSION_MANAGER_ROLES,
      });
      expect(rejected.outcome).toBe("reviewed");
    }
    expect((await ws.skill()).currentVersionId).toBeNull();
    // The rejection that left no current version dropped it.
    expect((await ws.skill()).notice).toBeNull();
    const row = eq(schema.skillRepositorySkills.id, ws.skillId);
    const held = async () =>
      (
        await db
          .select({ notice: schema.skillRepositorySkills.notice })
          .from(schema.skillRepositorySkills)
          .where(row)
      )[0]?.notice;
    expect(await held()).toBeNull();
    const again = await ws.check("See https://a.example/x.", {
      commit: COMMIT_B,
    });
    expect(again.outcome).toBe("withheld");
    expect(await held()).toBeNull();
  });

  test("a version a manager rejects takes its findings out of an open notice, the approved one before it keeps its own, and the next version's notice and receipt hold none of the rejected one's", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("See https://a.example/x.", {
      commit: COMMIT_B,
    });
    const three = await ws.check(
      "See https://a.example/x.\nThe system prompt is below.",
      { commit: COMMIT_C },
    );
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered"
    ) {
      throw new Error(`${one.outcome} ${two.outcome} ${three.outcome}`);
    }
    const rulesOf = async () =>
      (await ws.skill()).notice?.findings.map((finding) => finding.rule);
    expect(await rulesOf()).toEqual(["new_url", "instruction_like"]);
    const rejected = await ws.store.review({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: three.bundle.id,
      review: "rejected",
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    expect(rejected.outcome).toBe("reviewed");
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: one.bundle.id },
      to: { versionId: two.bundle.id },
      findings: [
        {
          rule: "new_url",
          paths: ["skills/pdf/SKILL.md"],
          samples: ["a.example"],
        },
      ],
    });
    const four = await ws.check(
      "See https://a.example/x and https://c.example/z.",
      { commit: COMMIT_D },
    );
    if (four.outcome !== "registered") throw new Error(four.outcome);
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: one.bundle.id },
      to: { versionId: four.bundle.id },
      findings: [
        {
          rule: "new_url",
          paths: ["skills/pdf/SKILL.md"],
          samples: ["a.example", "c.example"],
        },
      ],
    });
    expect(await acknowledge(ws, four.bundle.id)).toMatchObject({
      outcome: "acknowledged",
    });
    expect((await ws.receiptsOf()).at(-1)).toMatchObject({
      operation: "acknowledge_skill_repository_notice",
      result: { range: "v1...v4", rules: ["new_url"] },
    });
  });

  test("a version a manager rejects below the current one is taken out of the notice, and the version after it is measured again from the approved one before it", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    // The description changes and a URL goes, then both come back as they
    // were: measured against version 2, version 3 changed both.
    const two = await ws.check("Second.", {
      commit: COMMIT_B,
      description: "Use for something else",
    });
    const three = await ws.check("First.\nSee https://a.example/x.", {
      commit: COMMIT_C,
    });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered"
    ) {
      throw new Error(`${one.outcome} ${two.outcome} ${three.outcome}`);
    }
    const rulesOf = async () =>
      (await ws.skill()).notice?.findings.map((finding) => finding.rule);
    expect(await rulesOf()).toEqual(["description_changed", "new_url"]);
    const rejected = await ws.service.review({
      principal: ws.owner.caller,
      bundleId: two.bundle.id,
      review: "rejected",
    });
    expect(rejected.outcome).toBe("reviewed");
    // Against version 1 the description is the same; the URL is new.
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: one.bundle.id },
      to: { versionId: three.bundle.id },
      findings: [
        {
          rule: "new_url",
          paths: ["skills/pdf/SKILL.md"],
          samples: ["a.example"],
        },
      ],
    });
  });

  test("a version a manager rejects below the current one leaves no notice when the version after it, measured again, changed nothing a manager should know", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("Second.", {
      commit: COMMIT_B,
      description: "Use for something else",
    });
    const three = await ws.check("Third.", { commit: COMMIT_C });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered"
    ) {
      throw new Error(`${one.outcome} ${two.outcome} ${three.outcome}`);
    }
    expect((await ws.skill()).notice?.findings.map((f) => f.rule)).toEqual([
      "description_changed",
    ]);
    await ws.service.review({
      principal: ws.owner.caller,
      bundleId: two.bundle.id,
      review: "rejected",
    });
    expect((await ws.skill()).notice).toBeNull();
    expect(
      (await ws.versions()).map((row) => [row.version, row.current]),
    ).toEqual([
      [1, false],
      [2, false],
      [3, true],
    ]);
  });

  test("a URL a rejected version brought and the version after it kept is still told, from the approved version before", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("First.\nSee https://a.example/x.", {
      commit: COMMIT_B,
    });
    const three = await ws.check("First.\nSee https://a.example/x.\nMore.", {
      commit: COMMIT_C,
    });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered"
    ) {
      throw new Error(`${one.outcome} ${two.outcome} ${three.outcome}`);
    }
    await ws.service.review({
      principal: ws.owner.caller,
      bundleId: two.bundle.id,
      review: "rejected",
    });
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: one.bundle.id },
      to: { versionId: three.bundle.id },
      findings: [{ rule: "new_url", samples: ["a.example"] }],
    });
  });

  test("a rejection whose measuring failed measures again when it is sent again", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("Second.", {
      commit: COMMIT_B,
      description: "Use for something else",
    });
    const three = await ws.check("Third.", { commit: COMMIT_C });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered"
    ) {
      throw new Error(`${one.outcome} ${two.outcome} ${three.outcome}`);
    }
    const get = ws.objects.get;
    ws.objects.get = async () => {
      ws.objects.get = get;
      throw new Error("object store down");
    };
    const reject = () =>
      ws.service.review({
        principal: ws.owner.caller,
        bundleId: two.bundle.id,
        review: "rejected",
      });
    await expect(reject()).rejects.toThrow("object store down");
    expect((await ws.skill()).notice?.findings.map((f) => f.rule)).toEqual([
      "description_changed",
    ]);
    expect((await reject()).outcome).toBe("unchanged");
    expect((await ws.skill()).notice).toBeNull();
  });

  test("a measure planned before a later review changed the versions writes nothing", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("Second.", {
      commit: COMMIT_B,
      description: "Use for something else",
    });
    const three = await ws.check("Third.", { commit: COMMIT_C });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered"
    ) {
      throw new Error(`${one.outcome} ${two.outcome} ${three.outcome}`);
    }
    const planned = await ws.store.review({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: two.bundle.id,
      review: "rejected",
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    if (planned.outcome !== "reviewed" || !planned.remeasure) {
      throw new Error(`no plan: ${planned.outcome}`);
    }
    // Version 3 is rejected too before the planned measure is written.
    await ws.service.review({
      principal: ws.owner.caller,
      bundleId: three.bundle.id,
      review: "rejected",
    });
    const notice = (await ws.skill()).notice;
    expect(
      await ws.store.restepNotice({
        workspaceId: ws.workspaceId,
        remeasure: planned.remeasure,
        rules: ["description_changed"],
        findings: [
          {
            rule: "description_changed",
            paths: ["skills/pdf/SKILL.md"],
            samples: [],
          },
        ],
      }),
    ).toBe(false);
    expect((await ws.skill()).notice).toEqual(notice);
  });

  test("a second rejection takes out the step of a first one whose measure it made void", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("Second.", {
      commit: COMMIT_B,
      description: "Use for something else",
    });
    const three = await ws.check("Third.", {
      commit: COMMIT_C,
      description: "Use for something else",
    });
    const four = await ws.check("Fourth.", { commit: COMMIT_D });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered" ||
      four.outcome !== "registered"
    ) {
      throw new Error(`${one.outcome} ${two.outcome} ${three.outcome}`);
    }
    const planned = await ws.store.review({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: two.bundle.id,
      review: "rejected",
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    if (planned.outcome !== "reviewed" || !planned.remeasure) {
      throw new Error(`no plan: ${planned.outcome}`);
    }
    // Version 3 is rejected before version 2's measure is written, which
    // makes that measure void.
    await ws.service.review({
      principal: ws.owner.caller,
      bundleId: three.bundle.id,
      review: "rejected",
    });
    // Against version 1, version 4 has the same description, and version 2's
    // changed one is told no more.
    expect((await ws.skill()).notice).toBeNull();
  });

  test("a rule measured again after the notice was acknowledged opens it again; one it told keeps it acknowledged", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("Second.", {
      commit: COMMIT_B,
      description: "Use for something else",
    });
    const three = await ws.check("Third.\nSee https://a.example/x.", {
      commit: COMMIT_C,
      description: "Use for something else",
    });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered"
    ) {
      throw new Error(`${one.outcome} ${two.outcome} ${three.outcome}`);
    }
    const planned = await ws.store.review({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: two.bundle.id,
      review: "rejected",
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    if (planned.outcome !== "reviewed" || !planned.remeasure) {
      throw new Error(`no plan: ${planned.outcome}`);
    }
    // The manager acknowledges before the measure is written.
    expect(await acknowledge(ws, three.bundle.id)).toMatchObject({
      outcome: "acknowledged",
    });
    const url = {
      rule: "new_url",
      paths: ["skills/pdf/SKILL.md"],
      samples: ["a.example"],
    };
    const restep = (findings: (typeof url)[]) =>
      ws.store.restepNotice({
        workspaceId: ws.workspaceId,
        remeasure: planned.remeasure as NonNullable<typeof planned.remeasure>,
        rules: [
          "large_change",
          "scripts_added",
          "description_changed",
          "new_url",
        ],
        findings,
      });
    expect(await restep([url])).toBe(true);
    expect((await ws.skill()).notice).toMatchObject({
      acknowledgedAt: expect.any(Date),
    });
    const large = { rule: "large_change", paths: [], samples: [] };
    expect(await restep([url, large as typeof url])).toBe(true);
    expect((await ws.skill()).notice).toMatchObject({
      to: { versionId: three.bundle.id },
      acknowledgedAt: null,
      acknowledgedBy: null,
      findings: expect.arrayContaining([
        expect.objectContaining({ rule: "large_change" }),
      ]),
    });
  });

  test("an archived version is not the one a rejection measures again", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("Second.", { commit: COMMIT_B });
    const three = await ws.check("Third.", { commit: COMMIT_C });
    const four = await ws.check("Fourth.", { commit: COMMIT_D });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered" ||
      four.outcome !== "registered"
    ) {
      throw new Error(`${one.outcome} ${two.outcome} ${three.outcome}`);
    }
    expect(
      (
        await ws.store.archive({
          receiptId: randomUUID(),
          workspaceId: ws.workspaceId,
          bundleId: three.bundle.id,
          principal: ws.owner.caller,
          managerRoles: EXTENSION_MANAGER_ROLES,
        })
      ).outcome,
    ).toBe("archived");
    await ws.service.review({
      principal: ws.owner.caller,
      bundleId: four.bundle.id,
      review: "rejected",
    });
    expect((await ws.skill()).currentVersionId).toBe(two.bundle.id);
    const rejected = await ws.store.review({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: two.bundle.id,
      review: "rejected",
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    expect(rejected).toMatchObject({ outcome: "reviewed" });
    expect(rejected).not.toHaveProperty("remeasure");
  });

  test("a rejection below the current one after every approved version before it was archived measures again from the archived one, and the warning stays", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("First.\nSecond.", { commit: COMMIT_B });
    const three = await ws.check("First.\nSecond.", {
      commit: COMMIT_C,
      description: "Use for B",
    });
    const four = await ws.check("First.\nSecond.", {
      commit: COMMIT_D,
      description: "Use for C",
    });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered" ||
      four.outcome !== "registered"
    ) {
      throw new Error(`${one.outcome} ${two.outcome} ${three.outcome}`);
    }
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: two.bundle.id },
      to: { versionId: four.bundle.id },
      findings: [{ rule: "description_changed" }],
    });
    for (const bundle of [one.bundle, two.bundle]) {
      expect(
        (
          await ws.store.archive({
            receiptId: randomUUID(),
            workspaceId: ws.workspaceId,
            bundleId: bundle.id,
            principal: ws.owner.caller,
            managerRoles: EXTENSION_MANAGER_ROLES,
          })
        ).outcome,
      ).toBe("archived");
    }
    const rejected = await ws.service.review({
      principal: ws.owner.caller,
      bundleId: three.bundle.id,
      review: "rejected",
    });
    expect(rejected.outcome).toBe("reviewed");
    // Version 4's description still differs from version 2's.
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: two.bundle.id },
      to: { versionId: four.bundle.id },
      findings: [{ rule: "description_changed" }],
    });
  });

  test("a URL a rejected version brought is still told after every approved version before it was archived, measured from the archived one", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("First.\nSee https://a.example/x.", {
      commit: COMMIT_B,
    });
    const three = await ws.check("First.\nSee https://a.example/x.\nMore.", {
      commit: COMMIT_C,
    });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered"
    ) {
      throw new Error(`${one.outcome} ${two.outcome} ${three.outcome}`);
    }
    expect(
      (
        await ws.store.archive({
          receiptId: randomUUID(),
          workspaceId: ws.workspaceId,
          bundleId: one.bundle.id,
          principal: ws.owner.caller,
          managerRoles: EXTENSION_MANAGER_ROLES,
        })
      ).outcome,
    ).toBe("archived");
    await ws.service.review({
      principal: ws.owner.caller,
      bundleId: two.bundle.id,
      review: "rejected",
    });
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: one.bundle.id },
      to: { versionId: three.bundle.id },
      findings: [{ rule: "new_url", samples: ["a.example"] }],
    });
  });

  test("a notice opened again ends at the current version, which a manager can acknowledge", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("Second.", {
      commit: COMMIT_B,
      description: "Use for something else",
    });
    const three = await ws.check("Third.\nSee https://a.example/x.", {
      commit: COMMIT_C,
      description: "Use for something else",
    });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered"
    ) {
      throw new Error("not registered");
    }
    const planned = await ws.store.review({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: two.bundle.id,
      review: "rejected",
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    if (planned.outcome !== "reviewed" || !planned.remeasure) {
      throw new Error(`no plan: ${planned.outcome}`);
    }
    const remeasure = planned.remeasure;
    expect(await acknowledge(ws, three.bundle.id)).toMatchObject({
      outcome: "acknowledged",
    });
    // A version with nothing to tell lands before the measure is written.
    const four = await ws.check("Third.\nSee https://a.example/x.\nMore.", {
      commit: COMMIT_D,
      description: "Use for something else",
    });
    if (four.outcome !== "registered") throw new Error(four.outcome);
    expect(
      await ws.store.restepNotice({
        workspaceId: ws.workspaceId,
        remeasure,
        rules: ["large_change"],
        findings: [{ rule: "large_change", paths: [], samples: [] }],
      }),
    ).toBe(true);
    expect((await ws.skill()).notice).toMatchObject({
      to: { versionId: four.bundle.id },
      acknowledgedAt: null,
    });
    expect(await acknowledge(ws, four.bundle.id)).toMatchObject({
      outcome: "acknowledged",
    });
  });

  test("a rule measured again with no notice open opens one, from the approved version before", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("Second.", { commit: COMMIT_B });
    const three = await ws.check("Third.", { commit: COMMIT_C });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered"
    ) {
      throw new Error("not registered");
    }
    expect((await ws.skill()).notice).toBeNull();
    const planned = await ws.store.review({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: two.bundle.id,
      review: "rejected",
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    if (planned.outcome !== "reviewed" || !planned.remeasure) {
      throw new Error(`no plan: ${planned.outcome}`);
    }
    const remeasure = planned.remeasure;
    expect(
      await ws.store.restepNotice({
        workspaceId: ws.workspaceId,
        remeasure,
        rules: ["large_change"],
        findings: [{ rule: "large_change", paths: [], samples: [] }],
      }),
    ).toBe(true);
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: one.bundle.id },
      to: { versionId: three.bundle.id },
      acknowledgedAt: null,
      findings: [{ rule: "large_change" }],
    });
  });

  test("a rule measured again with no notice open opens one from the archived approved version before, every one before it archived", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("Second.", { commit: COMMIT_B });
    const three = await ws.check("Third.", { commit: COMMIT_C });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered"
    ) {
      throw new Error("not registered");
    }
    expect((await ws.skill()).notice).toBeNull();
    expect(
      (
        await ws.store.archive({
          receiptId: randomUUID(),
          workspaceId: ws.workspaceId,
          bundleId: one.bundle.id,
          principal: ws.owner.caller,
          managerRoles: EXTENSION_MANAGER_ROLES,
        })
      ).outcome,
    ).toBe("archived");
    const planned = await ws.store.review({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: two.bundle.id,
      review: "rejected",
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    if (planned.outcome !== "reviewed" || !planned.remeasure) {
      throw new Error(`no plan: ${planned.outcome}`);
    }
    expect(planned.remeasure.baseline?.id).toBe(one.bundle.id);
    expect(
      await ws.store.restepNotice({
        workspaceId: ws.workspaceId,
        remeasure: planned.remeasure,
        rules: ["large_change"],
        findings: [{ rule: "large_change", paths: [], samples: [] }],
      }),
    ).toBe(true);
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: one.bundle.id },
      to: { versionId: three.bundle.id },
      acknowledgedAt: null,
      findings: [{ rule: "large_change" }],
    });
  });

  test("a URL a rejected version brought is still told when an approved version between it and the current one was archived too", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("First.\nSee https://a.example/x.", {
      commit: COMMIT_B,
    });
    const three = await ws.check("First.\nSee https://a.example/x.\nMore.", {
      commit: COMMIT_C,
    });
    const four = await ws.check(
      "First.\nSee https://a.example/x.\nMore.\nAgain.",
      { commit: COMMIT_D },
    );
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered" ||
      four.outcome !== "registered"
    ) {
      throw new Error(`${one.outcome} ${two.outcome} ${three.outcome}`);
    }
    for (const bundle of [one.bundle, three.bundle]) {
      expect(
        (
          await ws.store.archive({
            receiptId: randomUUID(),
            workspaceId: ws.workspaceId,
            bundleId: bundle.id,
            principal: ws.owner.caller,
            managerRoles: EXTENSION_MANAGER_ROLES,
          })
        ).outcome,
      ).toBe("archived");
    }
    await ws.service.review({
      principal: ws.owner.caller,
      bundleId: two.bundle.id,
      review: "rejected",
    });
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: one.bundle.id },
      to: { versionId: four.bundle.id },
      findings: [{ rule: "new_url", samples: ["a.example"] }],
    });
  });

  test("a rule measured again with no notice open opens one from the archived baseline when an approved version above the rejected one was archived too", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("Second.", { commit: COMMIT_B });
    const three = await ws.check("Third.", { commit: COMMIT_C });
    const four = await ws.check("Fourth.", { commit: COMMIT_D });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered" ||
      four.outcome !== "registered"
    ) {
      throw new Error("not registered");
    }
    expect((await ws.skill()).notice).toBeNull();
    for (const bundle of [one.bundle, three.bundle]) {
      expect(
        (
          await ws.store.archive({
            receiptId: randomUUID(),
            workspaceId: ws.workspaceId,
            bundleId: bundle.id,
            principal: ws.owner.caller,
            managerRoles: EXTENSION_MANAGER_ROLES,
          })
        ).outcome,
      ).toBe("archived");
    }
    const planned = await ws.store.review({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: two.bundle.id,
      review: "rejected",
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    if (planned.outcome !== "reviewed" || !planned.remeasure) {
      throw new Error(`no plan: ${planned.outcome}`);
    }
    expect(planned.remeasure).toMatchObject({
      next: { id: four.bundle.id },
      baseline: { id: one.bundle.id },
    });
    expect(
      await ws.store.restepNotice({
        workspaceId: ws.workspaceId,
        remeasure: planned.remeasure,
        rules: ["large_change"],
        findings: [{ rule: "large_change", paths: [], samples: [] }],
      }),
    ).toBe(true);
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: one.bundle.id },
      to: { versionId: four.bundle.id },
      findings: [{ rule: "large_change" }],
    });
  });

  test("a URL the current version brought back is still told after a rejection below an approved version archived between them, as from that archived version", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.\nSee https://a.example/x.");
    const two = await ws.check("First.\nSee https://a.example/x.\nTwo.", {
      commit: COMMIT_B,
    });
    const three = await ws.check("First.\nTwo.\nThree.", { commit: COMMIT_C });
    const four = await ws.check(
      "First.\nSee https://a.example/x.\nTwo.\nThree.",
      { commit: COMMIT_D },
    );
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered" ||
      four.outcome !== "registered"
    ) {
      throw new Error(`${one.outcome} ${two.outcome} ${three.outcome}`);
    }
    expect((await ws.skill()).notice?.findings).toMatchObject([
      { rule: "new_url", samples: ["a.example"] },
    ]);
    for (const bundle of [one.bundle, three.bundle]) {
      expect(
        (
          await ws.store.archive({
            receiptId: randomUUID(),
            workspaceId: ws.workspaceId,
            bundleId: bundle.id,
            principal: ws.owner.caller,
            managerRoles: EXTENSION_MANAGER_ROLES,
          })
        ).outcome,
      ).toBe("archived");
    }
    await ws.service.review({
      principal: ws.owner.caller,
      bundleId: two.bundle.id,
      review: "rejected",
    });
    // Version 4 against version 3, the nearest approved one not rejected.
    expect((await ws.skill()).notice).toMatchObject({
      to: { versionId: four.bundle.id },
      findings: [{ rule: "new_url", samples: ["a.example"] }],
    });
  });

  test("after every registration, archive and rejection, the current version's warning is what each approved version not rejected brought over the nearest approved one not rejected before it, and an archive takes none away", async () => {
    const ws = await switchedOn();
    type Kept = { id: string; hosts: string[]; rejected: boolean };
    const versions: Kept[] = [];
    const body = (hosts: string[], n: number) =>
      [
        `Revision ${n}.`,
        ...hosts.map((h) => `See https://${h}.example/x.`),
      ].join("\n");
    const told = async () =>
      ((await ws.skill()).notice?.findings ?? [])
        .filter((finding) => finding.rule === "new_url")
        .flatMap((finding) => finding.samples)
        .sort();
    // What the definition says: each version not rejected, up to the
    // current one, against the nearest one not rejected below it.
    const expected = () => {
      const standing = versions.filter((v) => !v.rejected);
      const hosts = new Set<string>();
      for (const [i, v] of standing.entries()) {
        const before = standing[i - 1];
        if (!before) continue;
        for (const h of v.hosts)
          if (!before.hosts.includes(h)) hosts.add(`${h}.example`);
      }
      return [...hosts].sort();
    };
    const steps: (
      | { register: string[] }
      | { archive: number }
      | { reject: number }
    )[] = [
      { register: [] },
      { register: ["a"] },
      { register: ["a", "b"] },
      { register: ["b"] },
      { register: ["a", "b"] },
      { archive: 1 },
      { archive: 3 },
      { reject: 2 },
      { register: ["a", "b", "c"] },
      { archive: 4 },
      { reject: 5 },
      { register: ["c"] },
      { reject: 6 },
    ];
    for (const [n, step] of steps.entries()) {
      const shownBefore = await told();
      if ("register" in step) {
        const result = await ws.check(body(step.register, n), {
          commit: `${String((n % 9) + 1).repeat(39)}${n % 10}`,
        });
        if (result.outcome !== "registered") throw new Error(result.outcome);
        versions.push({
          id: result.bundle.id,
          hosts: step.register,
          rejected: false,
        });
      } else if ("archive" in step) {
        const target = versions[step.archive - 1];
        if (!target) throw new Error("no version");
        expect(
          (
            await ws.store.archive({
              receiptId: randomUUID(),
              workspaceId: ws.workspaceId,
              bundleId: target.id,
              principal: ws.owner.caller,
              managerRoles: EXTENSION_MANAGER_ROLES,
            })
          ).outcome,
        ).toBe("archived");
      } else {
        const target = versions[step.reject - 1];
        if (!target) throw new Error("no version");
        await ws.service.review({
          principal: ws.owner.caller,
          bundleId: target.id,
          review: "rejected",
        });
        target.rejected = true;
      }
      const shown = await told();
      expect({ step: n, shown }).toEqual({ step: n, shown: expected() });
      if ("archive" in step) {
        expect({
          step: n,
          kept: shownBefore.every((h) => shown.includes(h)),
        }).toEqual({ step: n, kept: true });
      }
    }
  });

  test("a URL an archived version brought back over a rejected one is not told when the approved version before the rejected one held it", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.\nSee https://a.example/x.");
    const two = await ws.check("First.\nTwo.", { commit: COMMIT_B });
    const three = await ws.check("First.\nSee https://a.example/x.\nThree.", {
      commit: COMMIT_C,
    });
    const four = await ws.check(
      "First.\nSee https://a.example/x.\nThree.\nFour.",
      { commit: COMMIT_D },
    );
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered" ||
      four.outcome !== "registered"
    ) {
      throw new Error(`${one.outcome} ${two.outcome} ${three.outcome}`);
    }
    expect((await ws.skill()).notice?.findings).toMatchObject([
      { rule: "new_url", samples: ["a.example"] },
    ]);
    for (const bundle of [one.bundle, three.bundle]) {
      expect(
        (
          await ws.store.archive({
            receiptId: randomUUID(),
            workspaceId: ws.workspaceId,
            bundleId: bundle.id,
            principal: ws.owner.caller,
            managerRoles: EXTENSION_MANAGER_ROLES,
          })
        ).outcome,
      ).toBe("archived");
    }
    await ws.service.review({
      principal: ws.owner.caller,
      bundleId: two.bundle.id,
      review: "rejected",
    });
    // Version 3 against version 1 brought no host; version 4 against
    // version 3 none either.
    expect((await ws.skill()).notice).toBeNull();
  });

  test("an archived version whose files cannot be read leaves the notice as it was, the rejected version's step too, and measures when the rejection is sent again", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("First.\nSee https://a.example/x.", {
      commit: COMMIT_B,
    });
    const three = await ws.check("First.\nSee https://a.example/x.\nMore.", {
      commit: COMMIT_C,
    });
    const four = await ws.check(
      "First.\nSee https://a.example/x.\nMore.\nAgain.",
      { commit: COMMIT_D },
    );
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered" ||
      four.outcome !== "registered"
    ) {
      throw new Error(`${one.outcome} ${two.outcome} ${three.outcome}`);
    }
    for (const bundle of [one.bundle, three.bundle]) {
      await ws.store.archive({
        receiptId: randomUUID(),
        workspaceId: ws.workspaceId,
        bundleId: bundle.id,
        principal: ws.owner.caller,
        managerRoles: EXTENSION_MANAGER_ROLES,
      });
    }
    const notice = (await ws.skill()).notice;
    expect(notice?.findings).toMatchObject([
      { rule: "new_url", samples: ["a.example"] },
    ]);
    const get = ws.objects.get;
    ws.objects.get = async (...args) => {
      if (String(args[0]).includes(three.bundle.digest)) {
        throw new Error("object store down");
      }
      return get(...args);
    };
    const reject = () =>
      ws.service.review({
        principal: ws.owner.caller,
        bundleId: two.bundle.id,
        review: "rejected",
      });
    await expect(reject()).rejects.toThrow("object store down");
    expect((await ws.skill()).notice).toEqual(notice);
    ws.objects.get = get;
    expect((await reject()).outcome).toBe("unchanged");
    expect((await ws.skill()).notice).toMatchObject({
      to: { versionId: four.bundle.id },
      findings: [{ rule: "new_url", samples: ["a.example"] }],
    });
  });

  test("an archived first version measured while the next one is archived too writes its measure, so a later read that fails cannot leave the warning gone", async () => {
    const ws = await switchedOn();
    const one = await ws.check("Revision 1.");
    const versions: [string, string][] = [
      ["Revision 2.", COMMIT_B],
      ["Revision 3.", COMMIT_C],
      ["Revision 4.", COMMIT_D],
      ["Revision 5.", "5".repeat(40)],
    ];
    const later = [];
    for (const [body, commit] of versions) {
      const result = await ws.check(`${body}\nSee https://a.example/x.`, {
        commit,
      });
      if (result.outcome !== "registered") throw new Error(result.outcome);
      later.push(result.bundle);
    }
    const [two, three, four] = later;
    if (one.outcome !== "registered" || !two || !three || !four) {
      throw new Error("not registered");
    }
    await ws.store.archive({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: three.id,
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    let reads = 0;
    const get = ws.objects.get;
    ws.objects.get = async (...args) => {
      if (String(args[0]).includes(three.digest)) {
        reads += 1;
        if (reads > 1) throw new Error("object store down");
        await ws.store.archive({
          receiptId: randomUUID(),
          workspaceId: ws.workspaceId,
          bundleId: four.id,
          principal: ws.owner.caller,
          managerRoles: EXTENSION_MANAGER_ROLES,
        });
      }
      return get(...args);
    };
    await ws.service.review({
      principal: ws.owner.caller,
      bundleId: two.id,
      review: "rejected",
    });
    expect(reads).toBe(1);
    expect((await ws.skill()).notice?.findings).toMatchObject([
      { rule: "new_url", samples: ["a.example"] },
    ]);
  });

  test("a URL the current version brought is still told after a rejection whose nearest approved version before it is archived, measured from that archived one and not an older one not archived", async () => {
    const ws = await switchedOn();
    const one = await ws.check("Revision 1.\nSee https://a.example/x.");
    const two = await ws.check("Revision 2.", { commit: COMMIT_B });
    const three = await ws.check("Revision 3.", { commit: COMMIT_C });
    const four = await ws.check("Revision 4.\nSee https://a.example/x.", {
      commit: COMMIT_D,
    });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered" ||
      four.outcome !== "registered"
    ) {
      throw new Error(`${one.outcome} ${two.outcome} ${three.outcome}`);
    }
    expect((await ws.skill()).notice?.findings).toMatchObject([
      { rule: "new_url", samples: ["a.example"] },
    ]);
    expect(
      (
        await ws.store.archive({
          receiptId: randomUUID(),
          workspaceId: ws.workspaceId,
          bundleId: two.bundle.id,
          principal: ws.owner.caller,
          managerRoles: EXTENSION_MANAGER_ROLES,
        })
      ).outcome,
    ).toBe("archived");
    await ws.service.review({
      principal: ws.owner.caller,
      bundleId: three.bundle.id,
      review: "rejected",
    });
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: two.bundle.id },
      to: { versionId: four.bundle.id },
      findings: [{ rule: "new_url", samples: ["a.example"] }],
    });
  });

  test("a measure whose next version was archived meanwhile measures nothing, and the rejected version's warning goes", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("First.\nSee https://a.example/x.", {
      commit: COMMIT_B,
    });
    const three = await ws.check("Third.", { commit: COMMIT_C });
    const four = await ws.check("Fourth.", { commit: COMMIT_D });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered" ||
      four.outcome !== "registered"
    ) {
      throw new Error("not registered");
    }
    expect((await ws.skill()).notice?.findings.map((f) => f.rule)).toEqual([
      "new_url",
    ]);
    const firstPlan = await ws.store.review({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: two.bundle.id,
      review: "rejected",
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    if (firstPlan.outcome !== "reviewed" || !firstPlan.remeasure) {
      throw new Error(`no plan: ${firstPlan.outcome}`);
    }
    expect(
      (
        await ws.store.archive({
          receiptId: randomUUID(),
          workspaceId: ws.workspaceId,
          bundleId: three.bundle.id,
          principal: ws.owner.caller,
          managerRoles: EXTENSION_MANAGER_ROLES,
        })
      ).outcome,
    ).toBe("archived");
    // Measured again from the version after the archived one.
    expect(
      await ws.store.restepNotice({
        workspaceId: ws.workspaceId,
        remeasure: firstPlan.remeasure,
        rules: ["large_change", "description_changed"],
        findings: [{ rule: "large_change", paths: [], samples: [] }],
      }),
    ).toEqual({
      remeasure: expect.objectContaining({
        next: expect.objectContaining({ id: four.bundle.id }),
        baseline: expect.objectContaining({ id: one.bundle.id }),
      }),
    });
    expect((await ws.skill()).notice).toBeNull();
  });

  test("a measure the current version went back below waits past its end, and is told when the content comes forward again", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("Second.", { commit: COMMIT_B });
    const three = await ws.check("Third.", { commit: COMMIT_C });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered"
    ) {
      throw new Error("not registered");
    }
    const firstPlan = await ws.store.review({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: two.bundle.id,
      review: "rejected",
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    if (firstPlan.outcome !== "reviewed" || !firstPlan.remeasure) {
      throw new Error(`no plan: ${firstPlan.outcome}`);
    }
    // Upstream goes back to the first version before the measure is written.
    expect((await ws.check("First.", { commit: COMMIT_D })).outcome).toBe(
      "already_registered",
    );
    expect((await ws.skill()).currentVersionId).toBe(one.bundle.id);
    expect(
      await ws.store.restepNotice({
        workspaceId: ws.workspaceId,
        remeasure: firstPlan.remeasure,
        rules: ["large_change", "description_changed"],
        findings: [{ rule: "large_change", paths: [], samples: [] }],
      }),
    ).toBe(true);
    expect((await ws.skill()).notice).toBeNull();
    expect((await ws.check("Third.", { commit: "e".repeat(40) })).outcome).toBe(
      "already_registered",
    );
    expect((await ws.skill()).notice).toMatchObject({
      to: { versionId: three.bundle.id },
      findings: [{ rule: "large_change" }],
    });
  });

  test("a warning the measure found gone stays gone when the content it measured comes forward again", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("Second.", {
      commit: COMMIT_B,
      description: "Use for something else",
    });
    const three = await ws.check("Third.", { commit: COMMIT_C });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered"
    ) {
      throw new Error("not registered");
    }
    const firstPlan = await ws.store.review({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: two.bundle.id,
      review: "rejected",
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    if (firstPlan.outcome !== "reviewed" || !firstPlan.remeasure) {
      throw new Error(`no plan: ${firstPlan.outcome}`);
    }
    expect((await ws.check("First.", { commit: COMMIT_D })).outcome).toBe(
      "already_registered",
    );
    // Against version 1, version 3 has the same description.
    expect(
      await ws.store.restepNotice({
        workspaceId: ws.workspaceId,
        remeasure: firstPlan.remeasure,
        rules: ["large_change", "description_changed"],
        findings: [],
      }),
    ).toBe(true);
    expect((await ws.check("Third.", { commit: "e".repeat(40) })).outcome).toBe(
      "already_registered",
    );
    expect((await ws.skill()).currentVersionId).toBe(three.bundle.id);
    expect((await ws.skill()).notice).toBeNull();
  });

  test("rejecting the current version moves the notice's end to the one current then, which a manager can acknowledge", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("First.\nSee https://a.example/x.", {
      commit: COMMIT_B,
    });
    const three = await ws.check(
      "First.\nSee https://a.example/x.\nSee https://b.example/y.",
      { commit: COMMIT_C },
    );
    const four = await ws.check(
      "First.\nSee https://a.example/x.\nSee https://b.example/y.\nMore.",
      { commit: COMMIT_D },
    );
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered" ||
      four.outcome !== "registered"
    ) {
      throw new Error("not registered");
    }
    // Upstream goes back to version 3, and a manager rejects it.
    expect(
      (
        await ws.check(
          "First.\nSee https://a.example/x.\nSee https://b.example/y.",
          { commit: "e".repeat(40) },
        )
      ).outcome,
    ).toBe("already_registered");
    await ws.service.review({
      principal: ws.owner.caller,
      bundleId: three.bundle.id,
      review: "rejected",
    });
    expect((await ws.skill()).currentVersionId).toBe(two.bundle.id);
    expect((await ws.skill()).notice).toMatchObject({
      to: { versionId: two.bundle.id },
      findings: [{ rule: "new_url", samples: ["a.example"] }],
    });
    expect(await acknowledge(ws, two.bundle.id)).toMatchObject({
      outcome: "acknowledged",
    });
  });

  test("a measure made void still moves the notice's end off the rejected version", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("First.\nSee https://a.example/x.", {
      commit: COMMIT_B,
    });
    const three = await ws.check(
      "First.\nSee https://a.example/x.\nSee https://b.example/y.",
      { commit: COMMIT_C },
    );
    const four = await ws.check(
      "First.\nSee https://a.example/x.\nSee https://b.example/y.\nMore.",
      { commit: COMMIT_D },
    );
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered" ||
      four.outcome !== "registered"
    ) {
      throw new Error("not registered");
    }
    expect(
      (
        await ws.check(
          "First.\nSee https://a.example/x.\nSee https://b.example/y.",
          { commit: "e".repeat(40) },
        )
      ).outcome,
    ).toBe("already_registered");
    const firstPlan = await ws.store.review({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: three.bundle.id,
      review: "rejected",
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    if (firstPlan.outcome !== "reviewed" || !firstPlan.remeasure) {
      throw new Error(`no plan: ${firstPlan.outcome}`);
    }
    expect(firstPlan.remeasure.next.id).toBe(four.bundle.id);
    expect(
      (
        await ws.store.archive({
          receiptId: randomUUID(),
          workspaceId: ws.workspaceId,
          bundleId: four.bundle.id,
          principal: ws.owner.caller,
          managerRoles: EXTENSION_MANAGER_ROLES,
        })
      ).outcome,
    ).toBe("archived");
    expect(
      await ws.store.restepNotice({
        workspaceId: ws.workspaceId,
        remeasure: firstPlan.remeasure,
        rules: ["large_change", "description_changed"],
        findings: [],
      }),
    ).toBe(false);
    expect((await ws.skill()).notice).toMatchObject({
      to: { versionId: two.bundle.id },
      findings: [{ rule: "new_url", samples: ["a.example"] }],
    });
    expect(await acknowledge(ws, two.bundle.id)).toMatchObject({
      outcome: "acknowledged",
    });
  });

  test("an acknowledged notice whose end moves keeps the findings the manager acknowledged", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("First.\nSee https://a.example/x.", {
      commit: COMMIT_B,
    });
    if (one.outcome !== "registered" || two.outcome !== "registered") {
      throw new Error("not registered");
    }
    expect(await acknowledge(ws, two.bundle.id)).toMatchObject({
      outcome: "acknowledged",
    });
    const three = await ws.check("Third.", { commit: COMMIT_C });
    if (three.outcome !== "registered") throw new Error(three.outcome);
    await ws.service.review({
      principal: ws.owner.caller,
      bundleId: two.bundle.id,
      review: "rejected",
    });
    expect((await ws.skill()).notice).toMatchObject({
      to: { versionId: three.bundle.id },
      acknowledgedAt: expect.any(Date),
      findings: [{ rule: "new_url", samples: ["a.example"] }],
    });
  });

  test("with no current version left, a notice's steps wait for approved content coming forward again", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("First.\nSee https://a.example/x.", {
      commit: COMMIT_B,
    });
    if (one.outcome !== "registered" || two.outcome !== "registered") {
      throw new Error("not registered");
    }
    expect((await ws.check("First.", { commit: COMMIT_C })).outcome).toBe(
      "already_registered",
    );
    const firstPlan = await ws.store.review({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: one.bundle.id,
      review: "rejected",
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    if (firstPlan.outcome !== "reviewed" || !firstPlan.remeasure) {
      throw new Error(`no plan: ${firstPlan.outcome}`);
    }
    expect((await ws.skill()).currentVersionId).toBeNull();
    expect(
      await ws.store.restepNotice({
        workspaceId: ws.workspaceId,
        remeasure: firstPlan.remeasure,
        rules: ["large_change", "description_changed"],
        findings: [],
      }),
    ).toBe(false);
    expect(
      (await ws.check("First.\nSee https://a.example/x.", { commit: COMMIT_D }))
        .outcome,
    ).toBe("already_registered");
    expect((await ws.skill()).currentVersionId).toBe(two.bundle.id);
    expect((await ws.skill()).notice).toMatchObject({
      to: { versionId: two.bundle.id },
      findings: [{ rule: "new_url", samples: ["a.example"] }],
    });
  });

  test("a check of the rejected version with no current version left keeps the approved one's warning", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("First.\nSee https://a.example/x.", {
      commit: COMMIT_B,
    });
    if (one.outcome !== "registered" || two.outcome !== "registered") {
      throw new Error("not registered");
    }
    expect((await ws.check("First.", { commit: COMMIT_C })).outcome).toBe(
      "already_registered",
    );
    await ws.service.review({
      principal: ws.owner.caller,
      bundleId: one.bundle.id,
      review: "rejected",
    });
    expect((await ws.skill()).currentVersionId).toBeNull();
    // The rejected version, still upstream, is checked again.
    expect((await ws.check("First.", { commit: COMMIT_D })).outcome).toBe(
      "withheld",
    );
    expect(
      (
        await ws.check("First.\nSee https://a.example/x.", {
          commit: "e".repeat(40),
        })
      ).outcome,
    ).toBe("already_registered");
    expect((await ws.skill()).notice).toMatchObject({
      to: { versionId: two.bundle.id },
      findings: [{ rule: "new_url", samples: ["a.example"] }],
    });
  });

  test("a baseline archived while the versions are read stays the baseline, and the warning measured from it is told", async () => {
    const ws = await switchedOn();
    const lines = (tag: string) =>
      Array.from({ length: 160 }, (_, i) => `${tag} line ${i}.`).join("\n");
    const one = await ws.check("First.");
    const two = await ws.check("First.\nSecond.", { commit: COMMIT_B });
    const three = await ws.check(`First.\nSecond.\n${lines("a")}`, {
      commit: COMMIT_C,
    });
    const four = await ws.check(
      `First.\nSecond.\n${lines("a")}\n${lines("b")}`,
      { commit: COMMIT_D },
    );
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered" ||
      four.outcome !== "registered"
    ) {
      throw new Error("not registered");
    }
    expect((await ws.skill()).notice).toBeNull();
    // Version 2, the baseline, is archived while the rejection reads.
    const get = ws.objects.get;
    ws.objects.get = async (...args) => {
      ws.objects.get = get;
      await ws.store.archive({
        receiptId: randomUUID(),
        workspaceId: ws.workspaceId,
        bundleId: two.bundle.id,
        principal: ws.owner.caller,
        managerRoles: EXTENSION_MANAGER_ROLES,
      });
      return get(...args);
    };
    await ws.service.review({
      principal: ws.owner.caller,
      bundleId: three.bundle.id,
      review: "rejected",
    });
    // Archiving is storage cleanup: version 4 is still measured from 2.
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: two.bundle.id },
      to: { versionId: four.bundle.id },
      findings: [{ rule: "large_change" }],
    });
  });

  test("a measure whose current version is rejected while it reads still writes, its end at its start until the content comes forward again", async () => {
    const ws = await switchedOn();
    const lines = (tag: string) =>
      Array.from({ length: 160 }, (_, i) => `${tag} line ${i}.`).join("\n");
    const one = await ws.check("First.");
    const two = await ws.check("First.\nSecond.", { commit: COMMIT_B });
    const three = await ws.check(`First.\nSecond.\n${lines("a")}`, {
      commit: COMMIT_C,
    });
    const fourBody = `First.\nSecond.\n${lines("a")}\n${lines("b")}`;
    const four = await ws.check(fourBody, { commit: COMMIT_D });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered" ||
      four.outcome !== "registered"
    ) {
      throw new Error("not registered");
    }
    expect((await ws.skill()).notice).toBeNull();
    // Upstream goes back to the first version.
    expect((await ws.check("First.", { commit: "e".repeat(40) })).outcome).toBe(
      "already_registered",
    );
    expect((await ws.skill()).currentVersionId).toBe(one.bundle.id);
    // The current version is rejected while the rejection of version 3 reads.
    const get = ws.objects.get;
    ws.objects.get = async (...args) => {
      ws.objects.get = get;
      await ws.store.review({
        receiptId: randomUUID(),
        workspaceId: ws.workspaceId,
        bundleId: one.bundle.id,
        review: "rejected",
        principal: ws.owner.caller,
        managerRoles: EXTENSION_MANAGER_ROLES,
      });
      return get(...args);
    };
    await ws.service.review({
      principal: ws.owner.caller,
      bundleId: three.bundle.id,
      review: "rejected",
    });
    expect((await ws.skill()).currentVersionId).toBeNull();
    expect((await ws.check(fourBody, { commit: "f".repeat(40) })).outcome).toBe(
      "already_registered",
    );
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: two.bundle.id },
      to: { versionId: four.bundle.id },
      findings: [{ rule: "large_change" }],
    });
  });

  test("a baseline archived on a read is not read again: the measure from it stands and leaves the warning", async () => {
    const ws = await switchedOn();
    const lines = (tag: string) =>
      Array.from({ length: 160 }, (_, i) => `${tag} line ${i}.`).join("\n");
    const small = ["First.", "Second.", "Third.", "Fourth.", "Fifth."];

    const bodies = [
      ...small.map((_, i) => small.slice(0, i + 1).join("\n")),
      `${small.join("\n")}\n${lines("a")}`,
      `${small.join("\n")}\n${lines("a")}\n${lines("b")}`,
    ];
    const checked = [];
    for (const [i, body] of bodies.entries()) {
      const result = await ws.check(body, { commit: `${i + 1}`.repeat(40) });
      if (result.outcome !== "registered") throw new Error("not registered");
      checked.push(result.bundle);
    }
    const [, two, three, four, five, six, seven] = checked;
    if (!two || !three || !four || !five || !six || !seven) {
      throw new Error("not registered");
    }
    expect((await ws.skill()).notice).toBeNull();
    // A read of version 7 that sees the baseline archived would see the
    // next one archived on the read after it.
    const archives = [five, four, three, two];
    const get = ws.objects.get;
    ws.objects.get = async (...args) => {
      const next = String(args[0]).includes(seven.digest)
        ? archives.shift()
        : undefined;
      if (next) {
        await ws.store.archive({
          receiptId: randomUUID(),
          workspaceId: ws.workspaceId,
          bundleId: next.id,
          principal: ws.owner.caller,
          managerRoles: EXTENSION_MANAGER_ROLES,
        });
      }
      return get(...args);
    };
    await ws.service.review({
      principal: ws.owner.caller,
      bundleId: six.id,
      review: "rejected",
    });
    // One read: version 5 archived is still the baseline.
    expect(archives).toEqual([four, three, two]);
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: five.id },
      to: { versionId: seven.id },
      findings: [{ rule: "large_change" }],
    });
  });

  test("every approved version before the rejected one archived while it reads still opens the warning, from the baseline it measured", async () => {
    const ws = await switchedOn();
    const lines = (tag: string) =>
      Array.from({ length: 160 }, (_, i) => `${tag} line ${i}.`).join("\n");
    const small = ["First.", "Second.", "Third.", "Fourth.", "Fifth."];
    const bodies = [
      ...small.map((_, i) => small.slice(0, i + 1).join("\n")),
      `${small.join("\n")}\n${lines("a")}`,
      `${small.join("\n")}\n${lines("a")}\n${lines("b")}`,
    ];
    const checked = [];
    for (const [i, body] of bodies.entries()) {
      const result = await ws.check(body, { commit: `${i + 1}`.repeat(40) });
      if (result.outcome !== "registered") throw new Error("not registered");
      checked.push(result.bundle);
    }
    const [one, two, three, four, five, six, seven] = checked;
    if (!one || !two || !three || !four || !five || !six || !seven) {
      throw new Error("not registered");
    }
    expect((await ws.skill()).notice).toBeNull();
    // The first read of version 7 sees every approved version before the
    // rejected one archived.
    const archives = [[five, four, three, two, one]];
    const get = ws.objects.get;
    ws.objects.get = async (...args) => {
      const round = String(args[0]).includes(seven.digest)
        ? archives.shift()
        : undefined;
      for (const bundle of round ?? []) {
        await ws.store.archive({
          receiptId: randomUUID(),
          workspaceId: ws.workspaceId,
          bundleId: bundle.id,
          principal: ws.owner.caller,
          managerRoles: EXTENSION_MANAGER_ROLES,
        });
      }
      return get(...args);
    };
    await ws.service.review({
      principal: ws.owner.caller,
      bundleId: six.id,
      review: "rejected",
    });
    expect(archives).toEqual([]);
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: five.id },
      to: { versionId: seven.id },
      findings: [{ rule: "large_change" }],
    });
  });

  test("a baseline rejected on every read reaches the last round, which still writes the warning", async () => {
    const ws = await switchedOn();
    const lines = (tag: string) =>
      Array.from({ length: 160 }, (_, i) => `${tag} line ${i}.`).join("\n");
    const small = ["First.", "Second.", "Third.", "Fourth.", "Fifth."];
    const bodies = [
      ...small.map((_, i) => small.slice(0, i + 1).join("\n")),
      `${small.join("\n")}\n${lines("a")}`,
      `${small.join("\n")}\n${lines("a")}\n${lines("b")}`,
    ];
    const checked = [];
    for (const [i, body] of bodies.entries()) {
      const result = await ws.check(body, { commit: `${i + 1}`.repeat(40) });
      if (result.outcome !== "registered") throw new Error("not registered");
      checked.push(result.bundle);
    }
    const [one, two, three, four, five, six, seven] = checked;
    if (!one || !two || !three || !four || !five || !six || !seven) {
      throw new Error("not registered");
    }
    expect((await ws.skill()).notice).toBeNull();
    // Each read of version 7 sees the baseline rejected, so no round's plan
    // still stands when it writes.
    const rejections = [five, four, three, two];
    const get = ws.objects.get;
    ws.objects.get = async (...args) => {
      const next = String(args[0]).includes(seven.digest)
        ? rejections.shift()
        : undefined;
      if (next) {
        await ws.store.review({
          receiptId: randomUUID(),
          workspaceId: ws.workspaceId,
          bundleId: next.id,
          review: "rejected",
          principal: ws.owner.caller,
          managerRoles: EXTENSION_MANAGER_ROLES,
        });
      }
      return get(...args);
    };
    await ws.service.review({
      principal: ws.owner.caller,
      bundleId: six.id,
      review: "rejected",
    });
    expect(rejections).toEqual([]);
    // The last round measured from version 2 (323 changed lines; 324 from
    // version 1); the notice starts at the baseline left when it writes.
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: one.id },
      to: { versionId: seven.id },
      findings: [{ rule: "large_change", samples: ["323"] }],
    });
  });

  test("an acknowledged notice whose end was rejected, measured again with nothing new, stays acknowledged through the next version", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("First.\nSee https://a.example/x.", {
      commit: COMMIT_B,
    });
    if (one.outcome !== "registered" || two.outcome !== "registered") {
      throw new Error("not registered");
    }
    expect(await acknowledge(ws, two.bundle.id)).toMatchObject({
      outcome: "acknowledged",
    });
    const three = await ws.check("Third.\nSee https://a.example/x.", {
      commit: COMMIT_C,
    });
    if (three.outcome !== "registered") throw new Error(three.outcome);
    // Against version 1, version 3 brings the URL version 2 did.
    await ws.service.review({
      principal: ws.owner.caller,
      bundleId: two.bundle.id,
      review: "rejected",
    });
    expect((await ws.skill()).notice).toMatchObject({
      to: { versionId: three.bundle.id },
      acknowledgedAt: expect.any(Date),
    });
    const four = await ws.check("Fourth.\nSee https://a.example/x.", {
      commit: COMMIT_D,
    });
    if (four.outcome !== "registered") throw new Error(four.outcome);
    expect((await ws.skill()).notice).toMatchObject({
      acknowledgedAt: expect.any(Date),
    });
  });

  test("a rule measured from before the notice's start widens it there and opens it again", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("Second.", { commit: COMMIT_B });
    const three = await ws.check("Third.", { commit: COMMIT_C });
    const four = await ws.check("Third.\nSee https://a.example/x.", {
      commit: COMMIT_D,
    });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered" ||
      four.outcome !== "registered"
    ) {
      throw new Error("not registered");
    }
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: three.bundle.id },
      to: { versionId: four.bundle.id },
    });
    expect(await acknowledge(ws, four.bundle.id)).toMatchObject({
      outcome: "acknowledged",
    });
    const firstPlan = await ws.store.review({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: two.bundle.id,
      review: "rejected",
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    if (firstPlan.outcome !== "reviewed" || !firstPlan.remeasure) {
      throw new Error(`no plan: ${firstPlan.outcome}`);
    }
    expect(
      await ws.store.restepNotice({
        workspaceId: ws.workspaceId,
        remeasure: firstPlan.remeasure,
        rules: ["large_change", "description_changed"],
        findings: [{ rule: "large_change", paths: [], samples: [] }],
      }),
    ).toBe(true);
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: one.bundle.id },
      to: { versionId: four.bundle.id },
      acknowledgedAt: null,
      findings: expect.arrayContaining([
        expect.objectContaining({ rule: "large_change" }),
      ]),
    });
  });

  test("a rule the acknowledged notice told keeps it acknowledged after the step that told it is gone", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("Second.", {
      commit: COMMIT_B,
      description: "Use for something else",
    });
    const three = await ws.check("Third.", {
      commit: COMMIT_C,
      description: "Use for something else",
    });
    const four = await ws.check("Fourth.", {
      commit: COMMIT_D,
      description: "Use for something else",
    });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered" ||
      four.outcome !== "registered"
    ) {
      throw new Error("not registered");
    }
    expect(await acknowledge(ws, four.bundle.id)).toMatchObject({
      outcome: "acknowledged",
    });
    // Measured again with nothing to tell, version 2's step goes.
    const firstPlan = await ws.store.review({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: two.bundle.id,
      review: "rejected",
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    if (firstPlan.outcome !== "reviewed" || !firstPlan.remeasure) {
      throw new Error(`no plan: ${firstPlan.outcome}`);
    }
    expect(
      await ws.store.restepNotice({
        workspaceId: ws.workspaceId,
        remeasure: firstPlan.remeasure,
        rules: ["large_change", "description_changed"],
        findings: [],
      }),
    ).toBe(true);
    const secondPlan = await ws.store.review({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: three.bundle.id,
      review: "rejected",
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    if (secondPlan.outcome !== "reviewed" || !secondPlan.remeasure) {
      throw new Error(`no plan: ${secondPlan.outcome}`);
    }
    expect(
      await ws.store.restepNotice({
        workspaceId: ws.workspaceId,
        remeasure: secondPlan.remeasure,
        rules: ["large_change", "description_changed"],
        findings: [
          {
            rule: "description_changed",
            paths: ["skills/pdf/SKILL.md"],
            samples: [],
          },
        ],
      }),
    ).toBe(true);
    expect((await ws.skill()).notice).toMatchObject({
      acknowledgedAt: expect.any(Date),
    });
  });

  test("rejecting the current version with no version after it takes out the step of an earlier rejection too", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("Second.", {
      commit: COMMIT_B,
      description: "Use for something else",
    });
    const three = await ws.check("Third.", {
      commit: COMMIT_C,
      description: "Use for something else",
    });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered"
    ) {
      throw new Error("not registered");
    }
    const planned = await ws.store.review({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: two.bundle.id,
      review: "rejected",
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    if (planned.outcome !== "reviewed" || !planned.remeasure) {
      throw new Error(`no plan: ${planned.outcome}`);
    }
    const remeasure = planned.remeasure;
    expect(remeasure.next.id).toBe(three.bundle.id);
    // Version 3, current, is rejected before version 2's measure is written.
    await ws.service.review({
      principal: ws.owner.caller,
      bundleId: three.bundle.id,
      review: "rejected",
    });
    expect((await ws.skill()).currentVersionId).toBe(one.bundle.id);
    // A version with version 1's description tells nothing version 2 did.
    const four = await ws.check("Fourth.", { commit: COMMIT_D });
    if (four.outcome !== "registered") throw new Error(four.outcome);
    expect((await ws.skill()).notice).toBeNull();
  });

  test("a rejection that lands while the next version is judged leaves that version to be judged again, and its notice holds none of the rejected one's findings", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("See https://a.example/x.", {
      commit: COMMIT_B,
    });
    const three = await ws.check(
      "See https://a.example/x.\nThe system prompt is below.",
      { commit: COMMIT_C },
    );
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered"
    ) {
      throw new Error(`${one.outcome} ${two.outcome} ${three.outcome}`);
    }
    ws.state.meanwhile = () =>
      ws.store.review({
        receiptId: randomUUID(),
        workspaceId: ws.workspaceId,
        bundleId: three.bundle.id,
        review: "rejected",
        principal: ws.owner.caller,
        managerRoles: EXTENSION_MANAGER_ROLES,
      });
    const body = "See https://a.example/x and https://c.example/z.";
    const raced = await ws.check(body, { commit: COMMIT_D });
    expect(raced.outcome).toBe("baseline_changed");
    expect((await ws.skill()).notice).toMatchObject({
      to: { versionId: two.bundle.id },
      findings: [{ rule: "new_url", samples: ["a.example"] }],
    });
    const four = await ws.check(body, { commit: COMMIT_D });
    if (four.outcome !== "registered") throw new Error(four.outcome);
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: one.bundle.id },
      to: { versionId: four.bundle.id },
      findings: [{ rule: "new_url", samples: ["a.example", "c.example"] }],
    });
  });

  test("one whose content goes back and comes forward again tells what it told before", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("See https://a.example/x.", {
      commit: COMMIT_B,
    });
    const body3 = "See https://a.example/x.\nThe system prompt is below.";
    const three = await ws.check(body3, { commit: COMMIT_C });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered"
    ) {
      throw new Error(`${one.outcome} ${two.outcome} ${three.outcome}`);
    }
    const rulesOf = async () =>
      (await ws.skill()).notice?.findings.map((finding) => finding.rule);
    expect(await rulesOf()).toEqual(["new_url", "instruction_like"]);
    // Back to the second version: only what it brought.
    expect(
      (await ws.check("See https://a.example/x.", { commit: COMMIT_D }))
        .outcome,
    ).toBe("already_registered");
    expect(await rulesOf()).toEqual(["new_url"]);
    // Back to where it started: nothing to tell, nothing to acknowledge.
    expect((await ws.check("First.", { commit: "f".repeat(40) })).outcome).toBe(
      "already_registered",
    );
    expect((await ws.skill()).notice).toBeNull();
    expect(await acknowledge(ws, one.bundle.id)).toEqual({
      outcome: "no_notice",
    });
    // Forward to the third again, which the gate does not judge twice.
    expect((await ws.check(body3, { commit: "9".repeat(40) })).outcome).toBe(
      "already_registered",
    );
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: one.bundle.id },
      to: { versionId: three.bundle.id },
    });
    expect(await rulesOf()).toEqual(["new_url", "instruction_like"]);
    expect(await acknowledge(ws, three.bundle.id)).toMatchObject({
      outcome: "acknowledged",
    });
    expect((await ws.receiptsOf()).at(-1)).toMatchObject({
      result: { range: "v1...v3", rules: ["new_url", "instruction_like"] },
    });
  });

  test("one acknowledged part way, whose content then comes forward again, tells only what was not acknowledged", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("See https://a.example/x.", {
      commit: COMMIT_B,
    });
    const body3 = "See https://a.example/x.\nThe system prompt is below.";
    const three = await ws.check(body3, { commit: COMMIT_C });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered"
    ) {
      throw new Error(`${one.outcome} ${two.outcome} ${three.outcome}`);
    }
    expect(
      (await ws.check("See https://a.example/x.", { commit: COMMIT_D }))
        .outcome,
    ).toBe("already_registered");
    expect(await acknowledge(ws, two.bundle.id)).toMatchObject({
      outcome: "acknowledged",
    });
    expect((await ws.receiptsOf()).at(-1)).toMatchObject({
      result: { range: "v1...v2", rules: ["new_url"] },
    });
    expect((await ws.check(body3, { commit: "9".repeat(40) })).outcome).toBe(
      "already_registered",
    );
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: two.bundle.id },
      to: { versionId: three.bundle.id },
      findings: [{ rule: "instruction_like" }],
      acknowledgedAt: null,
    });
    expect(await acknowledge(ws, three.bundle.id)).toMatchObject({
      outcome: "acknowledged",
    });
    expect((await ws.receiptsOf()).at(-1)).toMatchObject({
      result: { range: "v2...v3", rules: ["instruction_like"] },
    });
  });

  test("one whose start a manager rejects keeps what its later versions told", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("Second.", { commit: COMMIT_B });
    const three = await ws.check("Second. See https://a.example/x.", {
      commit: COMMIT_C,
    });
    const body4 =
      "Second. See https://a.example/x.\nThe system prompt is below.";
    const four = await ws.check(body4, { commit: COMMIT_D });
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered" ||
      four.outcome !== "registered"
    ) {
      throw new Error(
        `${one.outcome} ${two.outcome} ${three.outcome} ${four.outcome}`,
      );
    }
    // Back to the third version, then its start taken back.
    expect(
      (
        await ws.check("Second. See https://a.example/x.", {
          commit: "9".repeat(40),
        })
      ).outcome,
    ).toBe("already_registered");
    const rejected = await ws.store.review({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: two.bundle.id,
      review: "rejected",
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    expect(rejected.outcome).toBe("reviewed");
    // Forward to the fourth again, which the gate does not judge twice.
    expect((await ws.check(body4, { commit: "8".repeat(40) })).outcome).toBe(
      "already_registered",
    );
    expect((await ws.skill()).notice).toMatchObject({
      from: { versionId: two.bundle.id },
      to: { versionId: four.bundle.id },
    });
    expect(
      (await ws.skill()).notice?.findings.map((finding) => finding.rule),
    ).toEqual(["new_url", "instruction_like"]);
  });

  test("a version acknowledged and then rejected leaves nothing it told for the next version's notice", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("See https://a.example/x.", {
      commit: COMMIT_B,
    });
    const three = await ws.check(
      "See https://a.example/x.\nThe system prompt is below.",
      { commit: COMMIT_C },
    );
    if (
      one.outcome !== "registered" ||
      two.outcome !== "registered" ||
      three.outcome !== "registered"
    ) {
      throw new Error(`${one.outcome} ${two.outcome} ${three.outcome}`);
    }
    expect(await acknowledge(ws, three.bundle.id)).toMatchObject({
      outcome: "acknowledged",
    });
    const rejected = await ws.store.review({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: three.bundle.id,
      review: "rejected",
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    expect(rejected.outcome).toBe("reviewed");
    // Nothing new against the second version.
    const four = await ws.check("See https://a.example/x. Again.", {
      commit: COMMIT_D,
    });
    if (four.outcome !== "registered") throw new Error(four.outcome);
    expect((await ws.skill()).notice).toMatchObject({
      to: { versionId: three.bundle.id },
      acknowledgedAt: expect.any(Date),
    });
  });

  test("one whose first version a manager rejects still tells what the next one brought", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("See https://a.example/x.", {
      commit: COMMIT_B,
    });
    if (one.outcome !== "registered" || two.outcome !== "registered") {
      throw new Error(`${one.outcome} ${two.outcome}`);
    }
    const rejected = await ws.store.review({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: one.bundle.id,
      review: "rejected",
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    expect(rejected.outcome).toBe("reviewed");
    // The gate measures it from the second version: nothing new.
    const three = await ws.check("See https://a.example/x. More.", {
      commit: COMMIT_C,
    });
    if (three.outcome !== "registered") throw new Error(three.outcome);
    expect((await ws.skill()).notice).toMatchObject({
      to: { versionId: three.bundle.id },
      findings: [{ rule: "new_url", samples: ["a.example"] }],
      acknowledgedAt: null,
    });
  });

  test("is refused for a skill without one, a removed repository and a member", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    if (one.outcome !== "registered") throw new Error(one.outcome);
    expect(await acknowledge(ws, one.bundle.id)).toEqual({
      outcome: "no_notice",
    });
    const member = await person(ws.workspaceId, "member");
    expect(
      await ws.repositories.acknowledge({
        ...ws.managed(),
        principal: member.caller,
        id: ws.id,
        skillId: ws.skillId,
        versionId: one.bundle.id,
      }),
    ).toEqual({ outcome: "outranked" });
    await ws.repositories.remove({ ...ws.managed(), id: ws.id });
    expect(await acknowledge(ws, one.bundle.id)).toEqual({
      outcome: "removed",
    });
  });
});

describe("who uses a repository's skills", () => {
  test("agents with it required or optional, and sessions not ended that started with any of its versions, each once", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("Second.", { commit: COMMIT_B });
    if (one.outcome !== "registered" || two.outcome !== "registered") {
      throw new Error(`${one.outcome} ${two.outcome}`);
    }
    const empty = await ws.repositories.usage(ws.workspaceId, ws.id);
    expect(empty).toEqual({
      agents: 0,
      sessions: 0,
      skills: [{ skillId: ws.skillId, agents: 0, sessions: 0 }],
    });
    await fixtureRelease(db, ws.workspaceId);
    const [agent] = await db
      .select({ id: agents.id })
      .from(agents)
      .where(eq(agents.workspaceId, ws.workspaceId));
    if (!agent) throw new Error("no fixture agent");
    const attached = await ws.store.recordAttachment({
      receiptId: randomUUID(),
      workspaceId: ws.workspaceId,
      bundleId: two.bundle.id,
      scope: "agent",
      agentId: agent.id,
      mode: "required",
      kind: "attach",
      principal: ws.owner.caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    expect(attached.outcome).toBe("recorded");
    const session = async (status: string, bundleIds: string[]) => {
      const id = randomUUID();
      await db.insert(schema.sessions).values({
        id,
        ownerId: ws.workspaceId,
        workspaceId: ws.workspaceId,
        title: "t",
        repoUrl: "https://example.invalid/app.git",
        branch: "main",
        createdByUserId: ws.owner.userId,
        status,
        extensions: bundleIds.map((bundleId) => ({
          bundle_id: bundleId,
          name: "pdf",
        })),
      } as typeof schema.sessions.$inferInsert);
      return id;
    };
    // Two live sessions on the two versions, one on both, and one ended.
    await session("running", [one.bundle.id]);
    await session("queued", [one.bundle.id, two.bundle.id]);
    await session("stopped", [two.bundle.id]);
    await session("running", [randomUUID()]);
    expect(await ws.repositories.usage(ws.workspaceId, ws.id)).toEqual({
      agents: 1,
      sessions: 2,
      skills: [{ skillId: ws.skillId, agents: 1, sessions: 2 }],
    });
    // An archived agent uses nothing.
    await db
      .update(agents)
      .set({ status: "archived" })
      .where(eq(agents.id, agent.id));
    expect((await ws.repositories.usage(ws.workspaceId, ws.id))?.agents).toBe(
      0,
    );
    // A removed repository still answers: its sessions keep their versions.
    await ws.repositories.remove({ ...ws.managed(), id: ws.id });
    expect((await ws.repositories.usage(ws.workspaceId, ws.id))?.sessions).toBe(
      2,
    );
    expect(
      await ws.repositories.usage(ws.workspaceId, randomUUID()),
    ).toBeNull();
  });
});
