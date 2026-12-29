import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole, type WorkspaceRole } from "@werft-ai/contracts";
import {
  type BundleInputFile,
  callerFor,
  createExtensionBundleService,
  type ExtensionBundle,
  plainTextHostExtractor,
  pluginSlugOf,
  resolveSessionExtensions,
  sessionExtensionsOf,
  skillDirectoryOf,
} from "@werft-ai/platform";
import { inProcessSkillGate } from "@werft-ai/platform/testing/skill-gate";
import { createMemoryCheckpointObjectStore } from "@werft-ai/testkit/checkpoint-objects";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork } from "../../index.ts";
import * as schema from "../../schema.ts";
import {
  agents,
  extensionAttachments,
  extensionBundles,
  memberships,
  skillGitSources,
  skillRepositories,
  skillRepositorySkills,
  users,
  workspaces,
} from "../../schema.ts";
import { testWorkerGateway, workerOf } from "../../testing/gateway.ts";
import { launchSession } from "../../testing/launches.ts";
import {
  fixtureRelease,
  TEST_MODEL,
  testSessionCatalog,
} from "../../testing/spec-pins.ts";
import { createPostgresExtensionBundleStore } from "../bundles/extension-bundles.ts";

// What a skill of a registered repository is to a new session: its switch
// and its repository, read where attachments are read. Nothing switches one
// on yet, so the rows are written here the way switching on writes them: a
// source row naming the repository and the directory, sync off.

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
const files = (name: string): BundleInputFile[] => [
  {
    path: `skills/${name}/SKILL.md`,
    kind: "file",
    mode: 0o644,
    bytes: text(
      `---\nname: ${name}\ndescription: Use for ${name}\n---\nDo it.\n`,
    ),
  },
];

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
  const userId = randomUUID();
  const role: WorkspaceRole = "owner";
  await db.insert(users).values({
    id: userId,
    email: `owner-${userId}@example.invalid`,
    displayName: role,
  });
  await db.insert(memberships).values({ workspaceId, userId, role });
  const owner = callerFor(
    {
      kind: "user",
      id: userId,
      workspace_id: workspaceId,
      role,
      scopes: [...scopesForRole(role)],
    },
    { kind: "web" },
    randomUUID(),
  );
  const store = createPostgresExtensionBundleStore(db);
  const objects = createMemoryCheckpointObjectStore();
  const service = createExtensionBundleService({
    store,
    objects,
    hosts: plainTextHostExtractor,
    gate: inProcessSkillGate(),
  });
  const repositoryId = randomUUID();
  await db.insert(skillRepositories).values({
    id: repositoryId,
    workspaceId,
    repositoryId: 7,
    repository: "anthropics/skills",
    sourceName: "skills",
    ref: "main",
    connectionId,
    installationId: 40,
    ownerId: 70,
    createdBy: userId,
  });

  /** An approved, current version of `name`. */
  async function version(name: string): Promise<ExtensionBundle> {
    const result = await service.register({
      principal: owner,
      name,
      slug: pluginSlugOf(name),
      files: files(skillDirectoryOf(name)),
      label: name,
      source: "upload",
      skill: true,
    });
    if (result.outcome !== "registered") throw new Error(result.outcome);
    const [row] = await db
      .update(extensionBundles)
      .set({
        review: "approved",
        reviewedBy: result.bundle.registeredBy,
        reviewedAt: new Date(),
        current: true,
      })
      .where(eq(extensionBundles.id, result.bundle.id))
      .returning();
    if (!row) throw new Error("no bundle row");
    return { ...result.bundle, review: "approved", current: true };
  }

  /** `name`, `skills:<dir>`, as a skill of the repository under `skills/<dir>`. */
  async function fromRepository(
    name: string,
    enabled: boolean,
    path = `skills/${skillDirectoryOf(name)}`,
  ) {
    await db.insert(skillRepositorySkills).values({
      id: randomUUID(),
      skillRepositoryId: repositoryId,
      path: `skills/${skillDirectoryOf(name)}`,
      name: skillDirectoryOf(name),
      treeSha: "c".repeat(40),
      fileCount: 1,
      totalBytes: 10,
      hasScripts: false,
      enabled,
      ...(enabled
        ? {
            enabledBy: userId,
            enabledAt: new Date(),
            enableGrantId: randomUUID(),
          }
        : {}),
    });
    await db.insert(skillGitSources).values({
      workspaceId,
      name,
      connectionId,
      installationId: 40,
      access: "public",
      repositoryId: 7,
      repository: "anthropics/skills",
      path,
      ref: "main",
      syncEnabled: false,
      repositorySourceId: repositoryId,
      createdBy: userId,
    });
    // Its version as a repository's gate approves it: no person needed, so
    // it is in use only while it is the current one.
    await db
      .update(extensionBundles)
      .set({ current: true, gateAutoApproved: true })
      .where(
        and(
          eq(extensionBundles.workspaceId, workspaceId),
          eq(extensionBundles.name, name),
          eq(extensionBundles.review, "approved"),
        ),
      );
  }

  const setEnabled = (name: string, enabled: boolean) =>
    db
      .update(skillRepositorySkills)
      .set(
        enabled
          ? { enabled, enableGrantId: randomUUID() }
          : { enabled, enableGrantId: null },
      )
      .where(
        and(
          eq(skillRepositorySkills.skillRepositoryId, repositoryId),
          eq(skillRepositorySkills.name, skillDirectoryOf(name)),
        ),
      );
  const removeRepository = () =>
    db
      .update(skillRepositories)
      .set({ removedAt: new Date(), removedBy: userId })
      .where(eq(skillRepositories.id, repositoryId));

  const agentReleaseId = await fixtureRelease(db, workspaceId);
  const [agent] = await db
    .select({ id: agents.id })
    .from(agents)
    .where(eq(agents.workspaceId, workspaceId));
  if (!agent) throw new Error("no fixture agent");

  const attach = (
    bundle: ExtensionBundle,
    over: {
      scope?: "agent" | "workspace";
      mode?: "required" | "forbidden";
      kind?: "attach" | "detach";
      follow?: boolean;
    } = {},
  ) =>
    store.recordAttachment({
      receiptId: randomUUID(),
      workspaceId,
      bundleId: bundle.id,
      scope: over.scope ?? "agent",
      ...(over.scope === "workspace" ? {} : { agentId: agent.id }),
      mode: over.mode ?? "required",
      kind: over.kind ?? "attach",
      ...(over.follow ? { follow: true } : {}),
      principal: owner,
    });

  return {
    workspaceId,
    agentId: agent.id,
    agentReleaseId,
    owner,
    store,
    service,
    version,
    fromRepository,
    setEnabled,
    removeRepository,
    attach,
  };
}

