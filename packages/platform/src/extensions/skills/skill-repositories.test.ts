import { describe, expect, test } from "bun:test";
import type { SkillRepositoryId } from "@werft-ai/contracts";
import { API_ERROR_DEFINITIONS } from "@werft-ai/contracts/errors";
import {
  callerFor,
  createAuthorizationPolicy,
} from "../../access-control/policy.ts";
import { SessionServiceError } from "../../access-control/service-errors.ts";
import {
  GitHubAppCheckError,
  type GitHubAppCredential,
} from "../../github/ports/github-app-store.ts";
import type {
  SkillListingEntry,
  SkillRepository,
  SkillRepositoryPendingVersion,
  SkillRepositoryStore,
  SkillRepositoryTrigger,
} from "../ports/skill-repository-store.ts";
import type {
  GitHubRepositoryTree,
  GitHubSkillReader,
  GitHubSkillReaders,
  GitHubSkillRepository,
  GitHubTreeEntry,
} from "./skill-github-reader.ts";
import { sourceKeyOf } from "./skill-names.ts";
import { createSkillRepositoryService } from "./skill-repositories.ts";

// The store's transactions, locks and receipts are in packages/db's
// skill-repositories.test.ts; this file holds what the service
// decides around them, over a store that keeps the same rules in memory.

const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";
const USER = "019a0000-0000-7000-8000-0000000000d1";
const CONNECTION = "019a0000-0000-7000-8000-0000000000b1";
const OTHER_CONNECTION = "019a0000-0000-7000-8000-0000000000b2";
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const URL = "https://github.com/anthropics/skills";

const caller = (
  role: "owner" | "member" = "owner",
  surface: "web" | "api" = "web",
) =>
  callerFor(
    {
      kind: "user",
      id: USER,
      workspace_id: WORKSPACE,
      role,
      scopes: ["sessions:read", "sessions:write"],
    },
    { kind: surface },
    crypto.randomUUID(),
  );

const credential = (id: string, appId = 1234): GitHubAppCredential => ({
  id,
  workspaceId: WORKSPACE,
  appId,
  apiBase: "https://api.github.com",
  privateKey: "pem",
  updatedAt: new Date(0),
});

const skillFile = (name: string) =>
  `---\nname: ${name}\ndescription: What ${name} does.\n---\nBody.\n`;

function treeOf(
  files: Record<string, string>,
  mode: Record<string, string> = {},
) {
  const blobs = new Map<string, Uint8Array>();
  const entries: GitHubTreeEntry[] = [];
  const dirs = new Set<string>();
  for (const [path, text] of Object.entries(files)) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++)
      dirs.add(parts.slice(0, i).join("/"));
    const bytes = new TextEncoder().encode(text);
    const sha = `blob:${path}:${text.length}`;
    blobs.set(sha, bytes);
    entries.push({
      path,
      mode: mode[path] ?? "100644",
      type: "blob",
      sha,
      size: bytes.byteLength,
    });
  }
  for (const dir of dirs) {
    entries.push({
      path: dir,
      mode: "040000",
      type: "tree",
      // As git's: a directory's sha changes with anything under it.
      sha: `tree:${dir}:${Bun.hash(
        Object.entries(files)
          .filter(([path]) => path.startsWith(`${dir}/`))
          .map(([path, text]) => `${path}=${text}:${mode[path] ?? "100644"}`)
          .join("\n"),
      ).toString(16)}`,
      size: 0,
    });
  }
  const tree: GitHubRepositoryTree = {
    sha: "tree:",
    entries,
    truncated: false,
  };
  return { tree, blobs };
}

const REPOSITORY: GitHubSkillRepository = {
  id: 7,
  fullName: "anthropics/skills",
  ownerId: 70,
  public: true,
  defaultBranch: "main",
  license: "Apache-2.0",
};
const NOT_PUBLIC = { ...REPOSITORY, public: false };

type State = ReturnType<typeof fakeReader>["state"];

/** The tree of `commit` as GitHub answers one it cut short. */
function cutShort(state: State, commit: string): Partial<State> {
  const built = state.trees[commit];
  return built === undefined
    ? {}
    : {
        trees: {
          ...state.trees,
          [commit]: { ...built, tree: { ...built.tree, truncated: true } },
        },
      };
}

/** GitHub as a test sets it: commits by ref, a tree by commit. */
function fakeReader() {
  const state = {
    repository: REPOSITORY as GitHubSkillRepository | null,
    /** What lookups by id answer, in order; after them, and unset: `repository`. */
    byId: undefined as Array<GitHubSkillRepository | null> | undefined,
    refs: { main: COMMIT_A } as Record<string, string>,
    trees: {
      [COMMIT_A]: treeOf({ "skills/pdf/SKILL.md": skillFile("pdf") }),
    } as Record<string, ReturnType<typeof treeOf>>,
    fail: null as Error | null,
    /** Held before a tree is answered, so a test can change things meanwhile. */
    gate: null as Promise<void> | null,
    /** Runs as a ref is resolved. */
    onResolve: null as (() => void) | null,
    calls: [] as string[],
    /** The reader and the installation of each call. */
    asked: [] as string[],
    /** What a skill directory reads as; unset: one SKILL.md of its name. */
    read: null as ((commit: string, path: string) => SkillTree) | null,
  };
  const readerOf = (
    access: keyof GitHubSkillReaders,
    check = (what: string, installation: number) => {
      state.calls.push(what);
      state.asked.push(`${access} ${installation}`);
      if (state.fail) throw state.fail;
    },
  ): GitHubSkillReader => ({
    async repository(_app, installation, owner, name) {
      check(`repository ${owner}/${name}`, installation);
      return state.repository;
    },
    async repositoryById(_app, installation) {
      check("repositoryById", installation);
      const next = state.byId?.shift();
      return next === undefined ? state.repository : next;
    },
    async resolve(_app, installation, _repository, ref) {
      check(`resolve ${ref}`, installation);
      state.onResolve?.();
      return state.refs[ref] ?? null;
    },
    async tree(_app, installation, _repository, commit) {
      check(`tree ${commit[0]}`, installation);
      if (state.gate) await state.gate;
      return state.trees[commit]?.tree ?? null;
    },
    async blobs(_app, installation, _repository, shas) {
      check("blobs", installation);
      const all = new Map(
        Object.values(state.trees).flatMap((one) => [...one.blobs]),
      );
      return new Map(
        shas.flatMap((sha) => {
          const bytes = all.get(sha);
          return bytes === undefined ? [] : [[sha, bytes] as const];
        }),
      );
    },
    async read(_app, installation, _repository, commit, path) {
      check(`read ${commit[0]} ${path}`, installation);
      return (
        state.read?.(commit, path) ?? {
          kind: "files",
          files: [
            {
              path: "SKILL.md",
              kind: "file",
              mode: 0o644,
              bytes: new TextEncoder().encode(
                skillFile(path.split("/").at(-1) ?? ""),
              ),
            },
          ],
        }
      );
    },
  });
  const readers: GitHubSkillReaders = {
    installation: readerOf("installation"),
    public: readerOf("public"),
  };
  return { readers, state };
}

type StoredSkill = Awaited<ReturnType<SkillRepositoryStore["skills"]>>[number];
type SkillTree = Awaited<ReturnType<GitHubSkillReader["read"]>>;
type Bundles = Parameters<typeof createSkillRepositoryService>[0]["bundles"];
type BundleInput = Parameters<Bundles["register"]>[0];
type BundleResult = Awaited<ReturnType<Bundles["register"]>>;

type Row = SkillRepository & {
  holder: string | null;
  kept: SkillRepositoryTrigger | null;
  /** When the daily pass counts the day from, as the store's `last_checked_at`. */
  dayFrom?: Date;
  skills: Array<
    SkillListingEntry & {
      id: string;
      present: boolean;
      enabled?: boolean;
      grantId?: string | null;
      skillName?: string | null;
      currentVersionId?: string | null;
      passedTreeSha?: string | null;
      pendingVersion?: StoredSkill["pendingVersion"];
      lastCheck?: StoredSkill["lastCheck"];
    }
  >;
};

