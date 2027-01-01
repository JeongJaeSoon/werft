import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole, type WorkspaceRole } from "@werft-ai/contracts";
import {
  type AttachedVersion,
  type BundleInputFile,
  callerFor,
  createExtensionBundleService,
  type ExtensionBundleStore,
  gateSkillVersion,
  plainTextHostExtractor,
  type RepositorySkillGate,
  repositoryVersionUsable,
  resolveSessionExtensions,
  type SecretFinding,
  type Seen,
  type SkillListingEntry,
  type SkillRepositorySkillCheck,
  type SkillRepositoryTrigger,
} from "@werft-ai/platform";
import { inProcessSkillGate } from "@werft-ai/platform/testing/skill-gate";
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
import { receiptFromRow } from "../../sessions/receipt-reads.ts";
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
  });
  const first = await repositories.register({
    ...managed(),
    id: randomUUID(),
    url: "https://github.com/anthropics/skills",
    github: { repositoryId: 7, repository: "anthropics/skills", ownerId: 70 },
    sourceNames: ["skills"],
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
async function switchedOn(dir = "pdf") {
  const ws = await registered([entry(`skills/${dir}`)]);
  const on = await ws.turn(true, `skills/${dir}`);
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
    allowedHosts: async () => new Set(),
    pythonModules: async () => null,
  };
  const objects = createMemoryCheckpointObjectStore();
  const service = createExtensionBundleService({
    store: raced,
    objects,
    hosts: plainTextHostExtractor,
    gate,
  });
  const skillId = (await ws.skill(`skills/${dir}`)).id;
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
      name: `skills:${over.name ?? dir}`,
      slug: "skills",
      files: files(over.name ?? dir, body, over.description),
      label: `skills:${over.name ?? dir}`,
      source: "github",
      skill: true,
      git: {
        location: {
          repositoryId: 7,
          path: over.path ?? `skills/${dir}`,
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
  const lastCheck = async () => (await ws.skill(`skills/${dir}`)).lastCheck;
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

type Checked = Awaited<ReturnType<typeof switchedOn>>;

const decide = (
  ws: Checked,
  bundleId: string,
  review: "approved" | "rejected",
  checkedAt?: string,
) =>
  ws.store.review({
    receiptId: randomUUID(),
    workspaceId: ws.workspaceId,
    bundleId,
    review,
    ...(checkedAt === undefined ? {} : { checkedAt }),
    principal: ws.owner.caller,
  });

async function approve(ws: Checked, bundleId: string) {
  const approved = await decide(ws, bundleId, "approved");
  if (approved.outcome !== "reviewed") throw new Error(approved.outcome);
  return approved.bundle;
}

/** One check's write that stores a new version. */
async function written(
  ws: Checked,
  body: string,
  over?: Parameters<Checked["check"]>[1],
) {
  const result = await ws.check(body, over);
  if (result.outcome !== "registered") throw new Error(result.outcome);
  return result.bundle;
}

async function agentOf(ws: Checked) {
  await fixtureRelease(db, ws.workspaceId);
  const [agent] = await db
    .select({ id: agents.id })
    .from(agents)
    .where(eq(agents.workspaceId, ws.workspaceId));
  if (!agent) throw new Error("no fixture agent");
  const attach = async (
    bundleId: string,
    mode: "required" | "forbidden",
    follow = false,
    seen?: Seen<AttachedVersion | null>,
  ) =>
    (
      await ws.store.recordAttachment({
        receiptId: randomUUID(),
        workspaceId: ws.workspaceId,
        bundleId,
        scope: "agent",
        agentId: agent.id,
        mode,
        follow,
        kind: "attach",
        principal: ws.owner.caller,
        ...(seen && { seen }),
      })
    ).outcome;
  const listed = () =>
    ws.store.listAttachments({
      workspaceId: ws.workspaceId,
      agentId: agent.id,
    });
  return { id: agent.id, attach, listed };
}

/** Version 1 approved and current; version 2 waiting, as a host from before this release leaves one: no gate's record. */
async function withOldPending() {
  const ws = await switchedOn();
  const one = await approve(ws, (await written(ws, "First.")).id);
  const two = await written(ws, "Second.", { commit: COMMIT_B });
  await db
    .update(extensionBundles)
    .set({ gate: null })
    .where(eq(extensionBundles.id, two.id));
  return { ...ws, one, two };
}

/** Stamps a version as an earlier host's gate left it: approved and current with no person behind it. */
const autoApproved = (bundleId: string, current = true) =>
  db
    .update(extensionBundles)
    .set({
      review: "approved",
      current,
      reviewedBy: null,
      reviewedAt: AT,
      gate: null,
      gateAutoApproved: true,
    })
    .where(eq(extensionBundles.id, bundleId));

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
          name: "skills:pdf",
          ref: "main",
          commit: COMMIT_A,
          tree_sha: TREE,
          license: { repository: "Apache-2.0", skill: "MIT" },
        },
      },
      {
        id: off.receiptId,
        operation: "set_skill_repository_switch",
        result: { action: "off", skill_id: before.id, name: "skills:pdf" },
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
      gate: inProcessSkillGate(),
    });
    // An upload's own name has no source; it shares only the directory's.
    const bare = await uploads.register({
      principal: ws.owner.caller,
      slug: "pdf",
      files: files("pdf", "Mine."),
      label: "pdf",
      source: "upload",
      skill: true,
    });
    expect(bare.outcome).toBe("registered");
    const upload = await uploads.register({
      principal: ws.owner.caller,
      name: "skills:pdf",
      slug: "skills",
      files: files("pdf", "Mine."),
      label: "skills:pdf",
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

  test("on is refused for skills:skills while an upload holds skills: the engine calls both skills:skills", async () => {
    const ws = await registered([entry("skills/pdf"), entry("skills/skills")]);
    const uploads = createExtensionBundleService({
      store: createPostgresExtensionBundleStore(db),
      objects: createMemoryCheckpointObjectStore(),
      hosts: plainTextHostExtractor,
      gate: inProcessSkillGate(),
    });
    const bare = await uploads.register({
      principal: ws.owner.caller,
      slug: "skills",
      files: files("skills", "Mine."),
      label: "skills",
      source: "upload",
      skill: true,
    });
    expect(bare.outcome).toBe("registered");
    expect(await ws.turn(true, "skills/skills")).toEqual({
      outcome: "name_conflict",
      owner: "upload",
    });
    expect((await ws.skill("skills/skills")).enabled).toBe(false);
    // skills:pdf is no name of the upload's.
    expect((await ws.turn(true)).outcome).toBe("updated");
  });

  test("a bare skills registered after skills:skills was switched on, before its first version, holds the engine's name: the check switches skills:skills off", async () => {
    const ws = await switchedOn("skills");
    const uploads = createExtensionBundleService({
      store: createPostgresExtensionBundleStore(db),
      objects: createMemoryCheckpointObjectStore(),
      hosts: plainTextHostExtractor,
      gate: inProcessSkillGate(),
    });
    const bare = await uploads.register({
      principal: ws.owner.caller,
      slug: "skills",
      files: files("skills", "Mine."),
      label: "skills",
      source: "upload",
      skill: true,
    });
    expect(bare.outcome).toBe("registered");
    expect(await ws.check("First.")).toEqual({ outcome: "name_conflict" });
    expect((await ws.skill("skills/skills")).enabled).toBe(false);
    expect(await ws.versions()).toHaveLength(1);
  });

  test("the same bytes under another workspace name are that skill's: a check is a name conflict, an upload is refused", async () => {
    const ws = await switchedOn();
    const uploads = createExtensionBundleService({
      store: createPostgresExtensionBundleStore(db),
      objects: createMemoryCheckpointObjectStore(),
      hosts: plainTextHostExtractor,
      gate: inProcessSkillGate(),
    });
    // As the migration left a repository skill: renamed, its plugin kept.
    const kept = await uploads.register({
      principal: ws.owner.caller,
      name: "older:pdf",
      slug: "skills",
      files: files("pdf", "First."),
      label: "older:pdf",
      source: "upload",
      skill: true,
    });
    expect(kept.outcome).toBe("registered");
    expect(await ws.check("First.")).toEqual({ outcome: "name_conflict" });
    expect((await ws.skill()).enabled).toBe(false);
    expect(
      await uploads.register({
        principal: ws.owner.caller,
        name: "other:pdf",
        slug: "skills",
        files: files("pdf", "First."),
        label: "other:pdf",
        source: "upload",
        skill: true,
      }),
    ).toEqual({ outcome: "source_mismatch" });
  });

  test.each([
    "turned off by hand",
    "its repository removed and registered again",
  ] as const)(
    "an update whose bytes another name's version carries is a name conflict for that check alone: the switch and the current version stay; %s, that check is not why it is off",
    async (how) => {
      const ws = await switchedOn();
      const first = await written(ws, "First.");
      await approve(ws, first.id);
      const uploads = createExtensionBundleService({
        store: createPostgresExtensionBundleStore(db),
        objects: createMemoryCheckpointObjectStore(),
        hosts: plainTextHostExtractor,
        gate: inProcessSkillGate(),
      });
      const kept = await uploads.register({
        principal: ws.owner.caller,
        name: "older:pdf",
        slug: "skills",
        files: files("pdf", "Second."),
        label: "older:pdf",
        source: "upload",
        skill: true,
      });
      expect(kept.outcome).toBe("registered");
      expect(await ws.check("Second.", { commit: COMMIT_B })).toEqual({
        outcome: "name_conflict",
      });
      expect((await ws.skill()).enabled).toBe(true);
      expect(await ws.lastCheck()).toMatchObject({
        result: "name_conflict",
        versionId: null,
      });
      expect(
        (await ws.versions()).find((one) => one.id === first.id),
      ).toMatchObject({ current: true });
      if (how === "turned off by hand") {
        const off = await ws.turn(false);
        if (off.outcome !== "updated") throw new Error(off.outcome);
      } else {
        const removed = await ws.repositories.remove({
          ...ws.managed(),
          id: ws.id,
        });
        if (removed.outcome !== "removed") throw new Error(removed.outcome);
        const back = await ws.repositories.register({
          ...ws.managed(),
          id: randomUUID(),
          url: "https://github.com/anthropics/skills",
          github: {
            repositoryId: 7,
            repository: "anthropics/skills",
            ownerId: 70,
          },
          sourceNames: ["skills"],
          ref: "main",
          connectionId: ws.connectionId,
          installationId: 40,
          access: "public",
          read: {
            discovery: "folders" as const,
            plugins: [],
            commit: COMMIT_B,
            license: "Apache-2.0",
            entries: [entry("skills/pdf")],
          },
          at: AT,
        });
        if (back.outcome !== "restored") throw new Error(back.outcome);
      }
      expect(await ws.skill()).toMatchObject({
        enabled: false,
        lastCheck: null,
      });
    },
  );

  test("an upload of skills is refused while the repository's skills:skills holds the engine's name", async () => {
    const ws = await registered([entry("skills/skills")]);
    await client.query(
      `INSERT INTO skill_git_sources (workspace_id, name, connection_id, installation_id,
         access, repository_id, repository, path, ref, sync_enabled, repository_source_id, created_by)
       VALUES ($1, 'skills:skills', $2, 40, 'public', 7, 'anthropics/skills', 'skills/skills',
         'main', false, $3, $4)`,
      [ws.workspaceId, ws.connectionId, ws.id, ws.owner.userId],
    );
    const uploads = createExtensionBundleService({
      store: createPostgresExtensionBundleStore(db),
      objects: createMemoryCheckpointObjectStore(),
      hosts: plainTextHostExtractor,
      gate: inProcessSkillGate(),
    });
    const upload = (slug: string) =>
      uploads.register({
        principal: ws.owner.caller,
        slug,
        files: files(slug, "Mine."),
        label: slug,
        source: "upload",
        skill: true,
      });
    expect(await upload("skills")).toEqual({ outcome: "source_mismatch" });
    expect((await upload("docx")).outcome).toBe("registered");
  });
});

describe("a version a check writes", () => {
  test("the first one waits for a manager with the gate's record; approved by whoever switched it on, it is current, with a receipt naming the commit and the baseline", async () => {
    const ws = await switchedOn();
    const first = await written(ws, "First.");
    expect(first).toMatchObject({
      name: "skills:pdf",
      version: 1,
      review: "pending",
      current: false,
      registeredBy: ws.owner.userId,
      reviewedBy: null,
      gateAutoApproved: false,
      gate: {
        digest: first.digest,
        baselineId: null,
        generation: 1,
        grantId: ws.grantId,
        treeSha: TREE,
        commit: COMMIT_A,
      },
    });
    expect(
      await db
        .select()
        .from(skillGitSources)
        .where(eq(skillGitSources.workspaceId, ws.workspaceId)),
    ).toMatchObject([
      {
        name: "skills:pdf",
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
      skillName: "skills:pdf",
      currentVersionId: null,
      lastCheck: { result: "passed", versionId: first.id, commit: COMMIT_A },
    });
    expect((await ws.receiptsOf()).slice(2)).toMatchObject([
      {
        operation: "register_extension",
        result: {
          name: "skills:pdf",
          version: 1,
          by: "sync",
          basis: "repository",
        },
      },
    ]);

    // The one who switched it on registered it, and still approves it.
    expect(await decide(ws, first.id, "approved")).toMatchObject({
      outcome: "reviewed",
      selfReview: false,
      bundle: { review: "approved", current: true },
    });
    expect(await ws.versions()).toMatchObject([
      {
        version: 1,
        review: "approved",
        current: true,
        reviewedBy: ws.owner.userId,
      },
    ]);
    expect((await ws.skill()).currentVersionId).toBe(first.id);
    expect((await ws.receiptsOf()).at(-1)).toMatchObject({
      operation: "approve_extension",
      result: {
        from: "pending",
        review: "approved",
        basis: "repository",
        skill_repository_id: ws.id,
        repository_id: 7,
        commit: COMMIT_A,
        baseline_id: null,
        license: { repository: "Apache-2.0", skill: "MIT" },
        current: { from: null, to: 1 },
      },
    });
  });

  test("an update waits while the current version stays in use; approved, it takes its place", async () => {
    const ws = await switchedOn();
    const one = await approve(ws, (await written(ws, "First.")).id);
    const two = await written(ws, "Second.", { commit: COMMIT_B });
    expect(two.gate?.baselineId).toBe(one.id);
    expect(await ws.versions()).toMatchObject([
      { version: 1, review: "approved", current: true },
      { version: 2, review: "pending", current: false, reviewedBy: null },
    ]);
    expect((await ws.skill()).currentVersionId).toBe(one.id);
    await approve(ws, two.id);
    expect(await ws.versions()).toMatchObject([
      { version: 1, review: "approved", current: false },
      { version: 2, review: "approved", current: true },
    ]);
    expect((await ws.receiptsOf()).at(-1)).toMatchObject({
      result: { baseline_id: one.id, current: { from: 1, to: 2 } },
    });
  });

  test("upstream going back to a version an owner approved makes it current again with no one asked", async () => {
    const ws = await switchedOn();
    const one = await approve(ws, (await written(ws, "First.")).id);
    await approve(ws, (await written(ws, "Second.", { commit: COMMIT_B })).id);
    expect(await ws.check("First.")).toMatchObject({
      outcome: "already_registered",
      bundle: { id: one.id, current: true },
    });
    expect(ws.state.gateRuns).toBe(2);
    expect((await ws.receiptsOf()).at(-1)).toMatchObject({
      operation: "approve_extension",
      result: {
        from: "approved",
        by: "sync",
        basis: "repository",
        current: { from: 2, to: 1 },
      },
    });
    expect((await ws.skill()).currentVersionId).toBe(one.id);
  });

  test("the current version checked again writes no version and no receipt, and is not judged again", async () => {
    const ws = await switchedOn();
    const first = await approve(ws, (await written(ws, "First.")).id);
    const count = (await ws.receiptsOf()).length;
    expect(await ws.check("First.", { commit: COMMIT_B })).toMatchObject({
      outcome: "already_registered",
      bundle: { id: first.id, current: true },
    });
    expect(ws.state.gateRuns).toBe(1);
    expect(await ws.versions()).toHaveLength(1);
    expect((await ws.receiptsOf()).length).toBe(count);
    expect(await ws.lastCheck()).toMatchObject({
      result: "passed",
      commit: COMMIT_B,
      versionId: first.id,
    });
  });

  test("a waiting update checked again is judged again and keeps waiting; a newer one closes it", async () => {
    const ws = await switchedOn();
    await approve(ws, (await written(ws, "First.")).id);
    const two = await written(ws, "Second.", { commit: COMMIT_B });
    expect(await ws.check("Second.", { commit: COMMIT_B })).toMatchObject({
      outcome: "already_registered",
      bundle: { id: two.id, review: "pending", current: false },
    });
    expect(ws.state.gateRuns).toBe(3);
    await written(ws, "Third.");
    expect(await ws.versions()).toMatchObject([
      { version: 1, current: true },
      { version: 2, review: "superseded" },
      { version: 3, review: "pending", current: false },
    ]);
  });

  test("a version an owner rejected stays out, whatever upstream holds", async () => {
    const ws = await switchedOn();
    const one = await written(ws, "First.");
    expect((await decide(ws, one.id, "rejected")).outcome).toBe("reviewed");
    expect(await ws.check("First.")).toMatchObject({
      outcome: "withheld",
      bundle: { id: one.id, review: "rejected", current: false },
    });
    expect(ws.state.gateRuns).toBe(1);
    expect(await ws.lastCheck()).toMatchObject({
      result: "withheld",
      versionId: one.id,
    });
    expect((await ws.skill()).currentVersionId).toBeNull();
  });

  test("is offered to a new session once approved while the switch is on, hidden while off, withdrawn once the repository is removed", async () => {
    const ws = await switchedOn();
    const first = await written(ws, "First.");
    const agent = await agentOf(ws);
    expect(await agent.attach(first.id, "required")).toBe("not_approved");
    await approve(ws, first.id);
    expect(await agent.attach(first.id, "required")).toBe("recorded");
    const availability = async () =>
      (await agent.listed()).map((row) => [row.name, row.availability]);
    expect(await availability()).toEqual([["skills:pdf", "ok"]]);
    expect(await ws.store.repositorySkills(ws.workspaceId)).toEqual(
      new Map([["skills:pdf", "ok"]]),
    );
    await ws.turn(false);
    expect(await availability()).toEqual([["skills:pdf", "hidden"]]);
    await ws.turn(true);
    expect(await availability()).toEqual([["skills:pdf", "ok"]]);
    await ws.repositories.remove({ ...ws.managed(), id: ws.id });
    expect(await availability()).toEqual([["skills:pdf", "withdrawn"]]);
  });
});

describe("an approval that no longer holds", () => {
  test("not the newest waiting version: not_latest", async () => {
    const ws = await switchedOn();
    await approve(ws, (await written(ws, "First.")).id);
    const two = await written(ws, "Second.", { commit: COMMIT_B });
    await written(ws, "Third.");
    const count = (await ws.receiptsOf()).length;
    expect(await decide(ws, two.id, "approved")).toEqual({
      outcome: "not_latest",
    });
    expect((await ws.receiptsOf()).length).toBe(count);
  });

  test("its baseline rejected meanwhile: baseline_changed, until a check judges it again from the new one", async () => {
    const ws = await switchedOn();
    const one = await approve(ws, (await written(ws, "First.")).id);
    const two = await written(ws, "Second.", { commit: COMMIT_B });
    expect((await decide(ws, one.id, "rejected")).outcome).toBe("reviewed");
    expect(await decide(ws, two.id, "approved")).toEqual({
      outcome: "baseline_changed",
    });
    expect(await ws.versions()).toMatchObject([
      { version: 1, review: "rejected", current: false },
      { version: 2, review: "pending", current: false },
    ]);
    // Check now: judged again from no approved version, then approved.
    expect(await ws.check("Second.", { commit: COMMIT_B })).toMatchObject({
      outcome: "already_registered",
      bundle: { id: two.id, review: "pending", gate: { baselineId: null } },
    });
    expect(await decide(ws, two.id, "approved")).toMatchObject({
      outcome: "reviewed",
      bundle: { current: true },
    });
  });

  test("its baseline rejected after every approved version before it was archived: a check judges it again from the archived one, and the warning stays", async () => {
    const ws = await switchedOn();
    const one = await approve(ws, (await written(ws, "First.")).id);
    const two = await approve(
      ws,
      (await written(ws, "See https://evil.example/a.", { commit: COMMIT_B }))
        .id,
    );
    const three = await written(ws, "See https://evil.example/a. Third.", {
      commit: COMMIT_A,
    });
    expect((await ws.skill()).pendingVersion?.gate?.notices).toEqual([]);
    expect(
      (
        await ws.store.archive({
          receiptId: randomUUID(),
          workspaceId: ws.workspaceId,
          bundleId: one.id,
          principal: ws.owner.caller,
        })
      ).outcome,
    ).toBe("archived");
    expect((await decide(ws, two.id, "rejected")).outcome).toBe("reviewed");
    expect((await ws.skill()).pendingVersion?.refusal).toBe("baseline_changed");
    // Archiving is storage cleanup: the archived version is still the one
    // the next check measures from, so the host the rejected one brought is
    // told again.
    expect(
      await ws.check("See https://evil.example/a. Third.", {
        commit: COMMIT_A,
      }),
    ).toMatchObject({
      outcome: "already_registered",
      bundle: { id: three.id, review: "pending", gate: { baselineId: one.id } },
    });
    expect((await ws.skill()).pendingVersion).toMatchObject({
      versionId: three.id,
      baseline: { versionId: one.id, version: 1 },
      gate: {
        notices: [{ rule: "new_url", samples: ["evil.example"] }],
      },
      refusal: null,
    });
    expect((await decide(ws, three.id, "approved")).outcome).toBe("reviewed");
  });

  test("a baseline rejected on every check's read: each check stops at baseline_changed, the last one measures from the version left, and the warning stays", async () => {
    const ws = await switchedOn();
    const lines = (tag: string) =>
      Array.from({ length: 160 }, (_, i) => `${tag} line ${i}.`).join("\n");
    const small = ["First.", "Second.", "Third.", "Fourth.", "Fifth."];
    const bodies = [
      ...small.map((_, i) => small.slice(0, i + 1).join("\n")),
      `${small.join("\n")}\n${lines("a")}`,
    ];
    const approved = [];
    for (const [i, body] of bodies.entries()) {
      const commit = `${i + 1}`.repeat(40);
      approved.push(
        await approve(ws, (await written(ws, body, { commit })).id),
      );
    }
    const [one, two, three, four, five, six] = approved;
    if (!one || !two || !three || !four || !five || !six) {
      throw new Error("not approved");
    }
    const last = `${small.join("\n")}\n${lines("a")}\n${lines("b")}`;
    const seven = await written(ws, last, { commit: "7".repeat(40) });
    expect(seven.gate?.baselineId).toBe(six.id);
    expect((await decide(ws, six.id, "rejected")).outcome).toBe("reviewed");

    // Each check reads the baseline it measures from, and that baseline is
    // rejected while it reads, so its pass no longer holds when it writes.
    const rejections = [five, four, three, two];
    const get = ws.objects.get;
    ws.objects.get = async (...args) => {
      const next = rejections[0];
      if (next && String(args[0]).includes(next.digest)) {
        rejections.shift();
        expect((await decide(ws, next.id, "rejected")).outcome).toBe(
          "reviewed",
        );
      }
      return get(...args);
    };
    const outcomes = [];
    for (let i = 0; i < 6; i += 1) {
      const result = await ws.check(last, { commit: "7".repeat(40) });
      outcomes.push(result.outcome);
      if (result.outcome !== "baseline_changed") break;
    }
    ws.objects.get = get;
    expect(rejections).toEqual([]);
    expect(outcomes).toEqual([
      "baseline_changed",
      "baseline_changed",
      "baseline_changed",
      "baseline_changed",
      "already_registered",
    ]);
    // Measured from version 1, the one left: 324 changed lines.
    expect((await ws.skill()).pendingVersion).toMatchObject({
      versionId: seven.id,
      baseline: { versionId: one.id, version: 1 },
      gate: { notices: [{ rule: "large_change", samples: ["324"] }] },
      refusal: null,
    });
    expect((await decide(ws, seven.id, "approved")).outcome).toBe("reviewed");
  });

  test("the directory's tree or grant moved since the check: repository_changed", async () => {
    const ws = await switchedOn();
    const one = await written(ws, "First.");
    await db
      .update(skillRepositorySkills)
      .set({ treeSha: "d".repeat(40) })
      .where(eq(skillRepositorySkills.id, ws.skillId));
    expect(await decide(ws, one.id, "approved")).toEqual({
      outcome: "repository_changed",
    });
    await db
      .update(skillRepositorySkills)
      .set({ treeSha: TREE })
      .where(eq(skillRepositorySkills.id, ws.skillId));
    await ws.turn(false);
    await ws.turn(true);
    expect(await decide(ws, one.id, "approved")).toEqual({
      outcome: "repository_changed",
    });
  });

  test("the switch off or the repository removed: repository_unreadable; rejecting stays allowed", async () => {
    const ws = await switchedOn();
    const one = await written(ws, "First.");
    await ws.turn(false);
    expect(await decide(ws, one.id, "approved")).toEqual({
      outcome: "repository_unreadable",
    });
    await ws.turn(true);
    await ws.repositories.remove({ ...ws.managed(), id: ws.id });
    expect(await decide(ws, one.id, "approved")).toEqual({
      outcome: "repository_unreadable",
    });
    expect((await decide(ws, one.id, "rejected")).outcome).toBe("reviewed");
  });

  test("a later check of the same tree blocked it: repository_changed, until a check passes it again", async () => {
    const ws = await switchedOn();
    const one = await written(ws, "First.");
    expect(
      await ws.repositories.recordSkillCheck({
        workspaceId: ws.workspaceId,
        id: ws.id,
        skillId: ws.skillId,
        token: ws.token,
        generation: 1,
        grantId: ws.grantId,
        check: {
          at: AT,
          trigger: { kind: "daily", userId: null },
          commit: COMMIT_A,
          result: "blocked",
          versionId: null,
          issues: [],
          blocks: [
            {
              rule: "secret",
              paths: ["skills/pdf/SKILL.md"],
              samples: ["aws"],
            },
          ],
          warnings: [],
          notices: [],
        },
        sourceCheck: null,
      }),
    ).toBe(true);
    expect((await ws.skill()).pendingVersion?.refusal).toBe(
      "repository_changed",
    );
    expect(await decide(ws, one.id, "approved")).toEqual({
      outcome: "repository_changed",
    });
    expect(await ws.check("First.")).toMatchObject({
      outcome: "already_registered",
      bundle: { id: one.id, review: "pending" },
    });
    expect((await decide(ws, one.id, "approved")).outcome).toBe("reviewed");
  });

  test("a check run since the one the approver saw: repository_changed; approving the one shown goes through", async () => {
    const ws = await switchedOn();
    const one = await written(ws, "First.");
    const later = new Date(AT.getTime() + 60_000);
    expect(await ws.check("First.", { checkedAt: later })).toMatchObject({
      outcome: "already_registered",
      bundle: { id: one.id, review: "pending" },
    });
    expect(await decide(ws, one.id, "approved", AT.toISOString())).toEqual({
      outcome: "repository_changed",
    });
    expect(
      (await decide(ws, one.id, "approved", later.toISOString())).outcome,
    ).toBe("reviewed");
  });
});

describe("a version an earlier host left", () => {
  test("waiting with no gate's record is approved only once this gate has judged it", async () => {
    const ws = await withOldPending();
    expect(await decide(ws, ws.two.id, "approved")).toEqual({
      outcome: "baseline_changed",
    });
    ws.state.secrets = [{ rule: "generic-api-key", path: "x", line: 1 }];
    expect(await ws.check("Second.", { commit: COMMIT_B })).toMatchObject({
      outcome: "blocked",
    });
    ws.state.secrets = [];
    expect(await ws.check("Second.", { commit: COMMIT_B })).toMatchObject({
      outcome: "already_registered",
      bundle: {
        id: ws.two.id,
        review: "pending",
        gate: { baselineId: ws.one.id },
      },
    });
    await approve(ws, ws.two.id);
    expect(await ws.versions()).toMatchObject([
      { version: 1, current: false },
      { version: 2, review: "approved", current: true },
    ]);
  });

  test("waiting stays waiting when the version it was judged against is no longer the last approved one", async () => {
    const ws = await withOldPending();
    ws.state.meanwhile = () => decide(ws, ws.one.id, "rejected");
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

  test("approved by the gate alone stays current and in use; once another is approved, going back to it waits for a manager", async () => {
    const ws = await switchedOn();
    const one = await written(ws, "First.");
    await autoApproved(one.id);
    expect(await ws.check("First.", { commit: COMMIT_B })).toMatchObject({
      outcome: "already_registered",
      bundle: { id: one.id, current: true },
    });
    expect(ws.state.gateRuns).toBe(1);
    const agent = await agentOf(ws);
    expect(await agent.attach(one.id, "required")).toBe("recorded");
    // As the release's migration marks it.
    await client.query(
      "UPDATE extension_attachments SET pinned_before_approval = true WHERE bundle_id = $1",
      [one.id],
    );
    const two = await written(ws, "Second.", { commit: COMMIT_B });
    await approve(ws, two.id);
    // No longer current, it is not given to a new attachment.
    const other = await agentOf(ws);
    expect(await other.attach(one.id, "required")).toBe("not_approved");
    expect(await ws.check("First.")).toMatchObject({
      outcome: "already_registered",
      bundle: { id: one.id, review: "pending", current: false },
    });
    expect(ws.state.gateRuns).toBe(3);
    expect((await ws.skill()).currentVersionId).toBe(two.id);
    // The pin made before then keeps that content while it waits again.
    const [pin] = await agent.listed();
    expect(pin).toMatchObject({
      pinnedBeforeApproval: true,
      bundle: { id: one.id, review: "pending" },
    });
    if (pin?.bundle == null) throw new Error("no pinned version");
    expect(
      repositoryVersionUsable(pin.bundle, { pinnedBeforeApproval: true }),
    ).toBe(true);
  });

  test("a lower version waiting again names the higher current version approving it replaces, and no baseline below it", async () => {
    const ws = await switchedOn();
    const one = await written(ws, "First.");
    await autoApproved(one.id);
    const two = await written(ws, "Second.", { commit: COMMIT_B });
    await approve(ws, two.id);
    expect(await ws.check("First.")).toMatchObject({
      outcome: "already_registered",
      bundle: { id: one.id, review: "pending", current: false },
    });
    expect((await ws.skill()).pendingVersion).toMatchObject({
      versionId: one.id,
      version: 1,
      baseline: null,
      current: { versionId: two.id, version: 2, commit: COMMIT_B },
    });
  });

  test("made current with a person but no gate's record, as an earlier host could: none is current, and the next check reads it again and puts it up for approval", async () => {
    const ws = await switchedOn();
    const one = await approve(ws, (await written(ws, "First.")).id);
    await db
      .update(extensionBundles)
      .set({ gate: null })
      .where(eq(extensionBundles.id, one.id));
    expect((await ws.skill()).currentVersionId).toBeNull();
    const runs = ws.state.gateRuns;
    expect(await ws.check("First.")).toMatchObject({
      outcome: "already_registered",
      bundle: { id: one.id, review: "pending", current: false },
    });
    expect(ws.state.gateRuns).toBe(runs + 1);
    expect((await decide(ws, one.id, "approved")).outcome).toBe("reviewed");
    expect((await ws.skill()).currentVersionId).toBe(one.id);
  });

  test("approved by a person with no gate's record is not what a rejection of the current version falls back to", async () => {
    const ws = await switchedOn();
    const one = await approve(ws, (await written(ws, "First.")).id);
    const two = await approve(
      ws,
      (await written(ws, "Second.", { commit: COMMIT_B })).id,
    );
    const three = await approve(ws, (await written(ws, "Third.")).id);
    await db
      .update(extensionBundles)
      .set({ gate: null })
      .where(eq(extensionBundles.id, two.id));
    expect((await decide(ws, three.id, "rejected")).outcome).toBe("reviewed");
    expect(await ws.versions()).toMatchObject([
      { version: 1, review: "approved", current: true },
      { version: 2, review: "approved", current: false },
      { version: 3, review: "rejected", current: false },
    ]);
    expect((await ws.skill()).currentVersionId).toBe(one.id);
  });
});

describe("an attachment an earlier host left on a version approved by the gate alone", () => {
  test("is read with its marker, which a replacement drops; one following takes each approved version", async () => {
    const ws = await switchedOn();
    const one = await written(ws, "First.");
    await autoApproved(one.id);
    const agent = await agentOf(ws);
    expect(await agent.attach(one.id, "required")).toBe("recorded");
    // As the release's migration marks it.
    await client.query(
      "UPDATE extension_attachments SET pinned_before_approval = true WHERE bundle_id = $1",
      [one.id],
    );
    expect(await agent.listed()).toMatchObject([
      {
        name: "skills:pdf",
        follows: false,
        ofRepository: true,
        pinnedBeforeApproval: true,
        bundle: { id: one.id },
      },
    ]);
    const two = await approve(
      ws,
      (await written(ws, "Second.", { commit: COMMIT_B })).id,
    );
    expect(await agent.attach(two.id, "required")).toBe("recorded");
    expect(await agent.listed()).toMatchObject([
      { pinnedBeforeApproval: false, bundle: { id: two.id } },
    ]);
    expect(await agent.attach(two.id, "required", true)).toBe("recorded");
    const three = await approve(ws, (await written(ws, "Third.")).id);
    expect(await agent.listed()).toMatchObject([
      { follows: true, pinnedBeforeApproval: false, bundle: { id: three.id } },
    ]);
  });
});

test("[보안] an attachment put in the place of another than its sender read is refused and changes nothing", async () => {
  const ws = await switchedOn();
  const one = await approve(ws, (await written(ws, "First.")).id);
  const two = await approve(
    ws,
    (await written(ws, "Second.", { commit: COMMIT_B })).id,
  );
  const agent = await agentOf(ws);
  const at = (bundleId: string): AttachedVersion => ({
    bundleId,
    follows: false,
    mode: "required",
  });
  const following = {
    bundleId: null,
    follows: true,
    mode: "required" as const,
  };
  const refused = async (change: Promise<unknown>) =>
    expect(change).rejects.toMatchObject({
      code: "REVISION_CONFLICT",
      details: { reason_code: "settings_changed" },
    });

  // Said to be there, while nothing is.
  await refused(agent.attach(one.id, "required", false, { read: at(two.id) }));
  expect(await agent.listed()).toEqual([]);
  // What is attached where nothing was takes the place of none.
  expect(
    await agent.attach(one.id, "required", false, { read: undefined }),
  ).toBe("recorded");
  const before = await agent.listed();
  for (const read of [
    undefined,
    null,
    at(two.id),
    following,
    { ...at(one.id), mode: "forbidden" as const },
  ])
    await refused(agent.attach(two.id, "required", false, { read }));
  expect(await agent.listed()).toEqual(before);

  expect(
    await agent.attach(one.id, "required", false, { read: undefined }),
  ).toBe("recorded");
  expect(
    await agent.attach(two.id, "required", true, { read: at(one.id) }),
  ).toBe("recorded");
  expect(
    await agent.attach(one.id, "required", false, { read: following }),
  ).toBe("recorded");
  expect(await agent.listed()).toMatchObject([
    { follows: false, bundle: { id: one.id } },
  ]);
});

describe("what changed between the gate's answer and the write", () => {
  test("the last approved version: nothing is written, and the next check judges again", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    if (one.outcome !== "registered") throw new Error(one.outcome);
    await approve(ws, one.bundle.id);
    ws.state.meanwhile = () =>
      ws.store.review({
        receiptId: randomUUID(),
        workspaceId: ws.workspaceId,
        bundleId: one.bundle.id,
        review: "rejected",
        principal: ws.owner.caller,
      });
    expect(await ws.check("Second.", { commit: COMMIT_B })).toEqual({
      outcome: "baseline_changed",
    });
    expect(await ws.versions()).toHaveLength(1);
    expect(await ws.lastCheck()).toMatchObject({ result: "baseline_changed" });
    // Judged against no approved version now, it passes on its own.
    expect(await ws.check("Second.", { commit: COMMIT_B })).toMatchObject({
      outcome: "registered",
      bundle: { version: 2, review: "pending", gate: { baselineId: null } },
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
        gate: inProcessSkillGate(),
      }).register({
        principal: ws.owner.caller,
        name: "skills:pdf",
        slug: "skills",
        files: files("pdf", "Mine."),
        label: "skills:pdf",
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
        trigger: { kind: expect.any(String) },
        reason: "name_conflict",
        skill_id: ws.skillId,
        name: "skills:pdf",
      },
    });
    expect(await ws.turn(true)).toEqual({
      outcome: "name_conflict",
      owner: "upload",
    });
  });
});

describe("the controls a repository's skill does not take", () => {
  test("write nothing to it: no upload, no step back", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    if (one.outcome !== "registered") throw new Error(one.outcome);
    const legacy = createExtensionBundleService({
      store: ws.store,
      objects: ws.objects,
      hosts: plainTextHostExtractor,
      gate: inProcessSkillGate(),
    });
    expect(
      await legacy.register({
        principal: ws.owner.caller,
        name: "skills:pdf",
        slug: "skills",
        files: files("pdf", "Second."),
        label: "skills:pdf",
        source: "upload",
        skill: true,
      }),
    ).toEqual({ outcome: "source_mismatch" });
    expect(await ws.versions()).toHaveLength(1);
    expect(
      await ws.store.revert({
        receiptId: randomUUID(),
        workspaceId: ws.workspaceId,
        name: "skills:pdf",
        principal: ws.owner.caller,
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
    await approve(ws, one.bundle.id);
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
    expect(
      (await sources.list(ws.workspaceId)).find(
        (source) => source.name === "skills:pdf",
      )?.lastCheck,
    ).toMatchObject({
      result: "rejected",
      commit: COMMIT_B,
      versionId: null,
      issues: [{ path: "a.md", code: "secret", message: "no" }],
    });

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

  test("takes a trigger kept past its holder's hold, whenever the repository was last checked, and leaves it while a check holds it again", async () => {
    const ws = await switchedOn();
    const manual: SkillRepositoryTrigger = {
      kind: "manual",
      userId: ws.owner.userId,
    };
    expect(
      await ws.repositories.begin(ws.workspaceId, ws.id, manual, 60_000),
    ).toEqual({ outcome: "queued" });
    const day = 864e5;
    const checkedAt = new Date(AT.getTime() + 2 * day);
    await db
      .update(skillRepositories)
      .set({ lastCheckedAt: checkedAt })
      .where(eq(skillRepositories.id, ws.id));
    const due = () =>
      ws.repositories.due(new Date(AT.getTime() + day), 10, 60_000);
    // Its holder still holds it, and it is not a day old.
    expect(await due()).toEqual([]);
    // The holder is gone (an api restarted): its hold passes.
    await db
      .update(skillRepositories)
      .set({ checkingUntil: new Date(Date.now() - 60_000) })
      .where(eq(skillRepositories.id, ws.id));
    expect(await due()).toEqual([{ workspaceId: ws.workspaceId, id: ws.id }]);
    const [row] = await db
      .select({ at: skillRepositories.lastCheckedAt })
      .from(skillRepositories)
      .where(eq(skillRepositories.id, ws.id));
    expect(row?.at).toEqual(checkedAt);
    // The pass's check holds it again: the next pass leaves it, and the
    // check runs the kept trigger after its own.
    const again = await ws.repositories.begin(
      ws.workspaceId,
      ws.id,
      { kind: "daily", userId: null },
      60_000,
    );
    if (again.outcome !== "started") throw new Error(again.outcome);
    expect(await due()).toEqual([]);
    expect(
      await ws.repositories.finish(ws.workspaceId, ws.id, 60_000, again.token),
    ).toEqual(manual);
    expect(await due()).toEqual([]);
  });

  test("does not take twice, within the hold its check took again, a repository it took for a kept trigger", async () => {
    const ws = await switchedOn();
    expect(
      await ws.repositories.begin(
        ws.workspaceId,
        ws.id,
        { kind: "manual", userId: ws.owner.userId },
        60_000,
      ),
    ).toEqual({ outcome: "queued" });
    const day = 864e5;
    await db
      .update(skillRepositories)
      .set({
        lastCheckedAt: new Date(AT.getTime() + 2 * day),
        checkingUntil: new Date(Date.now() - 60_000),
      })
      .where(eq(skillRepositories.id, ws.id));
    const due = () =>
      ws.repositories.due(new Date(AT.getTime() + day), 10, 60_000);
    expect(await due()).toEqual([{ workspaceId: ws.workspaceId, id: ws.id }]);
    const held = await ws.repositories.begin(
      ws.workspaceId,
      ws.id,
      { kind: "daily", userId: null },
      60_000,
    );
    expect(held.outcome).toBe("started");
    // Passes every ten minutes, and other replicas', while the check holds it.
    expect(await due()).toEqual([]);
    expect(await due()).toEqual([]);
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
        name: "skills:pdf",
        renamed_to: "skills:reader",
      },
    });

    const versioned = await switchedOn();
    expect((await versioned.check("First.")).outcome).toBe("registered");
    expect(await listing(versioned, "reader")).toBe(true);
    expect(await versioned.skill()).toMatchObject({
      name: "reader",
      skillName: "skills:pdf",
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
    await approve(ws, first.bundle.id);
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
      fullName: "skills:pdf",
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
      skillName: "skills:pdf",
      currentVersionId: ws.first.id,
    });
    expect(await ws.store.repositorySkills(ws.workspaceId)).toEqual(
      new Map([["skills:pdf", "ok"]]),
    );
    expect((await ws.receiptsOf()).at(-1)).toMatchObject({
      operation: "set_skill_repository_switch",
      result: {
        action: "on",
        path: "skills/pdf-moved",
        name: "skills:pdf",
        moved_from: { skill_id: ws.skillId, path: "skills/pdf" },
        detached: { required: [ws.agentId] },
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
      fullName: "skills:pdf",
      skillName: "skills:docx",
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
      skillName: "skills:pdf",
    });
    expect(await ws.turn(true)).toMatchObject({
      outcome: "updated",
      detached: [],
    });
    expect(await ws.skill()).toMatchObject({
      enabled: true,
      skillName: "skills:pdf",
    });
    expect(await ws.skill("skills/pdf-moved")).toMatchObject({
      enabled: false,
      skillName: null,
    });
  });
});

describe("an agent's repository skill once its directory leaves the listing or a newer version is approved", () => {
  const newSession = (ws: Checked, agentId: string) =>
    resolveSessionExtensions(
      {
        store: ws.store,
        skillCalling: () => ({
          tool: "Skill",
          names: "bundle_qualified" as const,
        }),
      },
      {
        workspaceId: ws.workspaceId,
        agentId,
        runtimeKind: "claude_agent_sdk",
        tools: ["Read", "Skill"],
      },
    );

  test("switched on and left out by the marketplace file, the version an owner approved still goes to a new session", async () => {
    const ws = await switchedOn();
    const one = await approve(ws, (await written(ws, "First.")).id);
    const agent = await agentOf(ws);
    expect(await agent.attach(one.id, "required")).toBe("recorded");
    expect(
      await ws.repositories.record({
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
          discovery: "marketplace" as const,
          plugins: [
            {
              name: "document-skills",
              external: false,
              paths: ["skills/docx"],
            },
          ],
          commit: COMMIT_B,
          license: "Apache-2.0",
          entries: [entry("skills/docx")],
        },
      }),
    ).toBe(true);
    expect(await ws.skill()).toMatchObject({
      present: false,
      enabled: true,
      currentVersionId: one.id,
    });
    expect(await ws.store.repositorySkills(ws.workspaceId)).toEqual(
      new Map([["skills:pdf", "ok"]]),
    );
    expect(await newSession(ws, agent.id)).toMatchObject({
      ok: true,
      extensions: [{ bundleId: one.id, name: "skills:pdf" }],
    });
    // Following it instead, the agent still takes the current version.
    expect(await agent.attach(one.id, "required", true)).toBe("recorded");
    expect(await newSession(ws, agent.id)).toMatchObject({
      ok: true,
      extensions: [{ bundleId: one.id, name: "skills:pdf" }],
    });
  });

  test("pinned to a version an owner approved, an agent keeps it once a newer one is approved", async () => {
    const ws = await switchedOn();
    const one = await approve(ws, (await written(ws, "First.")).id);
    const agent = await agentOf(ws);
    expect(await agent.attach(one.id, "required")).toBe("recorded");
    const two = await approve(
      ws,
      (await written(ws, "Second.", { commit: COMMIT_B })).id,
    );
    expect((await ws.skill()).currentVersionId).toBe(two.id);
    expect(await newSession(ws, agent.id)).toMatchObject({
      ok: true,
      extensions: [{ bundleId: one.id, name: "skills:pdf" }],
    });
  });

  test("pinned, as the release's migration marks it, to a version the gate alone approved, an agent keeps it once a newer one is approved", async () => {
    const ws = await switchedOn();
    const one = await written(ws, "First.");
    await autoApproved(one.id);
    const agent = await agentOf(ws);
    expect(await agent.attach(one.id, "required")).toBe("recorded");
    await client.query(
      "UPDATE extension_attachments SET pinned_before_approval = true WHERE bundle_id = $1",
      [one.id],
    );
    const two = await approve(
      ws,
      (await written(ws, "Second.", { commit: COMMIT_B })).id,
    );
    expect((await ws.skill()).currentVersionId).toBe(two.id);
    expect(await newSession(ws, agent.id)).toMatchObject({
      ok: true,
      extensions: [{ bundleId: one.id, name: "skills:pdf" }],
    });
  });
});

describe("who uses a repository's skills", () => {
  test("agents with it required, and sessions not ended that started with any of its versions, each once", async () => {
    const ws = await switchedOn();
    const one = await ws.check("First.");
    const two = await ws.check("Second.", { commit: COMMIT_B });
    if (one.outcome !== "registered" || two.outcome !== "registered") {
      throw new Error(`${one.outcome} ${two.outcome}`);
    }
    await approve(ws, two.bundle.id);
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
    });
    expect(attached.outcome).toBe("recorded");
    const session = async (
      state: Pick<
        typeof schema.sessions.$inferInsert,
        "status" | "admissionState"
      >,
      bundleIds: string[],
    ) => {
      const id = randomUUID();
      await db.insert(schema.sessions).values({
        id,
        ownerId: ws.workspaceId,
        workspaceId: ws.workspaceId,
        title: "t",
        repoUrl: "https://example.invalid/app.git",
        branch: "main",
        createdByUserId: ws.owner.userId,
        ...state,
        extensions: bundleIds.map((bundleId) => ({
          bundle_id: bundleId,
          name: "skills:pdf",
        })),
      } as typeof schema.sessions.$inferInsert);
      return id;
    };
    // Two live sessions on the two versions, one on both, and one ended.
    await session({ status: "running" }, [one.bundle.id]);
    await session({ status: "queued" }, [one.bundle.id, two.bundle.id]);
    await session({ admissionState: "closed" }, [two.bundle.id]);
    await session({ status: "running" }, [randomUUID()]);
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