describe("what an attachment of a repository skill offers a new session", () => {
  test("ok while switched on, hidden while off, withdrawn once the repository is removed; an upload is ok", async () => {
    const ws = await workspace();
    const pdf = await ws.version("skills:pdf");
    const notes = await ws.version("notes");
    await ws.fromRepository("skills:pdf", true);
    expect((await ws.attach(pdf)).outcome).toBe("recorded");
    expect((await ws.attach(notes, { mode: "required" })).outcome).toBe(
      "recorded",
    );
    const availability = async () =>
      Object.fromEntries(
        (
          await ws.store.listAttachments({
            workspaceId: ws.workspaceId,
            agentId: ws.agentId,
          })
        ).map((row) => [row.name, row.availability]),
      );
    expect(await availability()).toEqual({ notes: "ok", "skills:pdf": "ok" });
    // An upload is no repository's skill.
    expect(await ws.store.repositorySkills(ws.workspaceId)).toEqual(
      new Map([["skills:pdf", "ok"]]),
    );

    await ws.setEnabled("skills:pdf", false);
    expect(await availability()).toEqual({
      notes: "ok",
      "skills:pdf": "hidden",
    });
    expect(await ws.store.repositorySkills(ws.workspaceId)).toEqual(
      new Map([["skills:pdf", "hidden"]]),
    );

    // Removal withdraws whatever the switch says.
    await ws.setEnabled("skills:pdf", true);
    await ws.removeRepository();
    expect(await availability()).toEqual({
      notes: "ok",
      "skills:pdf": "withdrawn",
    });
    expect(await ws.store.repositorySkills(ws.workspaceId)).toEqual(
      new Map([["skills:pdf", "withdrawn"]]),
    );
  });

  test("a source whose directory the listing does not hold is hidden", async () => {
    const ws = await workspace();
    await ws.version("skills:pdf");
    await ws.fromRepository("skills:pdf", true, "skills/elsewhere");
    expect(await ws.store.repositorySkills(ws.workspaceId)).toEqual(
      new Map([["skills:pdf", "hidden"]]),
    );
  });
});