function memoryStore() {
  const rows = new Map<string, Row>();
  const receipts: Array<{ operation: string; id: string }> = [];
  /** Names another skill of the workspace holds. */
  const owners = new Map<string, "upload" | "github">();
  const sourceChecks: Array<
    Parameters<SkillRepositoryStore["recordSkillCheck"]>[0]["sourceCheck"]
  > = [];
  const extended: string[] = [];
  const moved: Array<{ id: string; installationId: number }> = [];
  /** What the next daily pass is handed. */
  const due: Array<{ workspaceId: string; id: string }> = [];
  const dueAsked: Array<{ before: Date; limit: number; claimMs: number }> = [];
  /** What the next push's lookup is handed. */
  const pushTargets: Array<{ workspaceId: string; id: SkillRepositoryId }> = [];
  const pushAsked: Array<Parameters<SkillRepositoryStore["pushTargets"]>[0]> =
    [];
  const view = (row: Row): SkillRepository => {
    const { holder: _holder, kept: _kept, skills, ...repository } = row;
    return {
      ...repository,
      skillCount: skills.filter((skill) => skill.present).length,
    };
  };
  const write = (row: Row, entries: readonly SkillListingEntry[]) => {
    for (const skill of row.skills) skill.present = false;
    for (const entry of entries) {
      const at = row.skills.findIndex((skill) => skill.path === entry.path);
      const next = {
        ...row.skills[at],
        ...entry,
        id: at === -1 ? crypto.randomUUID() : (row.skills[at]?.id ?? ""),
        present: true,
      };
      if (at === -1) row.skills.push(next);
      else row.skills[at] = next;
    }
  };
  const store: SkillRepositoryStore = {
    async list() {
      return [...rows.values()].map(view);
    },
    async find(_workspaceId, id) {
      const row = rows.get(id);
      return row ? view(row) : null;
    },
    async skills(_workspaceId, id) {
      const row = rows.get(id);
      return (row?.skills ?? [])
        .map((skill) => {
          const fullName = skill.name
            ? `${row?.sourceName}:${skill.name}`
            : null;
          return {
            ...skill,
            fullName,
            enabled: skill.enabled ?? false,
            grantId: skill.grantId ?? null,
            skillName: skill.skillName ?? null,
            currentVersionId: skill.currentVersionId ?? null,
            lastCheck: skill.lastCheck ?? null,
            passedTreeSha: skill.passedTreeSha ?? null,
            pendingVersion: skill.pendingVersion ?? null,
            nameOwner:
              skill.skillName != null && skill.skillName === fullName
                ? ("github" as const)
                : (fullName && owners.get(fullName)) || null,
            nameShared: (row?.skills ?? []).some(
              (other) =>
                other.present &&
                other.name === skill.name &&
                other.id !== skill.id,
            ),
          };
        })
        .sort((a, b) => (a.path < b.path ? -1 : 1));
    },
    async register(input) {
      const existing = [...rows.values()].find(
        (row) => row.repositoryId === input.github.repositoryId,
      );
      if (existing && existing.removedAt === null) {
        return { outcome: "already_registered", repository: view(existing) };
      }
      const holderOf = (name: string) =>
        [...rows.values()].find(
          (one) => sourceKeyOf(one.sourceName) === sourceKeyOf(name),
        );
      const sourceName =
        existing?.sourceName ??
        input.sourceNames.find((one) => holderOf(one) === undefined);
      if (sourceName === undefined) {
        const holders = input.sourceNames
          .map(holderOf)
          .filter((one) => one !== undefined)
          .filter((one, at, all) => all.indexOf(one) === at)
          .map((one) => ({
            id: one.id as SkillRepositoryId,
            repository: one.repository,
            sourceName: one.sourceName,
          }));
        return { outcome: "source_name_taken", holders };
      }
      const row: Row = {
        ...(existing ?? {
          workspaceId: input.workspaceId,
          id: input.id,
          sourceName,
          access: "public",
          generation: 0,
          checking: false,
          skillCount: 0,
          createdBy: USER,
          createdAt: input.at,
          skills: [],
        }),
        repositoryId: input.github.repositoryId,
        repository: input.github.repository,
        ownerId: input.github.ownerId,
        ref: input.ref,
        connectionId: input.connectionId,
        installationId: input.installationId,
        access: input.access,
        license: input.read.license,
        generation: (existing?.generation ?? 0) + 1,
        listing: {
          discovery: input.read.discovery,
          plugins: input.read.plugins,
        },
        lastCommit: input.read.commit,
        lastSync: {
          at: input.at,
          trigger: { kind: "register", userId: USER },
          commit: input.read.commit,
          result: "listed",
          issues: [],
        },
        removedAt: null,
        removedBy: null,
        holder: null,
        kept: null,
      };
      write(row, input.read.entries);
      rows.set(row.id, row);
      receipts.push({
        operation: "register_skill_repository",
        id: input.receiptId,
      });
      return {
        outcome: existing ? "restored" : "registered",
        repository: view(row),
        receiptId: input.receiptId,
      };
    },
    async remove(input) {
      const row = rows.get(input.id);
      if (!row) return { outcome: "not_found" };
      if (row.removedAt !== null) {
        return { outcome: "unchanged", repository: view(row) };
      }
      row.removedAt = new Date();
      row.removedBy = USER;
      row.generation += 1;
      row.holder = null;
      row.kept = null;
      receipts.push({
        operation: "remove_skill_repository",
        id: input.receiptId,
      });
      return {
        outcome: "removed",
        repository: view(row),
        receiptId: input.receiptId,
      };
    },
    async setRef(input) {
      const row = rows.get(input.id);
      if (!row || row.removedAt !== null) return { outcome: "not_found" };
      if (row.ref === input.ref) {
        return { outcome: "unchanged", repository: view(row) };
      }
      if (row.generation !== input.generation) return { outcome: "changed" };
      row.ref = input.ref;
      row.generation += 1;
      receipts.push({
        operation: "update_skill_repository_ref",
        id: input.receiptId,
      });
      return {
        outcome: "updated",
        repository: view(row),
        receiptId: input.receiptId,
      };
    },
    async setAccess(input) {
      const row = rows.get(input.id);
      if (!row || row.removedAt !== null) return { outcome: "not_found" };
      if (input.ifMatch !== undefined && row.generation !== input.ifMatch) {
        return { outcome: "mismatch", current: row.generation };
      }
      if (row.access === "installation") {
        return { outcome: "unchanged", repository: view(row) };
      }
      if (row.generation !== input.generation) return { outcome: "changed" };
      row.access = "installation";
      row.connectionId = input.connectionId;
      row.installationId = input.installationId;
      row.generation += 1;
      receipts.push({
        operation: "update_skill_repository_access",
        id: input.receiptId,
      });
      return {
        outcome: "updated",
        repository: view(row),
        receiptId: input.receiptId,
      };
    },
    async moveInstallation(input) {
      const row = rows.get(input.id);
      if (
        !row ||
        row.removedAt !== null ||
        row.generation !== input.generation ||
        row.access !== "installation"
      ) {
        return null;
      }
      moved.push({ id: input.id, installationId: input.installationId });
      row.installationId = input.installationId;
      row.generation += 1;
      return view(row);
    },
    async begin(_workspaceId, id, trigger) {
      const row = rows.get(id);
      if (!row || row.removedAt !== null) return { outcome: "not_found" };
      if (row.holder !== null) {
        row.kept = trigger;
        return { outcome: "queued" };
      }
      row.holder = crypto.randomUUID();
      return { outcome: "started", token: row.holder };
    },
    async finish(_workspaceId, id, _leaseMs, lease) {
      const row = rows.get(id);
      if (!row || row.holder !== lease) return null;
      const kept = row.kept;
      row.kept = null;
      if (kept === null) row.holder = null;
      return kept;
    },
    async record(input) {
      const row = rows.get(input.id);
      if (
        !row ||
        row.removedAt !== null ||
        row.holder !== input.token ||
        row.generation !== input.generation
      ) {
        return false;
      }
      row.lastSync = input.sync;
      row.dayFrom = input.dayFrom ?? input.sync.at;
      if (input.read !== null) {
        row.listing = {
          discovery: input.read.discovery,
          plugins: input.read.plugins,
        };
        row.lastCommit = input.read.commit;
        row.license = input.read.license;
        write(row, input.read.entries);
      }
      return true;
    },
    async setSwitch(input) {
      const row = rows.get(input.id);
      if (!row) return { outcome: "not_found" };
      if (row.removedAt !== null) return { outcome: "removed" };
      const skill = row.skills.find((one) => one.id === input.skillId);
      if (!skill) return { outcome: "not_found" };
      if ((skill.enabled ?? false) === input.enabled) {
        return { outcome: "unchanged" };
      }
      if (input.enabled) {
        if (!skill.present) return { outcome: "missing" };
        if (skill.name === null || skill.issues.length > 0) {
          return { outcome: "unavailable" };
        }
        const owner = owners.get(`${row.sourceName}:${skill.name}`);
        if (owner !== undefined && skill.skillName == null) {
          return { outcome: "name_conflict", owner };
        }
      }
      skill.enabled = input.enabled;
      skill.grantId = input.enabled ? input.receiptId : null;
      if (input.enabled) skill.lastCheck = null;
      receipts.push({
        operation: "set_skill_repository_switch",
        id: input.receiptId,
      });
      return { outcome: "updated", receiptId: input.receiptId, detached: [] };
    },
    async recordSkillCheck(input) {
      const row = rows.get(input.id);
      const skill = row?.skills.find((one) => one.id === input.skillId);
      if (
        !row ||
        !skill ||
        row.removedAt !== null ||
        row.holder !== input.token ||
        row.generation !== input.generation ||
        skill.enabled !== true ||
        skill.grantId !== input.grantId
      ) {
        return false;
      }
      skill.lastCheck = input.check;
      sourceChecks.push(input.sourceCheck);
      return true;
    },
    async repositoryOf(_workspaceId, name) {
      for (const row of rows.values())
        if (
          row.skills.some(
            (skill) =>
              (skill.skillName ?? `${row.sourceName}:${skill.name}`) === name,
          )
        )
          return row.id;
      return null;
    },
    async usage(_workspaceId, id) {
      const row = rows.get(id);
      return row
        ? {
            agents: 0,
            sessions: 0,
            skills: row.skills.map((skill) => ({
              skillId: skill.id,
              agents: 0,
              sessions: 0,
            })),
          }
        : null;
    },
    async extend(_workspaceId, id, _leaseMs, token) {
      extended.push(id);
      return rows.get(id)?.holder === token;
    },
    async due(before, limit, claimMs) {
      dueAsked.push({ before, limit, claimMs });
      const pushed = due.splice(0);
      // As the store's: a day counted from before `before`, claimed past it.
      const counted = [...rows.values()].filter(
        (row) =>
          row.removedAt === null &&
          row.dayFrom !== undefined &&
          row.dayFrom < before &&
          !pushed.some((one) => one.id === row.id),
      );
      for (const row of counted) {
        row.dayFrom = new Date(before.getTime() + claimMs);
      }
      return [
        ...pushed,
        ...counted.map((row) => ({ workspaceId: row.workspaceId, id: row.id })),
      ];
    },
    async pushTargets(input) {
      pushAsked.push(input);
      return pushTargets.splice(0);
    },
  };
  return {
    store,
    rows,
    receipts,
    moved,
    owners,
    sourceChecks,
    extended,
    due,
    dueAsked,
    pushTargets,
    pushAsked,
  };
}

/** An installation of an App that covers the repository, as GitHub answers it. */
type Covering = {
  id: number;
  suspendedAt: Date | null;
  permissions: Record<string, "read" | "write">;
};

function setup(
  options: {
    apps?: GitHubAppCredential[];
    /** Which installation of each App (by App id) covers the repository; unset: none. */
    covering?: Record<number, Covering | null>;
    installations?: Record<
      number,
      Array<{ id: number; suspendedAt: Date | null }>
    >;
    answerMs?: number;
    now?: () => Date;
  } = {},
) {
  const { readers, state } = fakeReader();
  const memory = memoryStore();
  const listedFor: number[] = [];
  const covering: Record<number, Covering | null> = { ...options.covering };
  const coverAsked: string[] = [];
  const registered: BundleInput[] = [];
  const failures: Array<{ error: unknown; fields: Record<string, unknown> }> =
    [];
  const skipped: Array<Record<string, unknown>> = [];
  const bundle = {
    /** What the version's write answers; unset: it passes, as the store writes a pass. */
    answer: null as ((input: BundleInput) => BundleResult) | null,
  };
  const passed = (input: BundleInput): BundleResult => {
    const basis = input.git?.repository;
    const skill = memory.rows
      .get(basis?.skillRepositoryId ?? "")
      ?.skills.find((one) => one.id === basis?.skillId);
    if (!input.git || !basis || !skill) throw new Error("not a check");
    skill.skillName = input.name ?? input.slug;
    skill.currentVersionId = `version:${skill.skillName}`;
    skill.passedTreeSha = basis.treeSha;
    skill.lastCheck = {
      at: input.git.checkedAt,
      trigger: basis.trigger,
      commit: input.git.location.commit,
      result: "passed",
      versionId: skill.currentVersionId,
      issues: [],
      blocks: [],
      warnings: [],
      notices: [],
    };
    return { outcome: "registered", bundle: {} as never, receiptId: "r" };
  };
  const service = createSkillRepositoryService({
    authorization: createAuthorizationPolicy({}),
    store: memory.store,
    readers,
    apps: async () => options.apps ?? [credential(CONNECTION)],
    installations: async (app) => {
      listedFor.push(app.appId);
      return (
        options.installations?.[app.appId] ?? [
          { id: 90, suspendedAt: new Date(0) },
          { id: 50, suspendedAt: null },
          { id: 40, suspendedAt: null },
        ]
      );
    },
    installationFor: async (app, repo) => {
      coverAsked.push(`${app.appId} ${repo.owner}/${repo.name}`);
      const found = covering[app.appId];
      return found ? { id: found.id } : null;
    },
    installation: async (app, installationId) => {
      const found = covering[app.appId];
      return found && found.id === installationId ? found : null;
    },
    bundles: {
      async register(input) {
        registered.push(input);
        return (bundle.answer ?? passed)(input);
      },
    },
    failed: (error, fields) => failures.push({ error, fields }),
    skipped: (fields) => skipped.push(fields),
    now: options.now ?? (() => new Date("2026-11-28T00:00:00.000Z")),
    ...(options.answerMs === undefined ? {} : { answerMs: options.answerMs }),
  });
  return {
    service,
    state,
    covering,
    coverAsked,
    listedFor,
    registered,
    failures,
    skipped,
    bundle,
    ...memory,
  };
}

const refusal = async (run: Promise<unknown>) => {
  const error = (await run.catch((caught: unknown) => caught)) as {
    code?: string;
    details?: { reason_code?: string; issues?: unknown };
  };
  return [error.code, error.details?.reason_code];
};

