import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { scopesForRole } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  agents,
  createPostgresExtensionBundleStore,
  createPostgresSkillDefaultInstallStore,
  createPostgresSkillRepositoryStore,
  extensionBundles,
  memberships,
  receipts,
  skillGitSources,
  skillRepositories,
  users,
  workspaces,
} from "@werft-ai/db";
import { fixtureRelease } from "@werft-ai/db/testing/spec-pins";
import {
  createGitHubAppDirectory,
  createGitHubSkillReader,
} from "@werft-ai/forge-github";
import {
  callerFor,
  createAuthorizationPolicy,
  createExtensionBundleService,
  createSkillRepositoryService,
  createSkillService,
  EXTENSION_MANAGER_ROLES,
  type ExtensionBundleStore,
  type GitHubAppCredential,
  plainTextHostExtractor,
  resolveSessionExtensions,
  type SecretFinding,
} from "@werft-ai/platform";
import { inProcessSkillGate } from "@werft-ai/platform/testing/skill-gate";
import {
  createTempDatabase,
  type FakeGitHub,
  startFakeGitHub,
  type TempDatabase,
} from "@werft-ai/testkit";
import { createMemoryCheckpointObjectStore } from "@werft-ai/testkit/checkpoint-objects";
import {
  ANTHROPIC_SKILLS_LISTED,
  ANTHROPIC_SKILLS_PLUGINS,
  ANTHROPIC_SKILLS_UNLISTED,
  anthropicSkillsFolders,
  anthropicSkillsMarketplace,
  MARKETPLACE_REFUSALS,
} from "@werft-ai/testkit/skill-marketplace-fixtures";
import { asc, eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { skillGateProcess } from "../wiring/skill-gate.ts";

const integration = process.env.QUEUE_DATABASE_URL ? describe : describe.skip;

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const privateKey = keys.privateKey
  .export({ type: "pkcs1", format: "pem" })
  .toString();
const publicKey = keys.publicKey
  .export({ type: "spki", format: "pem" })
  .toString();
const APP_ID = 101;
const INSTALLATION = 77;

const skillMd = (name: string, body = "Body.") =>
  `---\nname: ${name}\ndescription: Use for ${name}\n---\n${body}\n`;

integration("skill repositories against fake GitHub", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  let github: FakeGitHub;
  const connections = new Map<string, GitHubAppCredential>();
  let service: ReturnType<typeof createSkillRepositoryService>;
  let skillService: ReturnType<typeof createSkillService>;
  let bundleStore: ExtensionBundleStore;
  /** The secret scan: the image's gitleaks is not here. The rules run as they do in the API. */
  const gate = {
    findings: [] as SecretFinding[],
    /** Runs once the rules passed a version, before its write. */
    during: null as (() => Promise<void>) | null,
  };
  let seq = 0;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "skill_repositories_it" });
    pool = new Pool({ connectionString: database.url, max: 6 });
    db = drizzle(pool, { schema });
    // The App's one installation covers acme/home and nothing else.
    github = await startFakeGitHub({
      appId: APP_ID,
      publicKey,
      installationId: INSTALLATION,
      installedOn: ["acme/home"],
    });
    await github.createRepository("acme", "home", { "README.md": "x\n" });
    const directory = createGitHubAppDirectory({ retryAfterBaseMs: 1 });
    bundleStore = createPostgresExtensionBundleStore(db);
    service = createSkillRepositoryService({
      authorization: createAuthorizationPolicy({}),
      store: createPostgresSkillRepositoryStore(db),
      reader: createGitHubSkillReader({ retryAfterBaseMs: 1 }),
      apps: async (workspaceId) =>
        [...connections.values()].filter(
          (one) => one.workspaceId === workspaceId,
        ),
      installations: (app) => directory.installations(app),
      installationFor: (app, repo) => directory.installationFor(app, repo),
      installation: (app, installationId) =>
        directory.installation(app, installationId),
      bundles: createExtensionBundleService({
        store: bundleStore,
        objects: createMemoryCheckpointObjectStore(),
        hosts: plainTextHostExtractor,
        gate: {
          runner: skillGateProcess(),
          secrets: {
            async scan() {
              await gate.during?.();
              return { kind: "scanned", findings: gate.findings };
            },
          },
          allowedHosts: async () => new Set(),
          pythonModules: async () => null,
        },
      }),
    });
    skillService = createSkillService({
      authorization: createAuthorizationPolicy({}),
      store: bundleStore,
      objects: createMemoryCheckpointObjectStore(),
      hosts: plainTextHostExtractor,
      gate: inProcessSkillGate(),
      defaultInstalls: createPostgresSkillDefaultInstallStore(db),
      repositoryAccess: (workspaceId, name) =>
        service.readableForApproval(workspaceId, name),
    });
  }, 60_000);

  afterAll(async () => {
    await github.stop();
    await pool.end();
    await database.drop();
  }, 60_000);

  /** A workspace with an admin and its author App on the fake. */
  async function workspace() {
    const workspaceId = randomUUID();
    const slug = `ws-${workspaceId.slice(0, 8)}`;
    await db.insert(workspaces).values({ id: workspaceId, slug, name: slug });
    const connectionId = randomUUID();
    await pool.query(
      `INSERT INTO github_apps (id, workspace_id, role, app_id, slug, name, html_url, api_base)
       VALUES ($1, $2, 'author', $3, 's', 'n', 'https://github.com/apps/s', $4)`,
      [connectionId, workspaceId, APP_ID, github.origin],
    );
    connections.set(connectionId, {
      id: connectionId,
      workspaceId,
      appId: APP_ID,
      apiBase: github.origin,
      privateKey,
      updatedAt: new Date(),
    });
    const userId = randomUUID();
    await db.insert(users).values({
      id: userId,
      email: `admin-${userId}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: "admin",
    });
    await db.insert(memberships).values({ workspaceId, userId, role: "admin" });
    const caller = callerFor(
      {
        kind: "user",
        id: userId,
        workspace_id: workspaceId,
        role: "admin",
        scopes: [...scopesForRole("admin")],
      },
      { kind: "web" },
      randomUUID(),
    );
    return { workspaceId, connectionId, userId, caller };
  }

  /** A public repository of the fake that the App is not installed on. */
  async function publicRepository(
    files: Record<string, string> = {
      LICENSE: "Apache\n",
      "skills/pdf/SKILL.md": skillMd("pdf"),
      "skills/pdf/scripts/fill.py": "print(1)\n",
      "skills/notes/SKILL.md": skillMd("notes"),
    },
  ) {
    seq += 1;
    const name = `skills-${seq}`;
    const repositoryId = await github.createRepository(
      "anthropics",
      name,
      files,
      { private: false, ownerId: 4242, license: "Apache-2.0" },
    );
    return {
      name,
      repositoryId,
      url: `https://github.com/anthropics/${name}`,
      head: async () =>
        (await github.refs("anthropics", name))["refs/heads/main"] ?? "",
      write: (changes: Record<string, string | null | { symlink: string }>) =>
        github.writeFiles("anthropics", name, "main", changes),
    };
  }

  const refusal = async (run: Promise<unknown>) => {
    const error = (await run.catch((caught: unknown) => caught)) as {
      code?: string;
      details?: { reason_code?: string };
    };
    return [error.code, error.details?.reason_code];
  };

  const waitFor = async (hold: { waiting(): number }) => {
    for (let tries = 0; hold.waiting() === 0 && tries < 250; tries += 1) {
      await Bun.sleep(20);
    }
    expect(hold.waiting()).toBeGreaterThan(0);
  };

  test("registers a public repository the App is not installed on, listing its skills off and fetching only the SKILL.md files", async () => {
    const { connectionId, userId, caller } = await workspace();
    const repo = await publicRepository();
    await repo.write({ "skills/notes/data.md": { symlink: "../../LICENSE" } });
    const before = github.apiRequests.length;
    const registered = await service.register(caller, { url: repo.url });
    expect(registered.outcome).toBe("registered");
    expect(registered.repository).toMatchObject({
      repository_id: repo.repositoryId,
      repository: `anthropics/${repo.name}`,
      source_name: repo.name,
      ref: "main",
      access: "public",
      connection_id: connectionId,
      installation_id: INSTALLATION,
      owner_id: 4242,
      license: "Apache-2.0",
      state: "active",
      last_commit: await repo.head(),
      last_sync: {
        trigger: { kind: "register", user_id: userId },
        result: "listed",
      },
      skill_count: 2,
      created_by: userId,
    });
    expect(
      registered.skills.map((skill) => [
        skill.path,
        skill.name,
        skill.status,
        skill.enabled,
        skill.has_scripts,
        skill.issues.map((issue) => `${issue.path} ${issue.code}`),
      ]),
    ).toEqual([
      [
        "skills/notes",
        "notes",
        "unavailable",
        false,
        false,
        ["data.md unsupported_entry_kind"],
      ],
      ["skills/pdf", "pdf", "off", false, true, []],
    ]);
    const asked = github.apiRequests.slice(before);
    // One query names the repository and the two SKILL.md blobs.
    expect(
      asked
        .filter((one) => one.path === "/graphql")
        .map((one) =>
          Object.keys((one.body as { variables: object }).variables),
        ),
    ).toEqual([["repository", "o0", "o1"]]);
    expect(
      asked.filter((one) => one.path.includes("/git/blobs/")),
    ).toHaveLength(0);
    expect(
      asked.filter((one) => one.path.includes("/git/trees/")),
    ).toHaveLength(1);
    expect(
      new Set(github.tokenRequests.map((one) => one.installationId)),
    ).toEqual(new Set([INSTALLATION]));

    const [receipt] = await db
      .select()
      .from(receipts)
      .where(eq(receipts.id, registered.receipt_id));
    expect(receipt).toMatchObject({
      operation: "register_skill_repository",
      status: "succeeded",
      result: {
        action: "register",
        skill_repository_id: registered.repository.id,
        url: repo.url,
        repository_id: repo.repositoryId,
        owner_id: 4242,
        ref: "main",
        commit: await repo.head(),
        license: "Apache-2.0",
        skills: 2,
      },
    });
    expect((await service.list(caller)).items).toHaveLength(1);
    expect(await service.get(caller, registered.repository.id)).toEqual({
      repository: registered.repository,
      skills: registered.skills,
    });
    expect((await service.list((await workspace()).caller)).items).toEqual([]);
  });

  test("a private repository the App is not installed on, and a ref that names nothing, are refused and write no row", async () => {
    const { workspaceId, caller } = await workspace();
    await github.createRepository(
      "anthropics",
      "closed",
      { "skills/pdf/SKILL.md": skillMd("pdf") },
      { private: true },
    );
    expect(
      await refusal(
        service.register(caller, {
          url: "https://github.com/anthropics/closed",
        }),
      ),
    ).toEqual(["BAD_REQUEST", "repository_not_reachable"]);
    // One that is not there reads the same.
    expect(
      await refusal(
        service.register(caller, {
          url: "https://github.com/anthropics/nowhere",
        }),
      ),
    ).toEqual(["BAD_REQUEST", "repository_not_reachable"]);
    const repo = await publicRepository();
    expect(
      await refusal(service.register(caller, { url: repo.url, ref: "gone" })),
    ).toEqual(["BAD_REQUEST", "ref_not_found"]);
    github.truncateTrees(true);
    try {
      expect(
        await refusal(service.register(caller, { url: repo.url })),
      ).toEqual(["BAD_REQUEST", "listing_refused"]);
    } finally {
      github.truncateTrees(false);
    }
    expect(
      await db
        .select()
        .from(skillRepositories)
        .where(eq(skillRepositories.workspaceId, workspaceId)),
    ).toEqual([]);
  });

  test("two registrations of one repository at once make one row", async () => {
    const { workspaceId, caller } = await workspace();
    const repo = await publicRepository();
    const outcomes = await Promise.all(
      [1, 2].map(() =>
        service
          .register(caller, { url: repo.url })
          .then((one) => one.outcome)
          .catch(
            (error: { details?: { reason_code?: string } }) =>
              error.details?.reason_code,
          ),
      ),
    );
    expect(outcomes.sort()).toEqual([
      "registered",
      "repository_already_registered",
    ]);
    expect(
      await db
        .select()
        .from(skillRepositories)
        .where(eq(skillRepositories.workspaceId, workspaceId)),
    ).toHaveLength(1);
  });

  test("지금 확인 lists the new commit; a repository turned private, or a tree cut short, leaves the listing", async () => {
    const { caller } = await workspace();
    const repo = await publicRepository();
    const { repository } = await service.register(caller, { url: repo.url });
    const next = await repo.write({
      "skills/docx/SKILL.md": skillMd("docx"),
      "skills/notes/SKILL.md": null,
    });
    const checked = await service.checkNow(caller, repository.id);
    expect(checked.outcome).toBe("checked");
    expect(checked.repository).toMatchObject({
      last_commit: next,
      skill_count: 2,
      last_sync: { trigger: { kind: "manual" }, result: "listed" },
    });
    expect(checked.skills.map((skill) => [skill.path, skill.present])).toEqual([
      ["skills/docx", true],
      ["skills/notes", false],
      ["skills/pdf", true],
    ]);

    await repo.write({ "skills/xlsx/SKILL.md": skillMd("xlsx") });
    github.truncateTrees(true);
    try {
      expect(
        (await service.checkNow(caller, repository.id)).repository,
      ).toMatchObject({
        last_commit: next,
        last_sync: {
          result: "rejected",
          issues: [{ code: "tree_truncated" }],
        },
      });
    } finally {
      github.truncateTrees(false);
    }
    github.setPrivate("anthropics", repo.name, true);
    const gone = await service.checkNow(caller, repository.id);
    expect(gone.repository).toMatchObject({
      last_commit: next,
      last_sync: { result: "source_missing" },
    });
    expect(gone.skills.map((skill) => skill.path)).toEqual([
      "skills/docx",
      "skills/notes",
      "skills/pdf",
    ]);
  });

  test("a public repository the App is then installed on is read no more through the public path: no ref or file is asked and no ref taken; read with the installation, what its check reads waits for a manager", async () => {
    const { workspaceId, caller, repo, id, onApproved, versions } =
      await following();
    const first = await onApproved();
    github.setInstallation({
      installedOn: ["acme/home", `anthropics/${repo.name}`],
    });
    try {
      await repo.write({ "skills/pdf/SKILL.md": skillMd("pdf", "Two.") });
      const before = github.apiRequests.length;
      const checked = await service.checkNow(caller, id);
      expect(checked.repository).toMatchObject({
        access: "public",
        last_sync: { result: "access_changed", commit: null },
      });
      expect(await refusal(service.setRef(caller, id, "v2"))).toEqual([
        "BAD_REQUEST",
        "access_changed",
      ]);
      // The installation could read them, past the public path.
      expect(
        github.apiRequests
          .slice(before)
          .filter((one) => /\/(git|commits)\/|^\/graphql$/.test(one.path)),
      ).toEqual([]);

      const read = await service.setAccess(caller, id);
      expect(read.check).toBe("checked");
      expect(read.repository).toMatchObject({
        access: "installation",
        installation_id: INSTALLATION,
        generation: checked.repository.generation + 1,
        last_sync: { result: "listed" },
      });
      // The fence holds through this call: the version in use stays, and the
      // content read with the installation waits for a manager.
      expect(read.skills[0]).toMatchObject({
        status: "on",
        current_version_id: first,
        pending_version: { version: 2 },
      });
      expect(
        (await versions()).map((one) => [one.version, one.review, one.current]),
      ).toEqual([
        [1, "approved", true],
        [2, "pending", false],
      ]);
      const [receipt] = await db
        .select()
        .from(receipts)
        .where(eq(receipts.id, read.receipt_id ?? ""));
      expect(receipt).toMatchObject({
        operation: "update_skill_repository_access",
        result: { from: "public", to: "installation" },
      });
      // The skill's source row is read the same way.
      expect(
        await db
          .select({
            access: skillGitSources.access,
            installationId: skillGitSources.installationId,
          })
          .from(skillGitSources)
          .where(eq(skillGitSources.workspaceId, workspaceId)),
      ).toEqual([{ access: "installation", installationId: INSTALLATION }]);
      const again = await service.setAccess(caller, id);
      expect([again.receipt_id, again.check]).toEqual([null, null]);
    } finally {
      github.setInstallation({ installedOn: ["acme/home"] });
    }
  });

  test("a private repository the App is installed on is read with that installation, and its first version waits for a manager", async () => {
    const ws = await workspace();
    seq += 1;
    const name = `private-${seq}`;
    await github.createRepository(
      "acme",
      name,
      { "skills/notes/SKILL.md": skillMd("notes") },
      { private: true, ownerId: 5151 },
    );
    github.setInstallation({ installedOn: ["acme/home", `acme/${name}`] });
    try {
      const registered = await service.register(ws.caller, {
        url: `https://github.com/acme/${name}`,
      });
      expect(registered.repository).toMatchObject({
        access: "installation",
        installation_id: INSTALLATION,
        owner_id: 5151,
        last_sync: { result: "listed" },
      });
      const id = registered.repository.id;
      const on = await service.setSwitch(
        ws.caller,
        id,
        registered.skills[0]?.id ?? "",
        true,
      );
      expect(on.skills[0]).toMatchObject({
        status: "awaiting_approval",
        current_version_id: null,
        pending_version: { version: 1 },
      });
      const first = on.skills[0]?.pending_version?.version_id ?? "";
      await skillService.review(ws.caller, first, { decision: "approved" });
      expect((await service.get(ws.caller, id)).skills[0]).toMatchObject({
        status: "on",
        current_version_id: first,
      });

      // Taken off the installation: nothing of it is read, the version in use
      // stays, and the version waiting cannot be approved.
      await github.writeFiles("acme", name, "main", {
        "skills/notes/SKILL.md": skillMd("notes", "Two."),
      });
      const updated = await service.checkNow(ws.caller, id);
      const second = updated.skills[0]?.pending_version?.version_id ?? "";
      expect(second).not.toBe("");
      github.setInstallation({ installedOn: ["acme/home"] });
      const before = github.apiRequests.length;
      const lost = await service.checkNow(ws.caller, id);
      expect(lost.repository.last_sync).toMatchObject({
        result: "access_lost",
        commit: null,
      });
      expect(lost.skills[0]).toMatchObject({
        current_version_id: first,
        pending_version: {
          version_id: second,
          refusal: "repository_unreadable",
        },
      });
      expect(
        (
          await refusal(
            skillService.review(ws.caller, second, { decision: "approved" }),
          )
        )[1],
      ).toBe("repository_unreadable");
      expect(
        github.apiRequests
          .slice(before)
          .filter((one) => /\/(git|commits)\/|^\/graphql$/.test(one.path)),
      ).toEqual([]);

      // The App installed again, under another installation: the check moves
      // the repository and its skill's source row to it, and the version
      // waiting may be approved once that check passed it again.
      github.setInstallation({
        id: INSTALLATION + 1,
        installedOn: ["acme/home", `acme/${name}`],
      });
      const back = await service.checkNow(ws.caller, id);
      expect(back.repository).toMatchObject({
        installation_id: INSTALLATION + 1,
        generation: lost.repository.generation + 1,
        last_sync: { result: "listed" },
      });
      expect(
        await db
          .select({ installationId: skillGitSources.installationId })
          .from(skillGitSources)
          .where(eq(skillGitSources.workspaceId, ws.workspaceId)),
      ).toEqual([{ installationId: INSTALLATION + 1 }]);
      expect(back.skills[0]?.pending_version).toMatchObject({
        version_id: second,
        refusal: null,
      });
      await skillService.review(ws.caller, second, { decision: "approved" });
      expect((await service.get(ws.caller, id)).skills[0]).toMatchObject({
        current_version_id: second,
      });

      // An installation that may not read contents, or one suspended, reads
      // nothing either.
      github.setPermissions({ metadata: "read" });
      expect(
        (await service.checkNow(ws.caller, id)).repository.last_sync,
      ).toMatchObject({ result: "access_lost" });
      github.setPermissions(undefined);
      github.suspendInstallations(true);
      expect(
        (await service.checkNow(ws.caller, id)).repository.last_sync,
      ).toMatchObject({ result: "access_lost" });
    } finally {
      github.setPermissions(undefined);
      github.suspendInstallations(false);
      github.setInstallation({ id: INSTALLATION, installedOn: ["acme/home"] });
    }
  });

  test("an installation that covers a repository but may not read it is not passed over for the public path", async () => {
    const { caller } = await workspace();
    const repo = await publicRepository();
    github.setInstallation({
      installedOn: ["acme/home", `anthropics/${repo.name}`],
    });
    github.suspendInstallations(true);
    try {
      expect(
        await refusal(service.register(caller, { url: repo.url })),
      ).toEqual(["BAD_REQUEST", "repository_not_reachable"]);
    } finally {
      github.suspendInstallations(false);
      github.setInstallation({ installedOn: ["acme/home"] });
    }
  });

  test("a check that arrives while one reads GitHub is queued, and the holder lists once more", async () => {
    const { caller } = await workspace();
    const repo = await publicRepository();
    const { repository } = await service.register(caller, { url: repo.url });
    const hold = github.holdRest(/\/git\/trees\//);
    let first: Promise<{ outcome: string }>;
    try {
      first = service.checkNow(caller, repository.id);
      await waitFor(hold);
      expect((await service.checkNow(caller, repository.id)).outcome).toBe(
        "queued",
      );
    } finally {
      hold.release();
    }
    const before = github.apiRequests.length;
    expect((await first).outcome).toBe("checked");
    // The kept trigger runs after the first answer, under the same hold.
    for (let tries = 0; tries < 250; tries += 1) {
      const [row] = await db
        .select({ token: skillRepositories.checkingToken })
        .from(skillRepositories)
        .where(eq(skillRepositories.id, repository.id));
      if (row?.token === null) break;
      await Bun.sleep(20);
    }
    // The kept trigger's run read the tree again after the first one ended.
    expect(
      github.apiRequests
        .slice(before)
        .filter((one) => one.path.includes("/git/trees/")).length,
    ).toBeGreaterThanOrEqual(1);
    expect((await service.checkNow(caller, repository.id)).outcome).toBe(
      "checked",
    );
  });

  test("a removal while a listing reads GitHub leaves nothing written; registering again restores the row", async () => {
    const { caller } = await workspace();
    const repo = await publicRepository();
    const { repository } = await service.register(caller, { url: repo.url });
    const first = repository.last_commit;
    await repo.write({ "skills/docx/SKILL.md": skillMd("docx") });
    const hold = github.holdRest(/\/git\/trees\//);
    let running: Promise<unknown>;
    try {
      running = service.check(caller.ownerId, repository.id, {
        kind: "manual",
        userId: null,
      });
      await waitFor(hold);
      const removed = await service.remove(caller, repository.id);
      expect(removed.repository.state).toBe("removed");
      expect(removed.receipt_id).not.toBeNull();
    } finally {
      hold.release();
    }
    await running;
    const after = await service.get(caller, repository.id);
    expect(after.repository).toMatchObject({
      state: "removed",
      last_commit: first,
      last_sync: { trigger: { kind: "register" } },
    });
    expect(after.skills.map((skill) => skill.path)).toEqual([
      "skills/notes",
      "skills/pdf",
    ]);
    expect(await refusal(service.checkNow(caller, repository.id))).toEqual([
      "BAD_REQUEST",
      "repository_removed",
    ]);

    const restored = await service.register(caller, { url: repo.url });
    expect(restored.outcome).toBe("restored");
    expect(restored.repository).toMatchObject({
      id: repository.id,
      state: "active",
      last_commit: await repo.head(),
      skill_count: 3,
    });
    const [row] = await db
      .select()
      .from(skillRepositories)
      .where(eq(skillRepositories.id, repository.id));
    expect(row?.generation).toBe(3);
    expect(
      (
        await db
          .select({ operation: receipts.operation, result: receipts.result })
          .from(receipts)
          .where(eq(receipts.ownerId, caller.ownerId))
          .orderBy(asc(receipts.createdAt))
      ).map((one) => [
        one.operation,
        (one.result as { action?: string }).action ?? null,
      ]),
    ).toEqual([
      ["register_skill_repository", "register"],
      ["remove_skill_repository", null],
      ["register_skill_repository", "restore"],
    ]);
  });

  /** A refusal's code and details; nulls for a call that went through. */
  const told = async (run: Promise<unknown>) => {
    const error = (await run.then(
      () => null,
      (caught: unknown) => caught,
    )) as { code?: string; details?: unknown } | null;
    return [error?.code ?? null, error?.details ?? null];
  };
  const changedTo = (generation: number) => [
    "VERSION_MISMATCH",
    { reason_code: "repository_changed", current_generation: generation },
  ];

  test("every write read before a removal and a restore is refused at the generation now and changes nothing; read again, it goes through", async () => {
    const { caller } = await workspace();
    const repo = await publicRepository();
    const { repository, skills } = await service.register(caller, {
      url: repo.url,
    });
    const pdf = skills.find((skill) => skill.path === "skills/pdf");
    if (!pdf) throw new Error("no skill listed");
    const read = String(repository.generation);
    await github.setRef(
      "anthropics",
      repo.name,
      "refs/tags/v1",
      await repo.head(),
    );
    await service.remove(caller, repository.id);
    await service.register(caller, { url: repo.url });
    const before = await db
      .select({ id: receipts.id })
      .from(receipts)
      .where(eq(receipts.ownerId, caller.ownerId));

    for (const write of [
      () => service.setSwitch(caller, repository.id, pdf.id, true, read),
      () => service.setRef(caller, repository.id, "v1", read),
      () => service.checkNow(caller, repository.id, read),
    ]) {
      expect(await told(write())).toEqual(changedTo(3));
    }
    const [row] = await db
      .select()
      .from(skillRepositories)
      .where(eq(skillRepositories.id, repository.id));
    expect(row).toMatchObject({
      generation: 3,
      ref: "main",
      checkingToken: null,
    });
    const now = await service.get(caller, repository.id);
    expect(now.skills.map((skill) => skill.enabled)).toEqual([false, false]);
    expect(
      await db
        .select({ id: receipts.id })
        .from(receipts)
        .where(eq(receipts.ownerId, caller.ownerId)),
    ).toEqual(before);

    const on = await service.setSwitch(
      caller,
      repository.id,
      pdf.id,
      true,
      String(now.repository.generation),
    );
    expect(on.receipt_id).not.toBeNull();
  });

  test("a ref change that waits on GitHub while the repository is removed and restored writes nothing", async () => {
    const { caller } = await workspace();
    const repo = await publicRepository();
    const { repository } = await service.register(caller, { url: repo.url });
    await github.setRef(
      "anthropics",
      repo.name,
      "refs/tags/v9",
      await repo.head(),
    );
    const hold = github.holdRest(/\/commits\/v9/);
    let changing: Promise<unknown[]> | undefined;
    try {
      changing = told(
        service.setRef(
          caller,
          repository.id,
          "v9",
          String(repository.generation),
        ),
      );
      await waitFor(hold);
      await service.remove(caller, repository.id);
      await service.register(caller, { url: repo.url });
    } finally {
      hold.release();
    }
    expect(await changing).toEqual(changedTo(3));
    const [row] = await db
      .select()
      .from(skillRepositories)
      .where(eq(skillRepositories.id, repository.id));
    expect(row).toMatchObject({ generation: 3, ref: "main" });
  });

  test("a ref change follows a tag once GitHub resolves it; one that names nothing changes nothing", async () => {
    const { caller } = await workspace();
    const repo = await publicRepository();
    const { repository } = await service.register(caller, { url: repo.url });
    const tagged = await repo.head();
    await github.setRef("anthropics", repo.name, "refs/tags/v1", tagged);
    const moved = await repo.write({ "skills/docx/SKILL.md": skillMd("docx") });
    expect(
      (await service.checkNow(caller, repository.id)).repository.last_commit,
    ).toBe(moved);

    expect(
      await refusal(service.setRef(caller, repository.id, "nope")),
    ).toEqual(["BAD_REQUEST", "ref_not_found"]);
    const changed = await service.setRef(caller, repository.id, "v1");
    expect(changed.check).toBe("checked");
    expect(changed.repository).toMatchObject({
      ref: "v1",
      last_commit: tagged,
      skill_count: 2,
      last_sync: { trigger: { kind: "ref" }, result: "listed" },
    });
    expect(changed.skills.map((skill) => [skill.path, skill.present])).toEqual([
      ["skills/docx", false],
      ["skills/notes", true],
      ["skills/pdf", true],
    ]);
    const [receipt] = await db
      .select()
      .from(receipts)
      .where(eq(receipts.id, changed.receipt_id ?? ""));
    expect(receipt).toMatchObject({
      operation: "update_skill_repository_ref",
      result: { from: "main", to: "v1", generation: 2 },
    });
    const same = await service.setRef(caller, repository.id, "v1");
    expect([same.receipt_id, same.check]).toEqual([null, null]);
  });

  /** A workspace that registered a repository of one skill, skills/pdf. */
  async function following() {
    const ws = await workspace();
    const repo = await publicRepository({
      LICENSE: "Apache\n",
      "skills/pdf/SKILL.md": skillMd("pdf"),
    });
    const { repository, skills } = await service.register(ws.caller, {
      url: repo.url,
    });
    const [pdf] = skills;
    if (!pdf) throw new Error("no skill listed");
    const turn = (enabled: boolean) =>
      service.setSwitch(ws.caller, repository.id, pdf.id, enabled);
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
    const approve = (versionId: string) =>
      skillService.review(ws.caller, versionId, { decision: "approved" });
    /** Switched on and its first version approved: the current version. */
    const onApproved = async () => {
      const waiting = (await turn(true)).skills[0]?.pending_version?.version_id;
      if (waiting === undefined) throw new Error("no version waiting");
      await approve(waiting);
      return waiting;
    };
    return {
      ...ws,
      repo,
      id: repository.id,
      pdf,
      turn,
      versions,
      approve,
      onApproved,
    };
  }

  test("a skill switched on is judged in the gate's own process and waits for a manager; approved, it becomes its current version and is offered to a new session; off, it is hidden", async () => {
    const { workspaceId, userId, caller, repo, id, turn, versions, approve } =
      await following();
    const on = await turn(true);
    expect(on.check).toBe("checked");
    expect(on.receipt_id).not.toBeNull();
    const [shown] = on.skills;
    const versionId = shown?.pending_version?.version_id ?? "";
    expect(shown).toMatchObject({
      enabled: true,
      status: "awaiting_approval",
      name_owner: "github",
      current_version_id: null,
      pending_version: { version_id: versionId, version: 1, baseline: null },
      last_check: {
        trigger: { kind: "enable", user_id: userId },
        commit: await repo.head(),
        result: "passed",
        blocks: [],
      },
    });
    expect(await versions()).toEqual([
      {
        id: versionId,
        version: 1,
        review: "pending",
        current: false,
        registeredBy: userId,
        reviewedBy: null,
      },
    ]);

    // The one who switched it on may approve it too.
    expect(await approve(versionId)).toMatchObject({
      version: { id: versionId, review: "approved", current: true },
    });
    expect((await service.get(caller, id)).skills[0]).toMatchObject({
      status: "on",
      current_version_id: versionId,
      pending_version: null,
    });
    expect(await versions()).toEqual([
      {
        id: versionId,
        version: 1,
        review: "approved",
        current: true,
        registeredBy: userId,
        reviewedBy: userId,
      },
    ]);

    // What a new session of an agent that was given the skill reads.
    await fixtureRelease(db, workspaceId);
    const [agent] = await db
      .select({ id: agents.id })
      .from(agents)
      .where(eq(agents.workspaceId, workspaceId));
    if (!agent) throw new Error("no fixture agent");
    const attached = await bundleStore.recordAttachment({
      receiptId: randomUUID(),
      workspaceId,
      bundleId: versionId,
      scope: "agent",
      agentId: agent.id,
      mode: "required",
      kind: "attach",
      principal: caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    expect(attached.outcome).toBe("recorded");
    const offered = async () =>
      (
        await bundleStore.listAttachments({ workspaceId, agentId: agent.id })
      ).map((row) => [row.name, row.availability]);
    expect(await offered()).toEqual([[`${repo.name}:pdf`, "ok"]]);

    const off = await turn(false);
    expect(off.check).toBeNull();
    expect(off.skills[0]).toMatchObject({
      enabled: false,
      status: "off",
      current_version_id: versionId,
    });
    expect(await offered()).toEqual([[`${repo.name}:pdf`, "hidden"]]);
    expect((await turn(true)).skills[0]).toMatchObject({ status: "on" });
    expect(await offered()).toEqual([[`${repo.name}:pdf`, "ok"]]);
    // On again checked the same content: no second version.
    expect(await versions()).toHaveLength(1);
  });

  test("a skill switched on and required by an agent is in a new session; switched off, a new session starts without it, and the version a session pinned is still there to serve", async () => {
    const { workspaceId, caller, repo, turn, onApproved } = await following();
    const versionId = await onApproved();
    await fixtureRelease(db, workspaceId);
    const [agent] = await db
      .select({ id: agents.id })
      .from(agents)
      .where(eq(agents.workspaceId, workspaceId));
    if (!agent) throw new Error("no fixture agent");
    const attached = await bundleStore.recordAttachment({
      receiptId: randomUUID(),
      workspaceId,
      bundleId: versionId,
      scope: "agent",
      agentId: agent.id,
      mode: "required",
      kind: "attach",
      principal: caller,
      managerRoles: EXTENSION_MANAGER_ROLES,
    });
    expect(attached.outcome).toBe("recorded");
    const newSession = () =>
      resolveSessionExtensions(
        {
          store: bundleStore,
          skillCalling: () => ({
            tool: "Skill",
            names: "bundle_qualified" as const,
          }),
        },
        {
          workspaceId,
          agentId: agent.id,
          runtimeKind: "claude_agent_sdk",
          tools: ["Read", "Skill"],
        },
      );
    const started = await newSession();
    expect(started).toMatchObject({
      ok: true,
      extensions: [
        { bundleId: versionId, name: `${repo.name}:pdf`, scope: "agent" },
      ],
    });
    const pinned = started.ok ? started.extensions[0]?.digest : undefined;
    if (pinned === undefined) throw new Error("no pinned digest");

    await turn(false);
    // Required, yet switched off: skipped, not refused.
    expect(await newSession()).toEqual({ ok: true, extensions: [] });
    // A running or resumed session asks for the digest it pinned.
    expect(await bundleStore.findByDigest(workspaceId, pinned)).toMatchObject({
      id: versionId,
      review: "approved",
    });
  });

  test("an update the gate or the scanner refuses leaves the version before it current; the next clean commit waits for a manager, then becomes current", async () => {
    const { userId, caller, repo, id, versions, approve, onApproved } =
      await following();
    const first = await onApproved();

    // A bidi override, which the rules block.
    await repo.write({
      "skills/pdf/SKILL.md": skillMd(
        "pdf",
        `Read ${String.fromCodePoint(0x202e)}it.`,
      ),
    });
    const hidden = await service.checkNow(caller, id);
    expect(hidden.outcome).toBe("checked");
    expect(hidden.skills[0]).toMatchObject({
      status: "on",
      current_version_id: first,
      last_check: {
        trigger: { kind: "manual" },
        result: "blocked",
        version_id: null,
        blocks: [{ rule: "hidden_override", paths: ["skills/pdf/SKILL.md"] }],
      },
    });

    gate.findings = [
      { rule: "github-pat", path: "skills/pdf/SKILL.md", line: 5 },
    ];
    try {
      await repo.write({ "skills/pdf/SKILL.md": skillMd("pdf", "Changed.") });
      expect(
        (await service.checkNow(caller, id)).skills[0]?.last_check,
      ).toMatchObject({
        result: "blocked",
        blocks: [{ rule: "secret", samples: ["github-pat"] }],
      });
      expect(await versions()).toHaveLength(1);
    } finally {
      gate.findings = [];
    }

    const passed = await service.checkNow(caller, id);
    // The version before it serves while the new one waits.
    expect(passed.skills[0]).toMatchObject({
      status: "on",
      current_version_id: first,
      last_check: { result: "passed" },
      pending_version: {
        version: 2,
        baseline: { version_id: first, version: 1 },
      },
    });
    expect(await versions()).toMatchObject([
      { id: first, version: 1, review: "approved", current: true },
      { version: 2, review: "pending", current: false, registeredBy: null },
    ]);
    const second = passed.skills[0]?.pending_version?.version_id ?? "";
    await approve(second);
    expect(await versions()).toMatchObject([
      { id: first, version: 1, review: "approved", current: false },
      {
        id: second,
        version: 2,
        review: "approved",
        current: true,
        registeredBy: null,
        reviewedBy: userId,
      },
    ]);
  });

  test("a version that changes only a skill's license waits with license_changed; rejecting the version that brought it leaves the next one measured from the approved version, still noticing it", async () => {
    const { caller, repo, id, versions, approve, onApproved } =
      await following();
    const first = await onApproved();
    const rules = (
      view: Pick<Awaited<ReturnType<typeof service.get>>, "skills">,
    ) =>
      (view.skills[0]?.pending_version?.notices ?? []).map((one) => one.rule);

    await repo.write({ "skills/pdf/LICENSE": "MIT\n" });
    const licensed = await service.checkNow(caller, id);
    expect(licensed.skills[0]).toMatchObject({
      status: "on",
      current_version_id: first,
      pending_version: { version: 2, baseline: { version_id: first } },
    });
    expect(rules(licensed)).toContain("license_changed");
    const second = licensed.skills[0]?.pending_version?.version_id ?? "";

    // A file more on top: its license still differs from the approved one.
    await repo.write({ "skills/pdf/notes.md": "g\n" });
    const next = await service.checkNow(caller, id);
    expect(next.skills[0]?.pending_version).toMatchObject({
      version: 3,
      baseline: { version_id: first },
    });
    expect(rules(next)).toContain("license_changed");

    await skillService.review(caller, second, { decision: "rejected" });
    // Read before any check: a check would judge the waiting version again.
    const rejected = await service.get(caller, id);
    expect(rejected.skills[0]?.pending_version).toMatchObject({
      version: 3,
      baseline: { version_id: first },
    });
    expect(rules(rejected)).toContain("license_changed");
    const again = await service.checkNow(caller, id);
    expect(again.skills[0]?.pending_version).toMatchObject({
      version: 3,
      baseline: { version_id: first },
    });
    expect(rules(again)).toContain("license_changed");
    const third = again.skills[0]?.pending_version?.version_id ?? "";
    expect(await versions()).toMatchObject([
      { id: first, review: "approved", current: true },
      { id: second, review: "rejected", current: false },
      { id: third, review: "pending", current: false },
    ]);

    // Two in a row that change only the license, the first rejected.
    await approve(third);
    await repo.write({ "skills/pdf/LICENSE": "BSD\n" });
    const fourth =
      (await service.checkNow(caller, id)).skills[0]?.pending_version
        ?.version_id ?? "";
    await repo.write({ "skills/pdf/LICENSE": "ISC\n" });
    const fifth = await service.checkNow(caller, id);
    expect(fifth.skills[0]?.pending_version).toMatchObject({
      version: 5,
      baseline: { version_id: third },
    });
    expect(rules(fifth)).toContain("license_changed");
    await skillService.review(caller, fourth, { decision: "rejected" });
    expect(rules(await service.get(caller, id))).toContain("license_changed");
    const last = await service.checkNow(caller, id);
    expect(last.skills[0]).toMatchObject({
      status: "on",
      current_version_id: third,
      pending_version: { version: 5, baseline: { version_id: third } },
    });
    expect(rules(last)).toContain("license_changed");
  });

  test("the switch turned off, or the repository removed, while the gate judges: no version is written", async () => {
    for (const change of ["off", "remove"] as const) {
      const { caller, id, turn, versions } = await following();
      let reached = false;
      gate.during = async () => {
        gate.during = null;
        reached = true;
        if (change === "off") await turn(false);
        else await service.remove(caller, id);
      };
      const on = await turn(true);
      expect(reached).toBe(true);
      expect(on.check).toBe("checked");
      expect(await versions()).toEqual([]);
      // A removal leaves the switch as it was; a restore turns it off.
      expect(on.skills[0]).toMatchObject({
        enabled: change === "remove",
        current_version_id: null,
        last_check: null,
      });
    }
  });

  test("two managers switching the same skill on at once make one version", async () => {
    const { turn, versions } = await following();
    const answers = await Promise.all([turn(true), turn(true)]);
    expect(answers.map((one) => one.receipt_id !== null).sort()).toEqual([
      false,
      true,
    ]);
    // The second saw the switch on; its answer may precede the first's check.
    const settled = await turn(true);
    expect(settled.receipt_id).toBeNull();
    for (let tries = 0; tries < 250; tries += 1) {
      if ((await versions()).length > 0) break;
      await Bun.sleep(20);
    }
    expect(await versions()).toMatchObject([
      { version: 1, review: "pending", current: false },
    ]);
  });

  const MARKETPLACE = ".claude-plugin/marketplace.json";

  test("a marketplace file lists only what it names: one that appears or goes keeps each row by its path, and a skill it leaves out keeps its version", async () => {
    const { caller } = await workspace();
    const repo = await publicRepository(anthropicSkillsFolders());
    const registered = await service.register(caller, { url: repo.url });
    const id = registered.repository.id;
    expect(registered.repository).toMatchObject({
      discovery: "folders",
      plugins: [],
    });
    const all = [
      ...ANTHROPIC_SKILLS_LISTED,
      ...ANTHROPIC_SKILLS_UNLISTED,
    ].sort();
    // The database orders paths by its collation; compare in one order.
    expect(registered.skills.map((skill) => skill.path).sort()).toEqual(all);
    const ids = new Map(
      registered.skills.map((skill) => [skill.path, skill.id]),
    );
    const left = registered.skills.find(
      (skill) => skill.path === ANTHROPIC_SKILLS_UNLISTED[0],
    );
    if (!left) throw new Error("no unlisted directory");
    const on = await service.setSwitch(caller, id, left.id, true);
    const versionId = on.skills.find((skill) => skill.id === left.id)
      ?.pending_version?.version_id;
    if (versionId === undefined) throw new Error("no version waiting");
    await skillService.review(caller, versionId, { decision: "approved" });
    const rows = (detail: { skills: typeof registered.skills }) =>
      detail.skills
        .map((skill) => [skill.path, skill.id, skill.present] as const)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

    await repo.write({
      [MARKETPLACE]: anthropicSkillsMarketplace()[MARKETPLACE] ?? "",
    });
    const named = await service.checkNow(caller, id);
    expect(named.repository).toMatchObject({
      discovery: "marketplace",
      last_sync: { result: "listed" },
      skill_count: ANTHROPIC_SKILLS_LISTED.length,
    });
    expect(named.repository.plugins).toEqual(
      ANTHROPIC_SKILLS_PLUGINS.map((plugin) => ({
        name: plugin.name,
        external: false,
        paths: plugin.skills.map((skill) => `skills/${skill}`),
      })),
    );
    expect(rows(named)).toEqual(
      all.map((path) => [
        path,
        ids.get(path) ?? "",
        !ANTHROPIC_SKILLS_UNLISTED.includes(path),
      ]),
    );
    expect(named.skills.find((skill) => skill.id === left.id)).toMatchObject({
      enabled: true,
      present: false,
      current_version_id: versionId,
    });

    // One that cannot be followed refuses the check: the rows, and how they
    // were found, stay as the last listing left them.
    await repo.write({ [MARKETPLACE]: "{" });
    const refused = await service.checkNow(caller, id);
    expect(refused.repository).toMatchObject({
      discovery: "marketplace",
      last_sync: {
        result: "rejected",
        issues: [{ code: "marketplace_invalid" }],
      },
    });
    expect(refused.repository.plugins).toEqual(named.repository.plugins);
    expect(rows(refused)).toEqual(rows(named));
    expect(refused.skills.find((skill) => skill.id === left.id)).toMatchObject({
      enabled: true,
      present: false,
      current_version_id: versionId,
    });

    // Gone again: every folder, on the same rows, the one left out back.
    await repo.write({ [MARKETPLACE]: null });
    const folders = await service.checkNow(caller, id);
    expect(folders.repository).toMatchObject({
      discovery: "folders",
      plugins: [],
    });
    expect(rows(folders)).toEqual(
      all.map((path) => [path, ids.get(path) ?? "", true]),
    );
    expect(folders.skills.find((skill) => skill.id === left.id)).toMatchObject({
      enabled: true,
      present: true,
      current_version_id: versionId,
    });

    // A host from before the listing key writes the sync without it: how the
    // rows were found reads as unknown, and nothing else changes.
    await db
      .update(schema.skillRepositories)
      .set({ lastSync: sql`${schema.skillRepositories.lastSync} - 'listing'` })
      .where(eq(schema.skillRepositories.id, id));
    const old = await service.get(caller, id);
    expect(old.repository).toMatchObject({
      discovery: null,
      plugins: [],
      last_sync: { result: "listed" },
    });
    expect(rows(old)).toEqual(rows(folders));
  });

  test("a directory an earlier host lists again while the marketplace file leaves it out: switched on here, the check reads the file again, and no version is written or waits", async () => {
    const { workspaceId, caller } = await workspace();
    const repo = await publicRepository(anthropicSkillsFolders());
    const id = (await service.register(caller, { url: repo.url })).repository
      .id;
    await repo.write({
      [MARKETPLACE]: anthropicSkillsMarketplace()[MARKETPLACE] ?? "",
    });
    const named = await service.checkNow(caller, id);
    const left = named.skills.find(
      (skill) => skill.path === ANTHROPIC_SKILLS_UNLISTED[0],
    );
    if (!left) throw new Error("no unlisted directory");
    expect(left).toMatchObject({ present: false, enabled: false });

    // A host from before the marketplace file lists every folder again.
    await db
      .update(schema.skillRepositorySkills)
      .set({ present: true })
      .where(eq(schema.skillRepositorySkills.id, left.id));
    const on = await service.setSwitch(caller, id, left.id, true);
    expect(on.check).toBe("checked");
    expect(on.repository).toMatchObject({ discovery: "marketplace" });
    expect(on.skills.find((skill) => skill.id === left.id)).toMatchObject({
      enabled: true,
      present: false,
      current_version_id: null,
      pending_version: null,
      last_check: { result: "source_missing", version_id: null },
    });
    expect(
      await db
        .select({ id: extensionBundles.id })
        .from(extensionBundles)
        .where(eq(extensionBundles.workspaceId, workspaceId)),
    ).toEqual([]);
  });

  test("a marketplace file that refuses the listing refuses the registration, whatever folders the repository holds", async () => {
    const { workspaceId, caller } = await workspace();
    for (const code of [
      "marketplace_too_large",
      "marketplace_invalid",
      "path_outside_repository",
      "listing_too_large",
    ] as const) {
      const repo = await publicRepository(MARKETPLACE_REFUSALS[code]());
      const error = (await service
        .register(caller, { url: repo.url })
        .catch((caught: unknown) => caught)) as {
        code?: string;
        details?: { reason_code?: string; issues?: Array<{ code: string }> };
      };
      expect([
        code,
        error.code,
        error.details?.reason_code,
        error.details?.issues?.map((issue) => issue.code),
      ]).toEqual([code, "BAD_REQUEST", "listing_refused", [code]]);
    }
    expect(
      await db
        .select({ id: skillRepositories.id })
        .from(skillRepositories)
        .where(eq(skillRepositories.workspaceId, workspaceId)),
    ).toEqual([]);
  });

  test("a plugin from outside the repository is kept by name, and a named path with no SKILL.md is listed and cannot be switched on", async () => {
    const { caller } = await workspace();
    const external = await service.register(caller, {
      url: (await publicRepository(MARKETPLACE_REFUSALS.external_source())).url,
    });
    expect(external.repository.plugins).toEqual([
      { name: "local", external: false, paths: ["skills/pdf"] },
      { name: "elsewhere", external: true, paths: [] },
    ]);
    expect(external.skills.map((skill) => skill.path)).toEqual(["skills/pdf"]);

    const missing = await service.register(caller, {
      url: (await publicRepository(MARKETPLACE_REFUSALS.missing_skill_file()))
        .url,
    });
    expect(
      missing.skills.map((skill) => [
        skill.path,
        skill.status,
        skill.issues.map((issue) => issue.code),
      ]),
    ).toEqual([
      ["skills/empty", "unavailable", ["missing_skill_file"]],
      ["skills/gone", "unavailable", ["missing_skill_file"]],
      ["skills/pdf", "off", []],
    ]);
    const gone = missing.skills.find((skill) => skill.path === "skills/gone");
    expect(
      await refusal(
        service.setSwitch(caller, missing.repository.id, gone?.id ?? "", true),
      ),
    ).toEqual(["BAD_REQUEST", "skill_listing_refused"]);
  });
});