describe("attaching a repository skill", () => {
  test("off or withdrawn, a new attachment is refused; forbidding it and taking one back are not", async () => {
    const ws = await workspace();
    const pdf = await ws.version("skills:pdf");
    await ws.fromRepository("skills:pdf", true);
    expect((await ws.attach(pdf)).outcome).toBe("recorded");

    await ws.setEnabled("skills:pdf", false);
    for (const over of [
      { mode: "required" as const },
      { mode: "required" as const, follow: true },
    ]) {
      expect(await ws.attach(pdf, over)).toEqual({
        outcome: "unavailable",
        availability: "hidden",
      });
    }
    const modes = () =>
      db
        .select({ mode: extensionAttachments.mode })
        .from(extensionAttachments)
        .where(eq(extensionAttachments.workspaceId, ws.workspaceId));
    expect(await modes()).toEqual([{ mode: "required" }]);
    expect((await ws.attach(pdf, { mode: "forbidden" })).outcome).toBe(
      "recorded",
    );
    expect(
      (await ws.attach(pdf, { mode: "forbidden", kind: "detach" })).outcome,
    ).toBe("recorded");

    await ws.removeRepository();
    expect(await ws.attach(pdf)).toEqual({
      outcome: "unavailable",
      availability: "withdrawn",
    });
    expect(await modes()).toEqual([]);
    expect((await ws.attach(pdf, { mode: "forbidden" })).outcome).toBe(
      "recorded",
    );
    expect(await modes()).toEqual([{ mode: "forbidden" }]);
  });

  test("the workspace scope is refused in every mode, switched on or not; an upload is attached there", async () => {
    const ws = await workspace();
    const pdf = await ws.version("skills:pdf");
    const notes = await ws.version("notes");
    await ws.fromRepository("skills:pdf", true);
    for (const mode of ["required", "forbidden"] as const) {
      expect(await ws.attach(pdf, { scope: "workspace", mode })).toEqual({
        outcome: "repository_skill_workspace",
      });
    }
    await ws.setEnabled("skills:pdf", false);
    expect(
      await ws.attach(pdf, { scope: "workspace", mode: "forbidden" }),
    ).toEqual({ outcome: "repository_skill_workspace" });
    expect(
      (await ws.attach(notes, { scope: "workspace", mode: "required" }))
        .outcome,
    ).toBe("recorded");
  });
});