describe("registering a skill repository", () => {
  test("reads the default branch through the App's oldest live installation and lists every skill off", async () => {
    const { service, state, rows, receipts } = setup();
    const registered = await service.register(caller(), { url: URL });
    expect(registered.outcome).toBe("registered");
    expect(registered.repository).toMatchObject({
      repository_id: 7,
      repository: "anthropics/skills",
      ref: "main",
      access: "public",
      connection_id: CONNECTION,
      installation_id: 40,
      owner_id: 70,
      license: "Apache-2.0",
      state: "active",
      last_commit: COMMIT_A,
      last_sync: {
        trigger: { kind: "register", user_id: USER },
        commit: COMMIT_A,
        result: "listed",
        issues: [],
      },
      skill_count: 1,
    });
    expect(registered.skills).toMatchObject([
      {
        path: "skills/pdf",
        name: "pdf",
        description: "What pdf does.",
        status: "off",
        enabled: false,
        present: true,
        issues: [],
      },
    ]);
    expect(new Set(state.asked)).toEqual(new Set(["public 40"]));
    // Asked whether it is public before its files are read, and again after.
    expect(state.calls).toEqual([
      "repository anthropics/skills",
      "resolve main",
      "tree a",
      "blobs",
      "repositoryById",
    ]);
    expect(receipts).toEqual([
      { operation: "register_skill_repository", id: registered.receipt_id },
    ]);
    expect(rows.size).toBe(1);
  });

  test("left out, the ref is the default branch by the name GitHub gives it, not main", async () => {
    const { service, state } = setup();
    state.repository = { ...REPOSITORY, defaultBranch: "trunk" };
    state.byId = [state.repository, state.repository];
    state.refs = { trunk: COMMIT_A };
    const registered = await service.register(caller(), { url: URL });
    expect(registered.repository.ref).toBe("trunk");
    expect(state.calls).toContain("resolve trunk");
    expect(state.calls).not.toContain("resolve main");
  });

  test("a ref given is the one followed, and an address may end in .git", async () => {
    const { service, state } = setup();
    state.refs.v1 = COMMIT_A;
    const registered = await service.register(caller("owner"), {
      url: `${URL}.git`,
      ref: "v1",
    });
    expect(registered.repository.ref).toBe("v1");
    expect(state.calls).toContain("repository anthropics/skills");
    expect(state.calls).toContain("resolve v1");
  });

  test("the first author connection with a live installation reads", async () => {
    const { service, listedFor } = setup({
      apps: [credential(CONNECTION, 1), credential(OTHER_CONNECTION, 2)],
      installations: {
        1: [{ id: 5, suspendedAt: new Date(0) }],
        2: [{ id: 9, suspendedAt: null }],
      },
    });
    const registered = await service.register(caller(), { url: URL });
    expect(registered.repository).toMatchObject({
      connection_id: OTHER_CONNECTION,
      installation_id: 9,
    });
    expect(listedFor).toEqual([1, 2]);
  });

  test("only an owner in a console session registers, and nothing is read for anyone else", async () => {
    const { service, state, rows } = setup();
    expect(
      await refusal(service.register(caller("owner", "api"), { url: URL })),
    ).toEqual(["FORBIDDEN", "web_session_required"]);
    expect(
      (await refusal(service.register(caller("member"), { url: URL })))[0],
    ).toBe("FORBIDDEN");
    expect(state.calls).toEqual([]);
    expect(rows.size).toBe(0);
  });

  test("is refused with the reason, and writes no row", async () => {
    const cases: Array<[string, string, (state: State) => Partial<State>]> = [
      ["BAD_REQUEST", "repository_not_reachable", () => ({ repository: null })],
      [
        "BAD_REQUEST",
        "repository_not_public",
        () => ({ repository: NOT_PUBLIC }),
      ],
      ["BAD_REQUEST", "ref_not_found", () => ({ refs: {} })],
      ["BAD_REQUEST", "ref_not_found", () => ({ trees: {} })],
      ["BAD_REQUEST", "listing_refused", (s) => cutShort(s, COMMIT_A)],
      // Public when found, not public once its files were read.
      ["BAD_REQUEST", "repository_not_public", () => ({ byId: [NOT_PUBLIC] })],
      ["BAD_REQUEST", "repository_not_public", () => ({ byId: [null] })],
      [
        "GITHUB_UNAVAILABLE",
        "github_unavailable",
        () => ({ fail: new GitHubAppCheckError("github_unreachable") }),
      ],
    ];
    for (const [code, reason, arrange] of cases) {
      const { service, state, rows, receipts } = setup();
      Object.assign(state, arrange(state));
      expect(await refusal(service.register(caller(), { url: URL }))).toEqual([
        code,
        reason,
      ]);
      expect(rows.size).toBe(0);
      expect(receipts).toEqual([]);
    }
  });

  test("a repository that is not public is refused before its tree is read", async () => {
    const { service, state } = setup();
    state.repository = NOT_PUBLIC;
    await refusal(service.register(caller(), { url: URL }));
    expect(state.calls).toEqual(["repository anthropics/skills"]);
  });

  test("with no installation to read with, GitHub's repositories are not asked", async () => {
    const { service, state } = setup({
      installations: { 1234: [{ id: 5, suspendedAt: new Date(0) }] },
    });
    expect(await refusal(service.register(caller(), { url: URL }))).toEqual([
      "BAD_REQUEST",
      "no_installation",
    ]);
    expect(state.calls).toEqual([]);
  });

  test("a listing past the limits carries its issues", async () => {
    const { service, state } = setup();
    Object.assign(state, cutShort(state, COMMIT_A));
    const error = (await service
      .register(caller(), { url: URL })
      .catch((caught: unknown) => caught)) as {
      details: { issues: Array<{ code: string }> };
    };
    expect(error.details.issues).toMatchObject([{ code: "tree_truncated" }]);
  });

  test("a repository already followed is 409 and keeps its row", async () => {
    const { service, rows } = setup();
    const first = await service.register(caller(), { url: URL });
    expect(await refusal(service.register(caller(), { url: URL }))).toEqual([
      "ALREADY_EXISTS",
      "repository_already_registered",
    ]);
    expect([...rows.keys()]).toEqual([first.repository.id]);
  });

  test("a repository whose name and <owner>-<name> other repositories hold is 409", async () => {
    const { service, rows } = setup();
    const first = await service.register(caller(), { url: URL });
    expect(first.repository.source_name).toBe("skills");
    const row = rows.get(first.repository.id);
    if (!row) throw new Error("no row");
    // Two other repositories hold both names this one could take.
    rows.set(first.repository.id, { ...row, repositoryId: 98 });
    rows.set("taken", {
      ...row,
      id: "taken",
      repositoryId: 99,
      sourceName: "anthropics-skills",
    });
    const error = (await service
      .register(caller(), { url: URL })
      .catch((caught: unknown) => caught)) as {
      code: string;
      message: string;
      details: unknown;
    };
    expect(error.code).toBe("ALREADY_EXISTS");
    expect(error.details).toEqual({
      reason_code: "source_name_taken",
      holders: [
        {
          skill_repository_id: first.repository.id,
          repository: "anthropics/skills",
          source_name: "skills",
        },
        {
          skill_repository_id: "taken",
          repository: "anthropics/skills",
          source_name: "anthropics-skills",
        },
      ],
    });
    expect(error.message).toBe(
      "Other repositories of the workspace hold both names this one's skills could start with: anthropics/skills (skills), anthropics/skills (anthropics-skills)",
    );
    expect(rows.size).toBe(2);
  });
});

describe("removing and bringing back", () => {
  test("a removed repository stays listed as removed, and registering it again restores the same row", async () => {
    const { service, state, receipts } = setup();
    const first = await service.register(caller(), { url: URL });
    const id = first.repository.id;
    const removed = await service.remove(caller(), id);
    expect(removed.repository).toMatchObject({
      id,
      state: "removed",
      removed_by: USER,
    });
    expect(removed.receipt_id).not.toBeNull();
    expect((await service.remove(caller(), id)).receipt_id).toBeNull();
    expect((await service.list(caller())).items).toMatchObject([
      { id, state: "removed" },
    ]);
    // Removed: neither checked nor pointed elsewhere.
    expect(await refusal(service.checkNow(caller(), id))).toEqual([
      "BAD_REQUEST",
      "repository_removed",
    ]);
    expect(await refusal(service.setRef(caller(), id, "v2"))).toEqual([
      "BAD_REQUEST",
      "repository_removed",
    ]);

    state.refs.v2 = COMMIT_B;
    state.trees[COMMIT_B] = treeOf({
      "skills/pdf/SKILL.md": skillFile("pdf"),
      "skills/docx/SKILL.md": skillFile("docx"),
    });
    const restored = await service.register(caller(), { url: URL, ref: "v2" });
    expect(restored.outcome).toBe("restored");
    expect(restored.repository).toMatchObject({
      id,
      state: "active",
      ref: "v2",
      last_commit: COMMIT_B,
      removed_at: null,
      skill_count: 2,
    });
    expect(restored.skills.map((skill) => [skill.path, skill.enabled])).toEqual(
      [
        ["skills/docx", false],
        ["skills/pdf", false],
      ],
    );
    expect(receipts.map((receipt) => receipt.operation)).toEqual([
      "register_skill_repository",
      "remove_skill_repository",
      "register_skill_repository",
    ]);
  });

  test("an unknown repository is 404 for every change and read", async () => {
    const { service } = setup();
    const id = crypto.randomUUID();
    for (const run of [
      service.get(caller(), id),
      service.remove(caller(), id),
      service.checkNow(caller(), id),
      service.setRef(caller(), id, "v2"),
    ]) {
      expect((await refusal(run))[0]).toBe("NOT_FOUND");
    }
  });

  test("a member reads neither the list nor a repository", async () => {
    const { service } = setup();
    const { repository } = await service.register(caller(), { url: URL });
    expect((await refusal(service.list(caller("member"))))[0]).toBe(
      "FORBIDDEN",
    );
    expect(
      (await refusal(service.get(caller("member"), repository.id)))[0],
    ).toBe("FORBIDDEN");
  });
});

describe("지금 확인", () => {
  test("lists the commit the ref names now: new directories appear, gone ones stay marked", async () => {
    const { service, state } = setup();
    const { repository } = await service.register(caller(), { url: URL });
    state.refs.main = COMMIT_B;
    state.trees[COMMIT_B] = treeOf({
      "skills/docx/SKILL.md": skillFile("docx"),
    });
    state.calls.length = 0;
    const checked = await service.checkNow(caller(), repository.id);
    expect(checked.outcome).toBe("checked");
    expect(checked.repository).toMatchObject({
      last_commit: COMMIT_B,
      skill_count: 1,
      last_sync: {
        trigger: { kind: "manual", user_id: USER },
        commit: COMMIT_B,
        result: "listed",
      },
    });
    expect(checked.skills.map((skill) => [skill.path, skill.present])).toEqual([
      ["skills/docx", true],
      ["skills/pdf", false],
    ]);
    // By the stored installation, never by name.
    expect(state.calls).toEqual([
      "repositoryById",
      "resolve main",
      "tree b",
      "blobs",
      "repositoryById",
    ]);
  });

  test("a repository that turned private is asked nothing more: no ref, tree or file", async () => {
    const { service, state } = setup();
    const { repository } = await service.register(caller(), { url: URL });
    state.byId = [NOT_PUBLIC];
    state.calls.length = 0;
    const checked = await service.checkNow(caller(), repository.id);
    expect(checked.repository.last_sync).toMatchObject({
      result: "source_missing",
      commit: null,
    });
    expect(state.calls).toEqual(["repositoryById"]);
  });

  test("a listing that fails records why and leaves the skills as they were", async () => {
    const cases: Array<[string, (state: State) => Partial<State>]> = [
      [
        "github_unavailable",
        () => ({ fail: new GitHubAppCheckError("github_unreachable") }),
      ],
      ["source_missing", () => ({ refs: {} })],
      ["source_missing", () => ({ byId: [NOT_PUBLIC] })],
      ["source_missing", () => ({ byId: [null] })],
      // Public when asked, not public once its files were read.
      ["source_missing", () => ({ byId: [REPOSITORY, NOT_PUBLIC] })],
      ["source_missing", () => ({ byId: [REPOSITORY, null] })],
      ["rejected", (s) => cutShort(s, COMMIT_B)],
    ];
    for (const [result, arrange] of cases) {
      const { service, state } = setup();
      const { repository } = await service.register(caller(), { url: URL });
      state.refs.main = COMMIT_B;
      state.trees[COMMIT_B] = treeOf({
        "skills/docx/SKILL.md": skillFile("docx"),
      });
      Object.assign(state, arrange(state));
      const checked = await service.checkNow(caller(), repository.id);
      expect(String(checked.repository.last_sync?.result)).toBe(result);
      expect(checked.repository.last_commit).toBe(COMMIT_A);
      expect(checked.skills.map((skill) => skill.path)).toEqual(["skills/pdf"]);
    }
  });

  test("a repository whose App connection is gone is github_unavailable", async () => {
    const apps = [credential(CONNECTION)];
    const { service, state } = setup({ apps });
    const { repository } = await service.register(caller(), { url: URL });
    apps.length = 0;
    state.calls.length = 0;
    const checked = await service.checkNow(caller(), repository.id);
    expect(checked.repository.last_sync?.result).toBe("github_unavailable");
    expect(state.calls).toEqual([]);
  });

  test("a second check while one runs is queued, and the holder runs once more", async () => {
    const { service, state } = setup();
    const { repository } = await service.register(caller(), { url: URL });
    let release = () => {};
    state.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    state.calls.length = 0;
    const first = service.checkNow(caller(), repository.id);
    while (!state.calls.includes("tree a")) await Bun.sleep(1);
    expect((await service.checkNow(caller(), repository.id)).outcome).toBe(
      "queued",
    );
    state.gate = null;
    release();
    expect((await first).outcome).toBe("checked");
    while (state.calls.filter((call) => call === "tree a").length < 2)
      await Bun.sleep(1);
  });

  test("answers once its own read ends; a check that arrived meanwhile runs after the answer", async () => {
    const { service, state, failures } = setup();
    const { repository } = await service.register(caller(), { url: URL });
    let releaseOwn = () => {};
    state.gate = new Promise<void>((resolve) => {
      releaseOwn = resolve;
    });
    state.calls.length = 0;
    const first = service.checkNow(caller(), repository.id);
    while (!state.calls.includes("tree a")) await Bun.sleep(1);
    expect((await service.checkNow(caller(), repository.id)).outcome).toBe(
      "queued",
    );
    // The read kept meanwhile meets a GitHub that does not answer yet.
    let releaseRest = () => {};
    state.gate = new Promise<void>((resolve) => {
      releaseRest = resolve;
    });
    releaseOwn();
    expect((await first).outcome).toBe("checked");
    while (state.calls.filter((call) => call === "tree a").length < 2)
      await Bun.sleep(1);
    state.gate = null;
    releaseRest();
    while (
      (await service.get(caller(), repository.id)).repository.last_sync?.trigger
        .kind !== "manual"
    )
      await Bun.sleep(1);
    expect(failures).toEqual([]);
  });

  test("a read longer than an answer waits for answers running and goes on to record", async () => {
    const { service, state, failures } = setup({ answerMs: 20 });
    const { repository } = await service.register(caller(), { url: URL });
    let release = () => {};
    state.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    state.refs.main = COMMIT_B;
    state.trees[COMMIT_B] = treeOf({
      "skills/docx/SKILL.md": skillFile("docx"),
    });
    const answer = await service.checkNow(caller(), repository.id);
    expect(answer.outcome).toBe("running");
    expect(answer.repository.last_sync?.trigger.kind).toBe("register");
    state.gate = null;
    release();
    while (
      (await service.get(caller(), repository.id)).repository.last_sync?.trigger
        .kind !== "manual"
    )
      await Bun.sleep(1);
    const read = await service.get(caller(), repository.id);
    expect(read.repository.last_sync?.commit).toBe(COMMIT_B);
    expect(read.skills.map((skill) => skill.path)).toContain("skills/docx");
    expect(failures).toEqual([]);
  });

  test("a read going on after the answer that fails is logged with its repository: one kept meanwhile, and one that answered running", async () => {
    const down = () => {
      throw new Error("the store is down");
    };
    const kept = setup();
    const one = await kept.service.register(caller(), { url: URL });
    kept.state.calls.length = 0;
    let releaseOwn = () => {};
    kept.state.gate = new Promise<void>((resolve) => {
      releaseOwn = resolve;
    });
    const first = kept.service.checkNow(caller(), one.repository.id);
    while (!kept.state.calls.includes("tree a")) await Bun.sleep(1);
    await kept.service.checkNow(caller(), one.repository.id);
    let releaseRest = () => {};
    kept.state.gate = new Promise<void>((resolve) => {
      releaseRest = resolve;
    });
    releaseOwn();
    expect((await first).outcome).toBe("checked");
    const record = kept.store.record;
    kept.store.record = async () => down();
    kept.state.gate = null;
    releaseRest();
    for (let i = 0; i < 300 && kept.failures.length === 0; i++)
      await Bun.sleep(1);
    kept.store.record = record;
    expect(kept.failures).toMatchObject([
      {
        error: { message: "the store is down" },
        fields: {
          workspace_id: WORKSPACE,
          skill_repository_id: one.repository.id,
        },
      },
    ]);

    const late = setup({ answerMs: 20 });
    const two = await late.service.register(caller(), { url: URL });
    let release = () => {};
    late.state.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    expect(
      (await late.service.checkNow(caller(), two.repository.id)).outcome,
    ).toBe("running");
    late.store.record = async () => down();
    late.state.gate = null;
    release();
    for (let i = 0; i < 300 && late.failures.length === 0; i++)
      await Bun.sleep(1);
    expect(late.failures).toMatchObject([
      {
        error: { message: "the store is down" },
        fields: {
          workspace_id: WORKSPACE,
          skill_repository_id: two.repository.id,
        },
      },
    ]);
  });

  test("a removal while the listing reads GitHub leaves nothing written", async () => {
    const { service, state, rows } = setup();
    const { repository } = await service.register(caller(), { url: URL });
    state.refs.main = COMMIT_B;
    state.trees[COMMIT_B] = treeOf({
      "skills/docx/SKILL.md": skillFile("docx"),
    });
    let release = () => {};
    state.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const running = service.check(WORKSPACE, repository.id, {
      kind: "manual",
      userId: USER,
    });
    while (!state.calls.includes("tree b")) await Bun.sleep(1);
    await service.remove(caller(), repository.id);
    release();
    await running;
    const row = rows.get(repository.id);
    expect(row?.lastCommit).toBe(COMMIT_A);
    expect(row?.lastSync?.trigger.kind).toBe("register");
    expect(row?.skills.map((skill) => skill.path)).toEqual(["skills/pdf"]);
  });
});

describe("pointing a repository at another ref", () => {
  test("follows the new ref once GitHub resolves it, and lists there", async () => {
    const { service, state, receipts } = setup();
    const { repository } = await service.register(caller(), { url: URL });
    state.refs.v2 = COMMIT_B;
    state.trees[COMMIT_B] = treeOf({
      "skills/docx/SKILL.md": skillFile("docx"),
    });
    const changed = await service.setRef(caller(), repository.id, "v2");
    expect(changed.check).toBe("checked");
    expect(changed.receipt_id).not.toBeNull();
    expect(changed.repository).toMatchObject({
      ref: "v2",
      last_commit: COMMIT_B,
      last_sync: { trigger: { kind: "ref", user_id: USER }, result: "listed" },
    });
    expect(changed.skills.map((skill) => [skill.path, skill.present])).toEqual([
      ["skills/docx", true],
      ["skills/pdf", false],
    ]);
    expect(receipts.at(-1)?.operation).toBe("update_skill_repository_ref");
  });

  test("a ref GitHub does not resolve, or GitHub not answering, changes nothing", async () => {
    const { service, state, rows, receipts } = setup();
    const { repository } = await service.register(caller(), { url: URL });
    expect(
      await refusal(service.setRef(caller(), repository.id, "gone")),
    ).toEqual(["BAD_REQUEST", "ref_not_found"]);
    // No longer public: its refs are not asked for.
    state.refs.v2 = COMMIT_A;
    state.byId = [NOT_PUBLIC];
    state.calls.length = 0;
    expect(
      await refusal(service.setRef(caller(), repository.id, "v2")),
    ).toEqual(["BAD_REQUEST", "repository_not_public"]);
    expect(state.calls).toEqual(["repositoryById"]);
    state.fail = new GitHubAppCheckError("github_rejected");
    expect(
      await refusal(service.setRef(caller(), repository.id, "v2")),
    ).toEqual(["GITHUB_UNAVAILABLE", "github_app_auth_failed"]);
    expect(rows.get(repository.id)).toMatchObject({
      ref: "main",
      generation: 1,
    });
    expect(receipts).toHaveLength(1);
  });

  test("a repository that changed while its ref was checked is not pointed at it", async () => {
    const { service, state, rows, receipts } = setup();
    const { repository } = await service.register(caller(), { url: URL });
    state.refs.v2 = COMMIT_A;
    // A removal and a restore, or another ref change, landing meanwhile.
    state.onResolve = () => {
      const row = rows.get(repository.id);
      if (row) row.generation += 1;
    };
    expect(
      await refusal(service.setRef(caller(), repository.id, "v2")),
    ).toEqual(["REVISION_CONFLICT", "repository_changed"]);
    expect(rows.get(repository.id)).toMatchObject({
      ref: "main",
      generation: 2,
    });
    expect(receipts).toHaveLength(1);
  });

  test("the ref it already follows reads nothing and writes no receipt", async () => {
    const { service, state, rows, receipts } = setup();
    const { repository } = await service.register(caller(), { url: URL });
    state.calls.length = 0;
    const same = await service.setRef(caller(), repository.id, "main");
    expect([same.receipt_id, same.check]).toEqual([null, null]);
    expect(state.calls).toEqual([]);
    expect(receipts).toHaveLength(1);
    expect(rows.get(repository.id)).toMatchObject({ generation: 1 });
  });

  test("answers once the new ref's listing ends; a check that arrived meanwhile runs after the answer", async () => {
    const { service, state, failures } = setup();
    const { repository } = await service.register(caller(), { url: URL });
    state.refs.v2 = COMMIT_B;
    state.trees[COMMIT_B] = treeOf({
      "skills/docx/SKILL.md": skillFile("docx"),
    });
    let releaseOwn = () => {};
    state.gate = new Promise<void>((resolve) => {
      releaseOwn = resolve;
    });
    state.calls.length = 0;
    const changing = service.setRef(caller(), repository.id, "v2");
    while (!state.calls.includes("tree b")) await Bun.sleep(1);
    expect((await service.checkNow(caller(), repository.id)).outcome).toBe(
      "queued",
    );
    let releaseRest = () => {};
    state.gate = new Promise<void>((resolve) => {
      releaseRest = resolve;
    });
    releaseOwn();
    expect((await changing).check).toBe("checked");
    while (state.calls.filter((call) => call === "tree b").length < 2)
      await Bun.sleep(1);
    state.gate = null;
    releaseRest();
    while (
      (await service.get(caller(), repository.id)).repository.last_sync?.trigger
        .kind !== "manual"
    )
      await Bun.sleep(1);
    expect(failures).toEqual([]);
  });

  test("a change while a listing runs is queued; the old ref's listing writes nothing and the holder lists the new ref", async () => {
    const { service, state, rows } = setup();
    const { repository } = await service.register(caller(), { url: URL });
    state.refs.v2 = COMMIT_B;
    state.trees[COMMIT_B] = treeOf({
      "skills/docx/SKILL.md": skillFile("docx"),
    });
    let release = () => {};
    state.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    state.calls.length = 0;
    const running = service.checkNow(caller(), repository.id);
    while (!state.calls.includes("tree a")) await Bun.sleep(1);
    const changed = await service.setRef(caller(), repository.id, "v2");
    expect(changed.check).toBe("queued");
    // Still what the registration listed.
    expect(changed.repository.last_sync?.trigger.kind).toBe("register");
    state.gate = null;
    release();
    await running;
    // The listing at the new ref runs after the answer.
    while (rows.get(repository.id)?.lastSync?.trigger.kind !== "ref")
      await Bun.sleep(1);
    expect(rows.get(repository.id)).toMatchObject({
      ref: "v2",
      lastCommit: COMMIT_B,
      lastSync: { trigger: { kind: "ref" }, result: "listed" },
    });
    expect(state.calls.filter((call) => call.startsWith("tree"))).toEqual([
      "tree a",
      "tree b",
    ]);
  });
});

describe("what a listed skill shows", () => {
  test("a name another skill of the workspace holds is a conflict; a directory the listing refused is unavailable", async () => {
    const { service, state, owners } = setup();
    state.trees[COMMIT_A] = treeOf(
      {
        "skills/pdf/SKILL.md": skillFile("pdf"),
        "skills/taken/SKILL.md": skillFile("taken"),
        "skills/linked/SKILL.md": skillFile("linked"),
        "skills/linked/data.md": "../x",
        "copy/pdf/SKILL.md": skillFile("pdf"),
      },
      { "skills/linked/data.md": "120000" },
    );
    owners.set("skills:taken", "upload");
    owners.set("skills:linked", "github");
    const { skills } = await service.register(caller(), { url: URL });
    expect(
      skills.map((skill) => [
        skill.path,
        skill.status,
        skill.name_owner,
        skill.name_shared,
        skill.issues.map((issue) => issue.code),
      ]),
    ).toEqual([
      ["copy/pdf", "off", null, true, []],
      // Refused by the listing: that is said before who holds the name.
      [
        "skills/linked",
        "unavailable",
        "github",
        false,
        ["unsupported_entry_kind"],
      ],
      ["skills/pdf", "off", null, true, []],
      ["skills/taken", "conflict", "upload", false, []],
    ]);
  });
});