describe("a session that pinned a repository skill", () => {
  test("keeps it once the skill is switched off and its repository removed: a new claim names it and the worker is served it", async () => {
    const ws = await workspace();
    const pdf = await ws.version("skills:pdf");
    await ws.fromRepository("skills:pdf", true);
    const pinned = [
      // A pin taken before the release keeps the name it took; the worker
      // is served the bundle by its digest.
      {
        bundle_id: pdf.id,
        name: "pdf",
        digest: pdf.digest,
        scope: "agent" as const,
      },
    ];
    const accepted = await createPostgresSessionUnitOfWork(
      db,
    ).acceptInputAtomic({
      limits: { storageLimitBytes: 1e15 },
      principal: ws.owner,
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
      agentReleaseId: ws.agentReleaseId,
      model: TEST_MODEL,
      repository: {
        id: "sample-app",
        url: "https://example.invalid/app.git",
        branch: "main",
      },
      message: "first input",
      extensions: pinned,
    });
    if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
    await ws.setEnabled("skills:pdf", false);
    await ws.removeRepository();

    // Resuming a paused session launches it again and the new worker claims
    // it as here; the pause and resume themselves are walked on a stack.
    const gateway = testWorkerGateway(
      db,
      testSessionCatalog({
        repositories: {
          "sample-app": {
            url: "https://example.invalid/app.git",
            branch: "main",
            auth: { kind: "github_app", registered: true },
          },
        },
      }),
      { extensions: ws.service },
    );
    const { executionId, generation, nonce } = await launchSession(db, {
      sessionId: accepted.response.session_id,
    });
    const claimed = await gateway.bootstrapClaim(
      { kind: "bootstrap" },
      {
        execution_id: executionId,
        execution_generation: generation,
        credential: { kind: "launch_nonce", nonce },
      },
    );
    expect(
      claimed.runtime_config.extensions?.map((bundle) => bundle.digest),
    ).toEqual([pdf.digest]);
    const { principal } = workerOf(claimed, executionId);
    const served = await gateway.extensionBundle(principal, {
      attemptId: principal.kind === "session" ? principal.attemptId : "",
      digest: pdf.digest,
    });
    expect(served.digest).toBe(pdf.digest);
    expect(served.tar.byteLength).toBeGreaterThan(0);
  });
});

describe("a skill switched off after a start resolved it", () => {
  test.each(["switched off", "removed"] as const)(
    "is left out of the session: %s before the acceptance",
    async (change) => {
      const ws = await workspace();
      const pdf = await ws.version("skills:pdf");
      const notes = await ws.version("notes");
      await ws.fromRepository("skills:pdf", true);
      await ws.attach(pdf);
      await ws.attach(notes);
      const resolved = await sessionExtensionsOf(
        {
          store: ws.store,
          skillCalling: () => ({ tool: "Skill", names: "bundle_qualified" }),
        },
        {
          workspaceId: ws.workspaceId,
          agentId: ws.agentId,
          runtimeKind: "claude_agent_sdk",
          tools: ["Skill"],
        },
      );
      if (!resolved.ok) throw new Error(resolved.refusal.code);
      expect(resolved.extensions.map((one) => one.name).sort()).toEqual([
        "notes",
        "skills:pdf",
      ]);

      if (change === "removed") await ws.removeRepository();
      else await ws.setEnabled("skills:pdf", false);
      const accepted = await createPostgresSessionUnitOfWork(
        db,
      ).acceptInputAtomic({
        limits: { storageLimitBytes: 1e15 },
        principal: ws.owner,
        idempotencyKey: randomUUID(),
        payloadHash: randomUUID(),
        agentReleaseId: ws.agentReleaseId,
        model: TEST_MODEL,
        repository: "none",
        message: "first input",
        extensions: resolved.extensions,
        extensionPlugins: resolved.extensions.map((one) => ({
          name: one.name,
          plugin_name: one.name,
        })),
      });
      if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
      const kept = resolved.extensions.filter((one) => one.name === "notes");
      expect(accepted.response.extensions).toEqual(kept);
      const [session] = await db
        .select({ extensions: schema.sessions.extensions })
        .from(schema.sessions)
        .where(eq(schema.sessions.id, accepted.response.session_id));
      expect(session?.extensions).toEqual(kept);
      const [receipt] = await db
        .select({ result: schema.receipts.result })
        .from(schema.receipts)
        .where(eq(schema.receipts.id, accepted.response.receipt_id));
      expect(receipt?.result).toMatchObject({
        extensions: kept,
        extension_plugins: [{ name: "notes", plugin_name: "notes" }],
      });
    },
  );
});