describe("switching a skill on and off", () => {
  async function listed(files?: Record<string, string>) {
    const all = setup();
    if (files) all.state.trees[COMMIT_A] = treeOf(files);
    const { repository, skills } = await all.service.register(caller(), {
      url: URL,
    });
    const pdf = skills.find((skill) => skill.path === "skills/pdf");
    if (!pdf) throw new Error("no skills/pdf");
    all.state.calls.length = 0;
    const on = (skillId = pdf.id) =>
      all.service.setSwitch(caller(), repository.id, skillId, true);
    const off = (skillId = pdf.id) =>
      all.service.setSwitch(caller(), repository.id, skillId, false);
    return { ...all, id: repository.id, pdf, skills, on, off };
  }

  test("on checks it at once: its files at the listing's commit are handed to the gate's write, and the answer shows it on", async () => {
    const { state, registered, receipts, id, pdf, on } = await listed({
      LICENSE: "x",
      "skills/pdf/SKILL.md": skillFile("pdf"),
    });
    const answer = await on();
    expect(answer.check).toBe("checked");
    expect(answer.receipt_id).toEqual(expect.any(String));
    expect(receipts.at(-1)).toEqual({
      operation: "set_skill_repository_switch",
      id: answer.receipt_id ?? "",
    });
    expect(answer.repository.last_sync).toMatchObject({
      trigger: { kind: "enable", user_id: USER },
      result: "listed",
    });
    expect(answer.skills).toMatchObject([
      {
        id: pdf.id,
        enabled: true,
        status: "on",
        name_owner: "github",
        current_version_id: "version:skills:pdf",
        last_check: {
          trigger: { kind: "enable", user_id: USER },
          commit: COMMIT_A,
          result: "passed",
          version_id: "version:skills:pdf",
        },
      },
    ]);
    expect(registered).toHaveLength(1);
    expect(registered[0]).toMatchObject({
      principal: { ownerId: WORKSPACE },
      name: "skills:pdf",
      slug: "skills",
      label: "skills:pdf",
      source: "github",
      skill: true,
      git: {
        location: {
          repositoryId: 7,
          path: "skills/pdf",
          ref: "main",
          commit: COMMIT_A,
        },
        // The skill's first version: a registration, by who switched it on.
        trigger: { kind: "register", deliveryId: null, userId: USER },
        repository: {
          skillRepositoryId: id,
          skillId: pdf.id,
          generation: 1,
          leaseToken: expect.any(String),
          grantId: answer.receipt_id,
          trigger: { kind: "enable", userId: USER },
          treeSha: pdf.tree_sha,
          rootFiles: ["LICENSE"],
        },
      },
    });
    expect(registered[0]?.files.map((file) => file.path)).toEqual([
      "skills/pdf/SKILL.md",
    ]);
    // The directory is read after the listing, and the repository asked once
    // more whether it is still public and whose it is.
    expect(state.calls.slice(-2)).toEqual([
      "read a skills/pdf",
      "repositoryById",
    ]);
  });

  test("off runs no check and keeps the version; the same switch again writes nothing; on again is a resume", async () => {
    const { registered, receipts, pdf, on, off } = await listed();
    await on();
    const written = receipts.length;
    expect((await on()).receipt_id).toBeNull();
    expect(registered).toHaveLength(1);
    const answer = await off();
    expect(answer.check).toBeNull();
    expect(answer.skills).toMatchObject([
      {
        id: pdf.id,
        enabled: false,
        status: "off",
        current_version_id: "version:skills:pdf",
      },
    ]);
    expect(receipts).toHaveLength(written + 1);
    expect(await off()).toMatchObject({ receipt_id: null, check: null });
    expect(registered).toHaveLength(1);
    await on();
    expect(registered[1]?.git?.trigger).toEqual({
      kind: "resume",
      deliveryId: null,
      userId: USER,
    });
  });

  test("on that took the skill from agents answers each; with none taken the answer has no detached_agents", async () => {
    const { store, on, off } = await listed();
    expect(await on()).not.toHaveProperty("detached_agents");
    await off();
    const setSwitch = store.setSwitch.bind(store);
    store.setSwitch = async (input) => {
      const result = await setSwitch(input);
      return result.outcome === "updated"
        ? {
            ...result,
            detached: [
              { agentId: "agent:a", mode: "required" },
              { agentId: "agent:b", mode: "required" },
            ],
          }
        : result;
    };
    expect((await on()).detached_agents).toEqual([
      { agent_id: "agent:a", mode: "required" },
      { agent_id: "agent:b", mode: "required" },
    ]);
  });

  test("a check that fails after a move that took the skill from agents still answers them; with none taken it fails the call", async () => {
    const { store, failures, on, off } = await listed();
    store.begin = async () => {
      throw new Error("store down");
    };
    await expect(on()).rejects.toThrow("store down");
    expect(failures).toEqual([]);
    await off();
    const setSwitch = store.setSwitch.bind(store);
    store.setSwitch = async (input) => {
      const result = await setSwitch(input);
      return result.outcome === "updated"
        ? { ...result, detached: [{ agentId: "agent:a", mode: "required" }] }
        : result;
    };
    store.begin = async () => {
      throw new Error("store down");
    };
    const answer = await on();
    expect(answer.check).toBeNull();
    expect(answer.detached_agents).toEqual([
      { agent_id: "agent:a", mode: "required" },
    ]);
    expect(answer.skills).toMatchObject([{ enabled: true }]);
    expect(failures).toMatchObject([
      {
        error: new Error("store down"),
        fields: { skill_repository_id: answer.repository.id },
      },
    ]);
  });

  test("only the one switched on is checked then; a check of the repository checks every skill switched on, each under a lease it extended", async () => {
    const { service, state, registered, extended, id, skills, on } =
      await listed({
        "skills/docx/SKILL.md": skillFile("docx"),
        "skills/pdf/SKILL.md": skillFile("pdf"),
        "skills/xlsx/SKILL.md": skillFile("xlsx"),
      });
    const docx = skills.find((skill) => skill.path === "skills/docx");
    if (!docx) throw new Error("no skills/docx");
    await on();
    await on(docx.id);
    expect(registered.map((input) => input.name)).toEqual([
      "skills:pdf",
      "skills:docx",
    ]);
    registered.length = 0;
    extended.length = 0;
    // Both changed upstream: a tree that passed is not read again.
    state.trees[COMMIT_A] = treeOf({
      "skills/docx/SKILL.md": `${skillFile("docx")}More.\n`,
      "skills/pdf/SKILL.md": `${skillFile("pdf")}More.\n`,
      "skills/xlsx/SKILL.md": skillFile("xlsx"),
    });
    const checked = await service.checkNow(caller(), id);
    expect(checked.outcome).toBe("checked");
    expect(registered.map((input) => input.name)).toEqual([
      "skills:docx",
      "skills:pdf",
    ]);
    expect(extended).toEqual([id, id]);
    // A person's check of a skill that has its version.
    expect(registered[0]?.git?.trigger).toMatchObject({ kind: "manual" });
    expect(checked.skills.map((skill) => [skill.path, skill.status])).toEqual([
      ["skills/docx", "on"],
      ["skills/pdf", "on"],
      ["skills/xlsx", "off"],
    ]);
  });

  test("on answers once its own check ends; a check that arrived meanwhile runs after the answer", async () => {
    const { service, state, failures, id, on } = await listed();
    let releaseOwn = () => {};
    state.gate = new Promise<void>((resolve) => {
      releaseOwn = resolve;
    });
    const answering = on();
    while (!state.calls.includes("tree a")) await Bun.sleep(1);
    expect((await service.checkNow(caller(), id)).outcome).toBe("queued");
    // The run kept meanwhile meets a GitHub that does not answer yet.
    let releaseRest = () => {};
    state.gate = new Promise<void>((resolve) => {
      releaseRest = resolve;
    });
    releaseOwn();
    const answer = await answering;
    expect(answer.check).toBe("checked");
    expect(
      answer.skills.find((skill) => skill.path === "skills/pdf"),
    ).toMatchObject({
      enabled: true,
      last_check: { trigger: { kind: "enable" }, result: "passed" },
    });
    while (state.calls.filter((call) => call === "tree a").length < 2)
      await Bun.sleep(1);
    state.gate = null;
    releaseRest();
    while (
      (await service.get(caller(), id)).repository.last_sync?.trigger.kind !==
      "manual"
    )
      await Bun.sleep(1);
    expect(failures).toEqual([]);
  });

  test("is refused for an unknown directory, one the listing refuses, a name held elsewhere, a removed repository and a member", async () => {
    const { service, owners, registered, id, skills, pdf, on } = await listed({
      "skills/pdf/SKILL.md": skillFile("pdf"),
      "skills/taken/SKILL.md": skillFile("taken"),
      "skills/linked/SKILL.md": skillFile("linked"),
      "skills/linked/data.md": "../x",
    });
    const at = (path: string) =>
      skills.find((skill) => skill.path === path)?.id ?? "";
    owners.set("skills:taken", "upload");
    expect(await refusal(on(crypto.randomUUID()))).toEqual([
      "NOT_FOUND",
      undefined,
    ]);
    expect(await refusal(on(at("skills/taken")))).toEqual([
      "ALREADY_EXISTS",
      "skill_name_conflict",
    ]);
    expect(
      (await refusal(service.setSwitch(caller("member"), id, pdf.id, true)))[0],
    ).toBe("FORBIDDEN");
    expect(
      await refusal(
        service.setSwitch(caller("owner", "api"), id, pdf.id, true),
      ),
    ).toEqual(["FORBIDDEN", "web_session_required"]);
    await service.remove(caller(), id);
    expect(await refusal(on())).toEqual(["BAD_REQUEST", "repository_removed"]);
    expect(registered).toEqual([]);
  });

  test("a directory the listing refuses is not switched on", async () => {
    const all = setup();
    all.state.trees[COMMIT_A] = treeOf(
      {
        "skills/linked/SKILL.md": skillFile("linked"),
        "skills/linked/data.md": "../x",
      },
      { "skills/linked/data.md": "120000" },
    );
    const { repository, skills } = await all.service.register(caller(), {
      url: URL,
    });
    expect(
      await refusal(
        all.service.setSwitch(
          caller(),
          repository.id,
          skills[0]?.id ?? "",
          true,
        ),
      ),
    ).toEqual(["BAD_REQUEST", "skill_listing_refused"]);
  });
});

/** A skill directory read in full: one SKILL.md of that name. */
const filesOf = (name: string): SkillTree => ({
  kind: "files",
  files: [
    {
      path: "SKILL.md",
      kind: "file",
      mode: 0o644,
      bytes: new TextEncoder().encode(skillFile(name)),
    },
  ],
});

describe("what a check of a skill switched on keeps when it wrote no version", () => {
  async function switching() {
    const all = setup();
    const { repository, skills } = await all.service.register(caller(), {
      url: URL,
    });
    const [pdf] = skills;
    if (!pdf) throw new Error("no skill");
    const on = async () => {
      const answer = await all.service.setSwitch(
        caller(),
        repository.id,
        pdf.id,
        true,
      );
      return { answer, skill: answer.skills[0] };
    };
    return { ...all, id: repository.id, on };
  }

  test("what the gate blocked: by rule and file, and on its source row as a refusal an older host reads", async () => {
    const { bundle, sourceChecks, on } = await switching();
    const blocks = [
      { rule: "secret", paths: ["skills/pdf/a.md"], samples: ["aws"] },
    ];
    bundle.answer = () => ({ outcome: "blocked", blocks });
    const { answer, skill } = await on();
    expect(answer.check).toBe("checked");
    expect(skill).toMatchObject({
      enabled: true,
      status: "failed",
      current_version_id: null,
      last_check: { result: "blocked", version_id: null, blocks },
    });
    expect(sourceChecks).toEqual([
      {
        trigger: { kind: "register", deliveryId: null, userId: USER },
        result: "rejected",
        issues: [
          {
            path: "a.md",
            code: "secret",
            message: "The automatic check refused this file.",
          },
        ],
      },
    ]);
  });

  test("a gate with no answer: kept as that, logged, and never a version", async () => {
    const { bundle, failures, sourceChecks, id, on } = await switching();
    bundle.answer = () => ({
      outcome: "gate_unavailable",
      detail: "gate timeout",
    });
    const { skill } = await on();
    expect(skill).toMatchObject({
      status: "failed",
      current_version_id: null,
      last_check: { result: "gate_unavailable" },
    });
    expect(sourceChecks).toEqual([null]);
    expect(failures).toMatchObject([
      {
        fields: {
          workspace_id: WORKSPACE,
          skill_repository_id: id,
          skill: "skills:pdf",
          detail: "gate timeout",
        },
      },
    ]);
  });

  test("what the checker refused, by its path inside the skill", async () => {
    const { bundle, on } = await switching();
    bundle.answer = () => ({
      outcome: "rejected",
      issues: [
        { path: "skills/pdf/run.sh", code: "denied_path", message: "no" },
      ],
    });
    expect((await on()).skill?.last_check).toMatchObject({
      result: "rejected",
      issues: [{ path: "run.sh", code: "denied_path", message: "no" }],
    });
  });

  test.each([
    ["a directory gone at that commit", { kind: "missing" }, "source_missing"],
    [
      "a directory refused before its files were read",
      {
        kind: "refused",
        issues: [{ path: "", code: "too_large", message: "no" }],
      },
      "rejected",
    ],
  ] as const)("%s", async (_what, tree, result) => {
    const { state, registered, on } = await switching();
    state.read = () => tree as SkillTree;
    expect((await on()).skill).toMatchObject({
      status: "failed",
      last_check: { result },
    });
    expect(registered).toEqual([]);
  });

  test("GitHub failing on the directory is kept as that; the repository turned private after the files, as gone", async () => {
    const failing = await switching();
    failing.state.read = () => {
      throw new GitHubAppCheckError("github_rejected");
    };
    expect((await failing.on()).skill?.last_check).toMatchObject({
      result: "github_unavailable",
    });
    expect(failing.registered).toEqual([]);

    const hidden = await switching();
    hidden.state.read = () => {
      hidden.state.repository = NOT_PUBLIC;
      return filesOf("pdf");
    };
    expect((await hidden.on()).skill?.last_check).toMatchObject({
      result: "source_missing",
    });
    expect(hidden.registered).toEqual([]);
  });

  test("a check another one took over is never reported as checked", async () => {
    const { bundle, service, id, on } = await switching();
    bundle.answer = () => ({ outcome: "lease_lost" });
    const { answer, skill } = await on();
    expect(answer.check).toBe("lease_lost");
    expect(skill).toMatchObject({ status: "checking", last_check: null });
    expect((await service.checkNow(caller(), id)).outcome).toBe("lease_lost");
  });

  test.each([
    "stale",
    "name_conflict",
    "baseline_changed",
    "withheld",
  ] as const)(
    "the version's own write said %s: this check adds nothing to it",
    async (outcome) => {
      const { bundle, sourceChecks, on } = await switching();
      bundle.answer = () =>
        (outcome === "withheld"
          ? { outcome, bundle: {} as never }
          : { outcome }) as BundleResult;
      const { answer, skill } = await on();
      expect(answer.check).toBe("checked");
      expect(skill?.last_check).toBeNull();
      expect(sourceChecks).toEqual([]);
    },
  );

  test("an outcome only an upload has is a bug, not a result", async () => {
    const { bundle, on } = await switching();
    bundle.answer = () => ({ outcome: "name_retired" });
    await expect(on()).rejects.toThrow("reached the name_retired path");
  });
});

/** skills/pdf at COMMIT_A as upstream changed it. */
function changed(state: State, more = "More.") {
  state.trees[COMMIT_A] = treeOf({
    "skills/pdf/SKILL.md": `${skillFile("pdf")}${more}\n`,
  });
}

describe("a check of a repository whose skills are switched on", () => {
  async function following() {
    const all = setup();
    const { repository, skills } = await all.service.register(caller(), {
      url: URL,
    });
    await all.service.setSwitch(
      caller(),
      repository.id,
      skills[0]?.id ?? "",
      true,
    );
    all.registered.length = 0;
    all.state.calls.length = 0;
    return { ...all, id: repository.id };
  }

  test("asks of a public repository only as `public`, its skills' files and another ref too", async () => {
    const { service, state, registered, id } = await following();
    state.refs.main = COMMIT_B;
    state.refs.v2 = COMMIT_B;
    state.trees[COMMIT_B] = treeOf({
      "skills/pdf/SKILL.md": `${skillFile("pdf")}Again.\n`,
    });
    await service.checkNow(caller(), id);
    await service.setRef(caller(), id, "v2");
    expect(state.calls).toContain("read b skills/pdf");
    expect(state.calls).toContain("resolve v2");
    expect(registered).not.toHaveLength(0);
    expect(new Set(state.asked)).toEqual(new Set(["public 40"]));
  });

  test("under another owner takes nothing: not the listing, not a file; the versions stay", async () => {
    const { service, state, registered, id } = await following();
    state.repository = { ...REPOSITORY, ownerId: 71 };
    state.refs.main = COMMIT_B;
    state.trees[COMMIT_B] = treeOf({
      "skills/pdf/SKILL.md": skillFile("pdf"),
      "skills/new/SKILL.md": skillFile("new"),
    });
    const checked = await service.checkNow(caller(), id);
    expect(checked.repository).toMatchObject({
      last_commit: COMMIT_A,
      skill_count: 1,
      last_sync: { result: "owner_changed", commit: null },
    });
    expect(checked.skills).toMatchObject([
      {
        path: "skills/pdf",
        status: "on",
        current_version_id: "version:skills:pdf",
      },
    ]);
    expect(registered).toEqual([]);
    expect(state.calls.filter((call) => call.startsWith("read"))).toEqual([]);
  });

  test("the owner changing between the listing and a skill's files stops that skill with nothing written", async () => {
    const { service, state, registered, sourceChecks, id } = await following();
    changed(state);
    state.read = () => {
      state.repository = { ...REPOSITORY, ownerId: 71 };
      return filesOf("pdf");
    };
    const checked = await service.checkNow(caller(), id);
    expect(checked.outcome).toBe("checked");
    expect(registered).toEqual([]);
    expect(sourceChecks).toEqual([]);
    expect(checked.skills[0]?.last_check).toMatchObject({ result: "passed" });
  });

  test("the daily pass checks what is due under its own trigger, and one repository failing leaves the next its check", async () => {
    const { service, state, bundle, registered, failures, due, dueAsked, id } =
      await following();
    due.push({ workspaceId: WORKSPACE, id: crypto.randomUUID() });
    due.push({ workspaceId: WORKSPACE, id });
    changed(state);
    expect(await service.daily()).toBe(2);
    expect(dueAsked).toEqual([
      {
        before: new Date("2026-11-27T00:00:00.000Z"),
        limit: 10,
        claimMs: 30 * 60_000,
      },
    ]);
    expect(registered).toHaveLength(1);
    expect(registered[0]?.git).toMatchObject({
      trigger: { kind: "daily", deliveryId: null, userId: null },
      repository: { trigger: { kind: "daily", userId: null } },
    });
    expect(failures).toEqual([]);

    bundle.answer = () => {
      throw new Error("the store is down");
    };
    changed(state, "Again.");
    due.push({ workspaceId: WORKSPACE, id });
    expect(await service.daily()).toBe(1);
    expect(failures).toMatchObject([
      {
        error: { message: "the store is down" },
        fields: { workspace_id: WORKSPACE, skill_repository_id: id },
      },
    ]);
  });

  test("a skill whose tree is the one that passed is not read again, and the log names it; a change upstream is read", async () => {
    const { service, state, registered, skipped, id } = await following();
    const checked = await service.checkNow(caller(), id);
    expect(checked.outcome).toBe("checked");
    expect(registered).toEqual([]);
    expect(state.calls.filter((call) => call.startsWith("read"))).toEqual([]);
    expect(skipped).toEqual([
      {
        workspace_id: WORKSPACE,
        skill_repository_id: id,
        trigger: "manual",
        commit: COMMIT_A,
        paths: ["skills/pdf"],
      },
    ]);
    // The version, and the check that passed it, stay as they were.
    expect(checked.skills[0]).toMatchObject({
      status: "on",
      current_version_id: "version:skills:pdf",
      last_check: { result: "passed", trigger: { kind: "enable" } },
    });

    changed(state);
    skipped.length = 0;
    await service.checkNow(caller(), id);
    expect(registered.map((input) => input.name)).toEqual(["skills:pdf"]);
    expect(skipped).toEqual([]);
  });

  test("a check whose lease passed to another while it skipped is not reported as checked, and logs nothing", async () => {
    const { service, store, rows, skipped, id } = await following();
    const skills = store.skills.bind(store);
    store.skills = async (...args) => {
      const row = rows.get(id);
      if (row) row.holder = crypto.randomUUID();
      return skills(...args);
    };
    expect((await service.checkNow(caller(), id)).outcome).toBe("lease_lost");
    expect(skipped).toEqual([]);
  });

  test("a held-back update that upstream takes back reads the tree that passed again, so its block clears", async () => {
    const { service, state, bundle, registered, id } = await following();
    const passedTree = state.trees[COMMIT_A];
    changed(state);
    bundle.answer = () => ({ outcome: "blocked", blocks: [] }) as never;
    const blocked = await service.checkNow(caller(), id);
    expect(blocked.skills[0]).toMatchObject({
      status: "on",
      last_check: { result: "blocked" },
    });

    if (passedTree) state.trees[COMMIT_A] = passedTree;
    bundle.answer = null;
    registered.length = 0;
    const back = await service.checkNow(caller(), id);
    expect(registered.map((input) => input.name)).toEqual(["skills:pdf"]);
    expect(back.skills[0]).toMatchObject({ last_check: { result: "passed" } });
  });

  test("switched on again, a skill is read whatever its tree", async () => {
    const { service, registered, skipped, id } = await following();
    const [pdf] = (await service.get(caller(), id)).skills;
    await service.setSwitch(caller(), id, pdf?.id ?? "", false);
    await service.setSwitch(caller(), id, pdf?.id ?? "", true);
    expect(registered.map((input) => input.name)).toEqual(["skills:pdf"]);
    expect(skipped).toEqual([]);
  });

  const V3 = "019a0000-0000-7000-8000-0000000000e3";
  const V5 = "019a0000-0000-7000-8000-0000000000e5";
  const waiting = (
    refusal: SkillRepositoryPendingVersion["refusal"] = null,
  ): SkillRepositoryPendingVersion => ({
    versionId: V5,
    version: 5,
    commit: COMMIT_B,
    baseline: { versionId: V3, version: 3, commit: COMMIT_A },
    current: { versionId: V3, version: 3, commit: COMMIT_A },
    gate: {
      digest: "d".repeat(64),
      baselineId: V3,
      generation: 1,
      grantId: "grant",
      treeSha: "t".repeat(40),
      commit: COMMIT_B,
      at: new Date("2026-11-28T00:00:00.000Z"),
      warnings: [],
      notices: [
        {
          rule: "new_url",
          paths: ["skills/pdf/SKILL.md"],
          samples: ["a.example"],
        },
      ],
    },
    refusal,
  });

  test("the repository says whether a check holds it", async () => {
    const { service, rows, id } = await following();
    const row = rows.get(id);
    if (!row) throw new Error("no repository");
    expect((await service.get(caller(), id)).repository.checking).toBe(false);
    row.checking = true;
    expect((await service.get(caller(), id)).repository.checking).toBe(true);
  });

  test("a waiting version shows what the gate found, GitHub's comparison and why an approval would be refused; it is no attention", async () => {
    const { service, rows, id } = await following();
    const [skill] = rows.get(id)?.skills ?? [];
    if (!skill) throw new Error("no skill");
    skill.pendingVersion = waiting("baseline_changed");
    const read = await service.get(caller(), id);
    expect(read.skills[0]?.notice).toBeNull();
    expect(read.skills[0]?.pending_version).toEqual({
      version_id: V5,
      version: 5,
      commit: COMMIT_B,
      baseline: { version_id: V3, version: 3, commit: COMMIT_A },
      current: { version_id: V3, version: 3, commit: COMMIT_A },
      compare_url: `https://github.com/anthropics/skills/compare/${COMMIT_A}...${COMMIT_B}`,
      checked_at: "2026-11-28T00:00:00.000Z",
      warnings: [],
      notices: [
        {
          rule: "new_url",
          paths: ["skills/pdf/SKILL.md"],
          samples: ["a.example"],
        },
      ],
      refusal: "baseline_changed",
    });
    // The update waits; the version in use stays.
    expect(read.skills[0]?.status).toBe("on");
    expect(read.repository.attention_count).toBe(0);
  });

  test("a first version waiting is awaiting approval and asks for no attention; with none waiting, the skill without a version does", async () => {
    const { service, rows, id } = await following();
    const [skill] = rows.get(id)?.skills ?? [];
    if (!skill) throw new Error("no skill");
    skill.currentVersionId = null;
    skill.pendingVersion = { ...waiting(), baseline: null, current: null };
    const first = await service.get(caller(), id);
    expect(first.skills[0]?.status).toBe("awaiting_approval");
    expect(first.skills[0]?.pending_version?.compare_url).toBeNull();
    expect(first.repository.attention_count).toBe(0);
    skill.pendingVersion = null;
    const none = await service.get(caller(), id);
    expect(none.skills[0]?.status).toBe("failed");
    expect(none.repository.attention_count).toBe(1);
  });

  test("a held-back update and a skill with no version count; a skill switched off does not", async () => {
    const { service, state, bundle, rows, id } = await following();
    changed(state);
    bundle.answer = () => ({ outcome: "blocked", blocks: [] }) as never;
    const held = await service.checkNow(caller(), id);
    expect(held.skills[0]?.status).toBe("on");
    expect(held.repository.attention_count).toBe(1);
    const [back] = rows.get(id)?.skills ?? [];
    if (!back?.lastCheck) throw new Error("no check");
    // Upstream went back to a version a manager refused.
    back.lastCheck = { ...back.lastCheck, result: "withheld" };
    expect((await service.get(caller(), id)).repository.attention_count).toBe(
      1,
    );

    const [skill] = rows.get(id)?.skills ?? [];
    if (!skill) throw new Error("no skill");
    skill.currentVersionId = null;
    expect((await service.get(caller(), id)).skills[0]?.status).toBe("failed");
    expect((await service.get(caller(), id)).repository.attention_count).toBe(
      1,
    );
    const off = await service.setSwitch(caller(), id, skill.id, false);
    expect(off.repository.attention_count).toBe(0);
  });

  test("an approval reads GitHub once more: public under the same owner is readable, anything else is not", async () => {
    const { service, state, id } = await following();
    expect(await service.readableForApproval(WORKSPACE, "nobody")).toBe(
      "not_repository",
    );
    expect(await service.readableForApproval(WORKSPACE, "skills:pdf")).toBe(
      "readable",
    );
    expect(state.calls).toEqual(["repositoryById"]);
    state.repository = NOT_PUBLIC;
    expect(await service.readableForApproval(WORKSPACE, "skills:pdf")).toBe(
      "unreadable",
    );
    state.repository = { ...REPOSITORY, ownerId: 71 };
    expect(await service.readableForApproval(WORKSPACE, "skills:pdf")).toBe(
      "unreadable",
    );
    state.repository = REPOSITORY;
    state.fail = new GitHubAppCheckError("github_unreachable");
    expect(await service.readableForApproval(WORKSPACE, "skills:pdf")).toBe(
      "unreadable",
    );
    state.fail = null;
    await service.remove(caller(), id);
    expect(await service.readableForApproval(WORKSPACE, "skills:pdf")).toBe(
      "unreadable",
    );
  });

  test("who uses the repository's skills is read by its managers", async () => {
    const { service, rows, id } = await following();
    const usage = await service.usage(caller(), id);
    const listed = rows.get(id)?.skills ?? [];
    expect(listed.length).toBeGreaterThan(0);
    expect(usage.skills.map((one) => one.skill_id)).toEqual(
      listed.map((one) => one.id),
    );
    expect(await refusal(service.usage(caller("member"), id))).toEqual([
      "FORBIDDEN",
      "role",
    ]);
    expect(await refusal(service.usage(caller(), crypto.randomUUID()))).toEqual(
      ["NOT_FOUND", undefined],
    );
  });
});