describe("a GitHub version whose source was removed", () => {
  // What the removal of skills registered by path leaves: the versions read
  // from GitHub, archived, with no source row and no attachment.
  async function removedByPath(
    ws: Awaited<ReturnType<typeof workspace>>,
    bundle: ExtensionBundle,
  ) {
    await db
      .update(extensionBundles)
      .set({
        source: "github",
        git: {
          repository_id: 7,
          path: `skills/${bundle.name}`,
          ref: "main",
          commit: "d".repeat(40),
          trigger: { kind: "register" },
        },
        current: false,
        archivedAt: new Date(),
        archivedBy: bundle.registeredBy,
      })
      .where(eq(extensionBundles.id, bundle.id));
    await db
      .delete(extensionAttachments)
      .where(
        and(
          eq(extensionAttachments.workspaceId, ws.workspaceId),
          eq(extensionAttachments.name, bundle.name),
        ),
      );
  }

  test("a new session starts without it", async () => {
    const ws = await workspace();
    const deploy = await ws.version("deploy");
    expect((await ws.attach(deploy)).outcome).toBe("recorded");
    await removedByPath(ws, deploy);
    const resolved = await resolveSessionExtensions(
      {
        store: ws.store,
        skillCalling: () => ({ tool: "Skill", names: "bundle_qualified" }),
      },
      {
        workspaceId: ws.workspaceId,
        agentId: ws.agentId,
        runtimeKind: "claude_agent_sdk",
        tools: ["Skill"],
      },
    );
    expect(resolved).toEqual({ ok: true, extensions: [] });
  });

  test("a new attachment or follow of it is refused as archived, and an upload may not take its name", async () => {
    const ws = await workspace();
    const deploy = await ws.version("deploy");
    await removedByPath(ws, deploy);
    for (const over of [
      { mode: "required" as const },
      { mode: "required" as const, follow: true },
    ]) {
      expect(await ws.attach(deploy, over)).toEqual({ outcome: "archived" });
    }
    const upload = await ws.service.register({
      principal: ws.owner,
      name: "deploy",
      slug: pluginSlugOf("deploy"),
      // Other bytes than the archived version, so the name is what is asked.
      files: files("deploy").map((file) => ({
        ...file,
        bytes: text("---\nname: deploy\ndescription: Use again\n---\nAgain.\n"),
      })),
      label: "deploy",
      source: "upload",
      skill: true,
    });
    expect(upload).toEqual({ outcome: "name_retired" });
  });

  test("a session that pinned it resumes with it: a new claim names it and the worker is served it", async () => {
    const ws = await workspace();
    const deploy = await ws.version("deploy");
    expect((await ws.attach(deploy)).outcome).toBe("recorded");
    const accepted = await createPostgresSessionUnitOfWork(
      db,
    ).acceptInputAtomic({
      limits: { storageLimitBytes: 1e15 },
      principal: ws.owner,
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
      agentReleaseId: ws.agentReleaseId,
      model: TEST_MODEL,
      repository: {
        id: "sample-app",
        url: "https://example.invalid/app.git",
        branch: "main",
      },
      message: "first input",
      extensions: [
        {
          bundle_id: deploy.id,
          name: "deploy",
          digest: deploy.digest,
          scope: "agent" as const,
        },
      ],
    });
    if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
    await removedByPath(ws, deploy);

    const gateway = testWorkerGateway(
      db,
      testSessionCatalog({
        repositories: {
          "sample-app": {
            url: "https://example.invalid/app.git",
            branch: "main",
            auth: { kind: "github_app", registered: true },
          },
        },
      }),
      { extensions: ws.service },
    );
    const { executionId, generation, nonce } = await launchSession(db, {
      sessionId: accepted.response.session_id,
    });
    const claimed = await gateway.bootstrapClaim(
      { kind: "bootstrap" },
      {
        execution_id: executionId,
        execution_generation: generation,
        credential: { kind: "launch_nonce", nonce },
      },
    );
    expect(
      claimed.runtime_config.extensions?.map((bundle) => bundle.digest),
    ).toEqual([deploy.digest]);
    const { principal } = workerOf(claimed, executionId);
    const served = await gateway.extensionBundle(principal, {
      attemptId: principal.kind === "session" ? principal.attemptId : "",
      digest: deploy.digest,
    });
    expect(served.digest).toBe(deploy.digest);
    expect(served.tar.byteLength).toBeGreaterThan(0);
  });
});