describe("a repository an installation of the App covers", () => {
  const COVERING: Covering = {
    id: 60,
    suspendedAt: null,
    permissions: { contents: "read", metadata: "read" },
  };

  async function installed() {
    const all = setup({ covering: { 1234: COVERING } });
    all.state.repository = NOT_PUBLIC;
    const { repository, skills } = await all.service.register(caller(), {
      url: URL,
    });
    all.state.calls.length = 0;
    all.state.asked.length = 0;
    return { ...all, id: repository.id, skillId: skills[0]?.id ?? "" };
  }

  test("registers through that installation, private as it is, and lists nothing installations alone would read", async () => {
    const { service, state, listedFor, coverAsked, receipts } = setup({
      covering: { 1234: COVERING },
    });
    state.repository = NOT_PUBLIC;
    const registered = await service.register(caller(), { url: URL });
    expect(registered.repository).toMatchObject({
      access: "installation",
      installation_id: 60,
      last_commit: COMMIT_A,
    });
    expect(registered.skills.map((skill) => skill.status)).toEqual(["off"]);
    expect(new Set(state.asked)).toEqual(new Set(["installation 60"]));
    expect(coverAsked).toEqual(["1234 anthropics/skills"]);
    expect(listedFor).toEqual([]);
    expect(receipts.map((one) => one.operation)).toEqual([
      "register_skill_repository",
    ]);
  });

  test("one that is suspended or not granted contents refuses it as not reachable, and the public path is not tried", async () => {
    for (const denied of [
      { ...COVERING, suspendedAt: new Date(0) },
      { ...COVERING, permissions: { metadata: "read" as const } },
    ]) {
      const { service, state, rows, listedFor } = setup({
        covering: { 1234: denied },
      });
      expect(await refusal(service.register(caller(), { url: URL }))).toEqual([
        "BAD_REQUEST",
        "repository_not_reachable",
      ]);
      expect(state.calls).toEqual([]);
      expect(listedFor).toEqual([]);
      expect(rows.size).toBe(0);
    }
  });

  test("a check after the installation went away, lost the contents grant or was suspended reads nothing and records access_lost", async () => {
    const { service, state, covering, id } = await installed();
    for (const after of [
      null,
      { ...COVERING, permissions: { metadata: "read" as const } },
      { ...COVERING, suspendedAt: new Date(0) },
    ]) {
      covering[1234] = after;
      const checked = await service.checkNow(caller(), id);
      expect(checked.repository).toMatchObject({
        installation_id: 60,
        last_commit: COMMIT_A,
        last_sync: { result: "access_lost", commit: null },
      });
      expect(state.calls).toEqual([]);
    }
    // Covered still, but GitHub no longer answers it to that installation.
    covering[1234] = COVERING;
    state.byId = [null];
    const gone = await service.checkNow(caller(), id);
    expect(gone.repository.last_sync).toMatchObject({
      result: "access_lost",
      commit: null,
    });
    expect(state.calls).toEqual(["repositoryById"]);
  });

  test("installed again under a new installation, a check moves the repository to it and reads with it", async () => {
    const { service, state, covering, moved, id } = await installed();
    covering[1234] = { ...COVERING, id: 61 };
    expect(await service.readableForApproval(WORKSPACE, "skills:pdf")).toBe(
      "unreadable",
    );
    const checked = await service.checkNow(caller(), id);
    expect(moved).toEqual([{ id, installationId: 61 }]);
    expect(checked.repository).toMatchObject({
      installation_id: 61,
      last_sync: { result: "listed", commit: COMMIT_A },
    });
    expect(new Set(state.asked)).toEqual(new Set(["installation 61"]));
  });

  test("a version waits for approval only while the installation it is read with still reads it", async () => {
    const { service, state, covering, id, skillId } = await installed();
    await service.setSwitch(caller(), id, skillId, true);
    expect(await service.readableForApproval(WORKSPACE, "skills:pdf")).toBe(
      "readable",
    );
    covering[1234] = null;
    expect(await service.readableForApproval(WORKSPACE, "skills:pdf")).toBe(
      "unreadable",
    );
    covering[1234] = COVERING;
    state.repository = { ...NOT_PUBLIC, ownerId: 71 };
    expect(await service.readableForApproval(WORKSPACE, "skills:pdf")).toBe(
      "unreadable",
    );
  });

  const PUSH = {
    connectionIds: [CONNECTION],
    installationId: 60,
    repositoryId: 7,
    ref: "refs/heads/main",
  };

  /** Until no check holds the repository: a push's checks run after it returns. */
  async function settled(rows: ReturnType<typeof setup>["rows"], id: string) {
    for (let i = 0; i < 200 && rows.get(id)?.holder !== null; i++) {
      await Bun.sleep(1);
    }
    expect(rows.get(id)?.holder).toBeNull();
  }

  test("a push checks the repositories the store matched under the push trigger, and the version keeps it as a webhook's", async () => {
    const { service, state, rows, registered, pushTargets, pushAsked, id } =
      await installed();
    const skillId = rows.get(id)?.skills[0]?.id ?? "";
    await service.setSwitch(caller(), id, skillId, true);
    registered.length = 0;
    changed(state);
    pushTargets.push({ workspaceId: WORKSPACE, id: id as SkillRepositoryId });
    expect(await service.pushed(PUSH)).toBe(1);
    expect(pushAsked).toEqual([PUSH]);
    await settled(rows, id);
    expect(rows.get(id)?.lastSync).toMatchObject({
      trigger: { kind: "push", userId: null },
      result: "listed",
      commit: COMMIT_A,
    });
    expect(registered).toHaveLength(1);
    expect(registered[0]?.git).toMatchObject({
      trigger: { kind: "webhook", deliveryId: null, userId: null },
      repository: { trigger: { kind: "push", userId: null } },
    });
  });

  test("a push to a repository its installation no longer reads reads nothing: the check asks GitHub first", async () => {
    const { service, state, rows, covering, pushTargets, id } =
      await installed();
    for (const after of [
      null,
      { ...COVERING, permissions: { metadata: "read" as const } },
      { ...COVERING, suspendedAt: new Date(0) },
    ]) {
      covering[1234] = after;
      pushTargets.push({ workspaceId: WORKSPACE, id: id as SkillRepositoryId });
      expect(await service.pushed(PUSH)).toBe(1);
      await settled(rows, id);
      expect(rows.get(id)?.lastSync).toMatchObject({
        trigger: { kind: "push" },
        result: "access_lost",
        commit: null,
      });
      expect(state.calls).toEqual([]);
    }
  });

  test("pushes that arrive while a check runs fold into one more run", async () => {
    const { service, state, rows, pushTargets, id } = await installed();
    let release = () => {};
    state.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    for (let i = 0; i < 3; i++) {
      pushTargets.push({ workspaceId: WORKSPACE, id: id as SkillRepositoryId });
      expect(await service.pushed(PUSH)).toBe(1);
    }
    for (let i = 0; i < 200 && !state.calls.includes("tree a"); i++) {
      await Bun.sleep(1);
    }
    state.gate = null;
    release();
    await settled(rows, id);
    expect(state.calls.filter((call) => call.startsWith("tree"))).toEqual([
      "tree a",
      "tree a",
    ]);
  });

  test("a push the store matched no repository for checks nothing", async () => {
    const { service, state, pushAsked } = await installed();
    expect(await service.pushed({ ...PUSH, ref: "refs/heads/other" })).toBe(0);
    expect(pushAsked).toEqual([{ ...PUSH, ref: "refs/heads/other" }]);
    expect(state.calls).toEqual([]);
  });
});

describe("a public repository an installation of the App comes to cover", () => {
  const COVERING: Covering = {
    id: 60,
    suspendedAt: null,
    permissions: { contents: "read" },
  };

  async function covered() {
    const all = setup();
    const { repository } = await all.service.register(caller(), { url: URL });
    all.covering[1234] = COVERING;
    all.state.calls.length = 0;
    all.state.asked.length = 0;
    return { ...all, id: repository.id };
  }

  test("is no longer read by the public path: a check records access_changed with nothing read, and its ref stays", async () => {
    const { service, state, rows, id } = await covered();
    const checked = await service.checkNow(caller(), id);
    expect(checked.repository).toMatchObject({
      access: "public",
      installation_id: 40,
      last_commit: COMMIT_A,
      last_sync: { result: "access_changed", commit: null },
    });
    expect(state.calls).toEqual([]);
    expect(await refusal(service.setRef(caller(), id, "v2"))).toEqual([
      "BAD_REQUEST",
      "access_changed",
    ]);
    expect(rows.get(id)?.ref).toBe("main");
    expect(await service.readableForApproval(WORKSPACE, "skills:pdf")).not.toBe(
      "readable",
    );
  });

  test("is read with that installation once a manager says so, and checked with it", async () => {
    const { service, state, receipts, id } = await covered();
    const moved = await service.setAccess(caller(), id);
    expect(moved.repository).toMatchObject({
      access: "installation",
      installation_id: 60,
      last_sync: {
        trigger: { kind: "manual", user_id: USER },
        result: "listed",
      },
    });
    expect(moved.receipt_id).not.toBeNull();
    expect(moved.check).toBe("checked");
    expect(receipts.at(-1)?.operation).toBe("update_skill_repository_access");
    expect(new Set(state.asked)).toEqual(new Set(["installation 60"]));
    const again = await service.setAccess(caller(), id);
    expect([again.receipt_id, again.check]).toEqual([null, null]);
    expect(receipts.at(-1)?.operation).toBe("update_skill_repository_access");
  });

  test("answers once its own check with the installation ends; a check that arrived meanwhile runs after the answer", async () => {
    const { service, state, rows, failures, id } = await covered();
    let releaseOwn = () => {};
    state.gate = new Promise<void>((resolve) => {
      releaseOwn = resolve;
    });
    const moving = service.setAccess(caller(), id);
    while (!state.calls.includes("tree a")) await Bun.sleep(1);
    expect((await service.checkNow(caller(), id)).outcome).toBe("queued");
    let releaseRest = () => {};
    state.gate = new Promise<void>((resolve) => {
      releaseRest = resolve;
    });
    releaseOwn();
    expect((await moving).check).toBe("checked");
    while (state.calls.filter((call) => call === "tree a").length < 2)
      await Bun.sleep(1);
    state.gate = null;
    releaseRest();
    while (rows.get(id)?.holder !== null) await Bun.sleep(1);
    expect(failures).toEqual([]);
  });

  test("is refused for a member, with no installation to read with, and under another owner", async () => {
    const { service, state, covering, rows, id } = await covered();
    expect((await refusal(service.setAccess(caller("member"), id)))[0]).toBe(
      "FORBIDDEN",
    );
    covering[1234] = { ...COVERING, suspendedAt: new Date(0) };
    expect(await refusal(service.setAccess(caller(), id))).toEqual([
      "BAD_REQUEST",
      "repository_not_reachable",
    ]);
    covering[1234] = COVERING;
    state.repository = { ...REPOSITORY, ownerId: 71 };
    expect(await refusal(service.setAccess(caller(), id))).toEqual([
      "BAD_REQUEST",
      "owner_changed",
    ]);
    expect(rows.get(id)?.access).toBe("public");
  });
});

describe("GitHub's rate limit past a minute", () => {
  const waitFor = (reset: string) =>
    new GitHubAppCheckError("github_unreachable", 429, new Date(reset));

  /** A repository listed and its one skill on, on 11-28 at midnight. */
  async function listed() {
    let at = new Date("2026-11-28T00:00:00.000Z");
    const all = setup({ now: () => at });
    const { repository, skills } = await all.service.register(caller(), {
      url: URL,
    });
    await all.service.setSwitch(
      caller(),
      repository.id,
      skills[0]?.id ?? "",
      true,
    );
    all.registered.length = 0;
    all.state.calls.length = 0;
    return {
      ...all,
      id: repository.id,
      clock: (next: string) => {
        at = new Date(next);
      },
    };
  }

  test("waits for the reset with no failure kept, reads again after it, and waits again for the next", async () => {
    const { service, state, rows, failures, sourceChecks, id, clock } =
      await listed();
    clock("2026-11-29T00:00:01.000Z");
    state.fail = waitFor("2026-11-29T00:10:01.000Z");
    expect(await service.daily()).toBe(1);
    const held = await service.get(caller(), id);
    // The sync's own time is the check's; the day counts from the reset.
    expect(held.repository.last_sync).toEqual({
      at: "2026-11-29T00:00:01.000Z",
      trigger: { kind: "daily", user_id: null },
      commit: null,
      result: "github_waiting",
      issues: [],
      retry_at: "2026-11-29T00:10:01.000Z",
    });
    expect(rows.get(id)?.dayFrom?.toISOString()).toBe(
      "2026-11-28T00:10:01.000Z",
    );
    // What was listed before stays in use.
    expect(held.repository.skill_count).toBe(1);
    expect(held.skills).toMatchObject([
      {
        path: "skills/pdf",
        status: "on",
        current_version_id: "version:skills:pdf",
        last_check: { at: "2026-11-28T00:00:00.000Z", result: "passed" },
      },
    ]);
    expect(failures).toEqual([]);
    expect(sourceChecks).toEqual([]);

    // Before the reset nothing is due and GitHub is not asked.
    state.calls.length = 0;
    clock("2026-11-29T00:10:00.000Z");
    expect(await service.daily()).toBe(0);
    expect(state.calls).toEqual([]);

    clock("2026-11-29T00:10:02.000Z");
    state.fail = null;
    expect(await service.daily()).toBe(1);
    expect((await service.get(caller(), id)).repository.last_sync).toEqual({
      at: "2026-11-29T00:10:02.000Z",
      trigger: { kind: "daily", user_id: null },
      commit: COMMIT_A,
      result: "listed",
      issues: [],
    });

    clock("2026-11-30T00:10:03.000Z");
    state.fail = waitFor("2026-11-30T01:00:00.000Z");
    expect(await service.daily()).toBe(1);
    expect(
      (await service.get(caller(), id)).repository.last_sync,
    ).toMatchObject({
      result: "github_waiting",
      retry_at: "2026-11-30T01:00:00.000Z",
    });
    expect(rows.get(id)?.dayFrom?.toISOString()).toBe(
      "2026-11-29T01:00:00.000Z",
    );
    expect(failures).toEqual([]);
  });

  test("a reset more than a day off goes back to the usual daily read, and shows that time", async () => {
    const { service, state, rows, failures, id, clock } = await listed();
    clock("2026-11-29T00:00:01.000Z");
    // The reset is three days on.
    state.fail = waitFor("2026-12-02T00:00:01.000Z");
    expect(await service.daily()).toBe(1);
    expect(
      (await service.get(caller(), id)).repository.last_sync,
    ).toMatchObject({
      at: "2026-11-29T00:00:01.000Z",
      result: "github_waiting",
      retry_at: "2026-11-30T00:00:01.000Z",
    });
    // The day counts from this check, as on any daily read.
    expect(rows.get(id)?.dayFrom?.toISOString()).toBe(
      "2026-11-29T00:00:01.000Z",
    );
    expect(failures).toEqual([]);

    state.calls.length = 0;
    clock("2026-11-30T00:00:00.000Z");
    expect(await service.daily()).toBe(0);
    expect(state.calls).toEqual([]);

    clock("2026-11-30T00:00:02.000Z");
    expect(await service.daily()).toBe(1);
  });

  test("met while a skill's files are read, the skill keeps its last check and the repository waits", async () => {
    const { service, state, failures, sourceChecks, id, clock } =
      await listed();
    clock("2026-11-29T00:00:01.000Z");
    changed(state);
    state.read = () => {
      throw waitFor("2026-11-29T00:10:01.000Z");
    };
    expect(await service.daily()).toBe(1);
    const held = await service.get(caller(), id);
    expect(held.repository.last_sync).toMatchObject({
      result: "github_waiting",
      commit: COMMIT_A,
      retry_at: "2026-11-29T00:10:01.000Z",
    });
    expect(held.skills).toMatchObject([
      {
        path: "skills/pdf",
        status: "on",
        last_check: { at: "2026-11-28T00:00:00.000Z", result: "passed" },
      },
    ]);
    expect(sourceChecks).toEqual([]);
    expect(failures).toEqual([]);
  });

  test("a person's check answers 200 checked, saying it waits and until when", async () => {
    const { service, state, id } = await listed();
    state.fail = waitFor("2026-11-28T00:10:00.000Z");
    const checked = await service.checkNow(caller(), id);
    expect(checked.outcome).toBe("checked");
    expect(checked.repository.last_sync).toMatchObject({
      result: "github_waiting",
      retry_at: "2026-11-28T00:10:00.000Z",
    });
  });

  test("registering and a ref change answer 502 GITHUB_UNAVAILABLE with retry_at and keep nothing", async () => {
    const { service, state, rows, id } = await listed();
    state.fail = waitFor("2026-11-28T00:10:00.000Z");
    const details = {
      reason_code: "github_unavailable",
      retry_at: "2026-11-28T00:10:00.000Z",
    };
    expect(
      await service
        .register(caller(), { url: "https://github.com/acme/more" })
        .catch((caught: unknown) => caught),
    ).toMatchObject({ code: "GITHUB_UNAVAILABLE", details });
    expect(
      await service
        .setRef(caller(), id, "v2")
        .catch((caught: unknown) => caught),
    ).toMatchObject({ code: "GITHUB_UNAVAILABLE", details });
    expect(rows.size).toBe(1);
    expect(rows.get(id)?.ref).toBe("main");
  });
});

describe("each store outcome keeps its code, words, status and receipt byte for byte", () => {
  const RECEIPT = crypto.randomUUID();
  const OTHER = crypto.randomUUID();
  const HOLDERS = [
    { id: crypto.randomUUID(), repository: "acme/a", sourceName: "a" },
    { id: crypto.randomUUID(), repository: "acme/b", sourceName: "b" },
  ];

  type Method = "register" | "remove" | "setRef" | "setAccess" | "setSwitch";
  type Answer = { receipt_id: string | null } | undefined;

  /** Registers one repository, then lets `method`'s store write answer `result`. */
  async function answered(
    method: Method,
    result: (row: SkillRepository) => Record<string, unknown>,
  ): Promise<Answer> {
    const all = setup();
    const { repository, skills } = await all.service.register(caller(), {
      url: URL,
    });
    const row = await all.store.find(WORKSPACE, repository.id);
    if (row === null) throw new Error("not registered");
    Object.assign(all.store, { [method]: async () => result(row) });
    switch (method) {
      case "register":
        return all.service.register(caller(), { url: URL });
      case "remove":
        return all.service.remove(caller(), repository.id);
      case "setRef":
        all.state.refs.v2 = COMMIT_A;
        return all.service.setRef(caller(), repository.id, "v2");
      case "setAccess":
        all.covering[1234] = {
          id: 60,
          suspendedAt: null,
          permissions: { contents: "read" },
        };
        return all.service.setAccess(caller(), repository.id);
      case "setSwitch": {
        const [skill] = skills;
        if (skill === undefined) throw new Error("no skill listed");
        return all.service.setSwitch(caller(), repository.id, skill.id, false);
      }
    }
  }

  const error = (
    code: string,
    message: string,
    status: number,
    details: unknown = null,
  ) => ({ code, message, status, retry: undefined, details });
  const NOT_FOUND = error("NOT_FOUND", "Resource not found", 404);
  const INACTIVE = error(
    "FORBIDDEN",
    "This principal is no longer a member of the workspace",
    403,
  );
  const OUTRANKED = error(
    "FORBIDDEN",
    "The caller no longer holds this right",
    403,
    { reason_code: "role" },
  );
  const MISMATCH = error(
    "VERSION_MISMATCH",
    "The repository was removed, registered again or pointed at another ref since it was read, or a listing renamed the directory being switched on; read it again",
    412,
    { reason_code: "repository_changed", current_generation: 5 },
  );
  const REF_RACED = error(
    "REVISION_CONFLICT",
    "The repository changed while its ref was checked; send the change again",
    409,
    { reason_code: "repository_changed" },
  );
  const ACCESS_RACED = error(
    "REVISION_CONFLICT",
    "The repository changed while its installation was looked up; send the change again",
    409,
    { reason_code: "repository_changed" },
  );
  const REMOVED = error(
    "BAD_REQUEST",
    "The repository is removed; register it again to bring it back",
    400,
    { reason_code: "repository_removed" },
  );
  const LISTING_REFUSED = error(
    "BAD_REQUEST",
    "The listing check refuses this directory; its issues say why",
    400,
    { reason_code: "skill_listing_refused" },
  );
  const MISSING = error(
    "BAD_REQUEST",
    "The directory is gone from the repository",
    400,
    { reason_code: "skill_missing" },
  );
  const NAME_CONFLICT = (owner: "upload" | "github") =>
    error(
      "ALREADY_EXISTS",
      "Another skill of the workspace holds this name; the one that had a version first keeps it",
      409,
      { reason_code: "skill_name_conflict", name_owner: owner },
    );
  const ALREADY = error(
    "ALREADY_EXISTS",
    "The workspace already follows that repository; change its ref instead",
    409,
    {
      reason_code: "repository_already_registered",
      skill_repository_id: OTHER,
    },
  );
  const TAKEN_BY_NONE = error(
    "ALREADY_EXISTS",
    "Other repositories of the workspace hold both names this one's skills could start with",
    409,
    { reason_code: "source_name_taken", holders: [] },
  );
  const TAKEN = error(
    "ALREADY_EXISTS",
    "Other repositories of the workspace hold both names this one's skills could start with: acme/a (a), acme/b (b)",
    409,
    {
      reason_code: "source_name_taken",
      holders: HOLDERS.map((one) => ({
        skill_repository_id: one.id,
        repository: one.repository,
        source_name: one.sourceName,
      })),
    },
  );
  const WRITTEN = { receipt_id: RECEIPT };
  const KEPT = { receipt_id: null };

  const ROWS: [Method, (row: SkillRepository) => object, unknown][] = [
    [
      "register",
      (row) => ({ outcome: "registered", repository: row, receiptId: RECEIPT }),
      WRITTEN,
    ],
    [
      "register",
      (row) => ({ outcome: "restored", repository: row, receiptId: RECEIPT }),
      WRITTEN,
    ],
    [
      "register",
      () => ({ outcome: "already_registered", repository: { id: OTHER } }),
      ALREADY,
    ],
    [
      "register",
      () => ({ outcome: "source_name_taken", holders: [] }),
      TAKEN_BY_NONE,
    ],
    [
      "register",
      () => ({ outcome: "source_name_taken", holders: HOLDERS }),
      TAKEN,
    ],
    ["register", () => ({ outcome: "actor_inactive" }), INACTIVE],
    ["register", () => ({ outcome: "outranked" }), OUTRANKED],
    [
      "remove",
      (row) => ({ outcome: "removed", repository: row, receiptId: RECEIPT }),
      WRITTEN,
    ],
    ["remove", (row) => ({ outcome: "unchanged", repository: row }), KEPT],
    ["remove", () => ({ outcome: "not_found" }), NOT_FOUND],
    ["remove", () => ({ outcome: "actor_inactive" }), INACTIVE],
    ["remove", () => ({ outcome: "outranked" }), OUTRANKED],
    ...(["setRef", "setAccess"] as const).flatMap(
      (method): [Method, (row: SkillRepository) => object, unknown][] => [
        [
          method,
          (row) => ({
            outcome: "updated",
            repository: row,
            receiptId: RECEIPT,
          }),
          WRITTEN,
        ],
        [method, (row) => ({ outcome: "unchanged", repository: row }), KEPT],
        [
          method,
          () => ({ outcome: "changed" }),
          method === "setRef" ? REF_RACED : ACCESS_RACED,
        ],
        [method, () => ({ outcome: "mismatch", current: 5 }), MISMATCH],
        [method, () => ({ outcome: "not_found" }), NOT_FOUND],
        [method, () => ({ outcome: "actor_inactive" }), INACTIVE],
        [method, () => ({ outcome: "outranked" }), OUTRANKED],
      ],
    ),
    [
      "setSwitch",
      () => ({ outcome: "updated", receiptId: RECEIPT, detached: [] }),
      WRITTEN,
    ],
    ["setSwitch", () => ({ outcome: "unchanged" }), KEPT],
    ["setSwitch", () => ({ outcome: "not_found" }), NOT_FOUND],
    ["setSwitch", () => ({ outcome: "removed" }), REMOVED],
    ["setSwitch", () => ({ outcome: "unavailable" }), LISTING_REFUSED],
    ["setSwitch", () => ({ outcome: "missing" }), MISSING],
    [
      "setSwitch",
      () => ({ outcome: "name_conflict", owner: "upload" }),
      NAME_CONFLICT("upload"),
    ],
    [
      "setSwitch",
      () => ({ outcome: "name_conflict", owner: "github" }),
      NAME_CONFLICT("github"),
    ],
    ["setSwitch", () => ({ outcome: "mismatch", current: 5 }), MISMATCH],
    ["setSwitch", () => ({ outcome: "actor_inactive" }), INACTIVE],
    ["setSwitch", () => ({ outcome: "outranked" }), OUTRANKED],
  ];

  for (const [method, result, expected] of ROWS) {
    const shown = result({} as SkillRepository) as Record<string, unknown>;
    const more = Array.isArray(shown.holders)
      ? ` (${shown.holders.length} holders)`
      : typeof shown.owner === "string"
        ? ` (${shown.owner})`
        : "";
    test(`${method} → ${shown.outcome}${more}`, async () => {
      let seen: unknown;
      try {
        const answer = await answered(
          method,
          result as (row: SkillRepository) => Record<string, unknown>,
        );
        seen =
          answer === undefined ? answer : { receipt_id: answer.receipt_id };
      } catch (thrown) {
        if (!(thrown instanceof SessionServiceError)) throw thrown;
        seen = {
          code: thrown.code,
          message: thrown.message,
          status: API_ERROR_DEFINITIONS[thrown.code].status,
          retry: thrown.retry,
          details: thrown.details,
        };
      }
      expect(seen).toEqual(expected);
    });
  }

  // No write answers these: a kind the service does not know, or a name every
  // object inherits, is no refusal, and the call answers nothing.
  for (const method of [
    "register",
    "remove",
    "setRef",
    "setAccess",
    "setSwitch",
  ] as const) {
    for (const outcome of ["no_such_outcome", "toString"]) {
      test(`${method} → ${outcome} answers nothing`, async () => {
        expect(await answered(method, () => ({ outcome }))).toBeUndefined();
      });
    }
  }
});
