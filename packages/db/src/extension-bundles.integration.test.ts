import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { scopesForRole, type WorkspaceRole } from "@werft-ai/contracts";
import {
  type BundleInputFile,
  type Caller,
  callerFor,
  createExtensionBundleService,
  EXTENSION_BUNDLE_REVIEWS,
  EXTENSION_BUNDLE_SOURCES,
  plainTextHostExtractor,
} from "@werft-ai/platform";
import { inProcessSkillGate } from "@werft-ai/platform/testing/skill-gate";
import { createMemoryCheckpointObjectStore } from "@werft-ai/testkit/checkpoint-objects";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { and, eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createPostgresExtensionBundleStore } from "./extensions/bundles/extension-bundles.ts";
import {
  createPostgresAgentStore,
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
} from "./index.ts";
import * as schema from "./schema.ts";
import {
  extensionBundles,
  memberships,
  receipts,
  sessions,
  users,
  workspaces,
} from "./schema.ts";
import { fixtureAgent } from "./testing/fixture-agent.ts";
import { fixtureTeam } from "./testing/fixture-team.ts";
import { fixtureRelease, TEST_MODEL } from "./testing/spec-pins.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

const text = (value: string) => new TextEncoder().encode(value);
const file = (path: string, content: string): BundleInputFile => ({
  path,
  kind: "file",
  mode: 0o644,
  bytes: text(content),
});
const skill = (name: string) =>
  `---\nname: ${name}\ndescription: Use for ${name}\n---\nDo it.\n`;
const clean = (name = "research") => [
  file(`skills/${name}/SKILL.md`, skill(name)),
];

async function refusal(query: PromiseLike<unknown>): Promise<string> {
  try {
    await query;
  } catch (error) {
    const cause = (error as { cause?: { constraint?: string } }).cause;
    return cause?.constraint ?? String(error);
  }
  return "accepted";
}

test("the schema's review and source lists match the port's", () => {
  expect([...schema.EXTENSION_BUNDLE_REVIEWS]).toEqual([
    ...EXTENSION_BUNDLE_REVIEWS,
  ]);
  expect([...schema.EXTENSION_BUNDLE_SOURCES]).toEqual([
    ...EXTENSION_BUNDLE_SOURCES,
  ]);
});

integration("extension bundles on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "extension_bundles_it" });
    pool = new Pool({ connectionString: database.url, max: 4 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  function build() {
    const store = createPostgresExtensionBundleStore(db);
    const objects = createMemoryCheckpointObjectStore();
    return {
      store,
      objects,
      service: createExtensionBundleService({
        store,
        objects,
        hosts: plainTextHostExtractor,
        gate: inProcessSkillGate(),
      }),
    };
  }

  async function workspace() {
    const workspaceId = randomUUID();
    const slug = `ws-${workspaceId.slice(0, 8)}`;
    await db.insert(workspaces).values({ id: workspaceId, slug, name: slug });
    return workspaceId;
  }

  async function person(workspaceId: string, role: WorkspaceRole) {
    const userId = randomUUID();
    await db.insert(users).values({
      id: userId,
      email: `${role}-${userId}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: role,
    });
    await db.insert(memberships).values({ workspaceId, userId, role });
    return callerFor(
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
  }

  const receiptsOf = (workspaceId: string, operation: string) =>
    db
      .select()
      .from(receipts)
      .where(
        and(
          eq(receipts.ownerId, workspaceId),
          eq(receipts.operation, operation),
        ),
      );

  async function register(
    service: ReturnType<typeof build>["service"],
    by: Caller,
    files = clean(),
    label = "Research",
  ) {
    const result = await service.register({
      principal: by,
      slug: "acme",
      files,
      label,
      source: "upload",
    });
    if (result.outcome !== "registered") throw new Error(result.outcome);
    return result.bundle;
  }

  /** A fixture: only an approved version is attached. */
  async function approve(
    ...bundles: { id: string; registeredBy: string | null }[]
  ) {
    for (const bundle of bundles) {
      await db
        .update(extensionBundles)
        .set({
          review: "approved",
          reviewedBy: bundle.registeredBy,
          reviewedAt: new Date(),
        })
        .where(eq(extensionBundles.id, bundle.id));
    }
  }

  test("the table carries the columns the ticket names", async () => {
    const columns = await db.execute<{ column_name: string }>(
      sql`SELECT column_name FROM information_schema.columns WHERE table_name = 'extension_bundles'`,
    );
    const names = columns.rows.map((row) => row.column_name);
    for (const name of [
      "workspace_id",
      "name",
      "digest",
      "label",
      "source",
      "registered_by",
      "registered_at",
      "review",
    ]) {
      expect(names).toContain(name);
    }
  });

  test("register stores a row and a register_extension receipt; the same content again adds neither", async () => {
    const { service } = build();
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "owner");
    const first = await register(service, owner);
    expect(first.review).toBe("pending");
    expect(first.registeredBy).toBe(owner.actor?.userId ?? "");
    const again = await service.register({
      principal: owner,
      slug: "acme",
      files: [...clean()].reverse(),
      label: "A different label",
      source: "github",
    });
    expect(again).toMatchObject({
      outcome: "already_registered",
      bundle: { id: first.id, label: "Research", source: "upload" },
    });
    const rows = await db
      .select()
      .from(extensionBundles)
      .where(eq(extensionBundles.workspaceId, workspaceId));
    expect(rows).toHaveLength(1);
    const made = await receiptsOf(workspaceId, "register_extension");
    expect(made).toHaveLength(1);
    expect(made[0]?.targetRef).toEqual({
      resource: { kind: "extension_bundle", id: first.id },
      workspace_id: workspaceId,
    });
    expect(made[0]?.result).toMatchObject({ digest: first.digest });
  });

  test("a refusal record is one failed receipt naming the rules and files, and stores no version", async () => {
    const { store } = build();
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "owner");
    await store.recordRefusal({
      receiptId: randomUUID(),
      workspaceId,
      operation: "register_extension",
      name: "notes",
      bundleId: null,
      blocks: [{ rule: "secret", paths: ["skills/notes/SKILL.md"] }],
      principal: owner,
    });
    const made = await receiptsOf(workspaceId, "register_extension");
    expect(made).toHaveLength(1);
    expect(made[0]?.status).toBe("failed");
    expect(made[0]?.targetRef).toEqual({
      resource: { kind: "skill", id: "notes" },
      workspace_id: workspaceId,
    });
    // toEqual, not toMatchObject: an extra field in the stored result (a value
    // the gate matched) must fail this test.
    expect(made[0]?.result).toEqual({
      name: "notes",
      bundle_id: null,
      blocks: [{ rule: "secret", paths: ["skills/notes/SKILL.md"] }],
    });
    expect(made[0]?.error).toEqual({
      code: "BAD_REQUEST",
      message: "The skill did not pass the checks",
    });
    const rows = await db
      .select()
      .from(extensionBundles)
      .where(eq(extensionBundles.workspaceId, workspaceId));
    expect(rows).toHaveLength(0);
  });

  test("two registrations of the same content at once leave one row and one receipt", async () => {
    const { service } = build();
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "owner");
    const results = await Promise.all(
      [0, 1, 2, 3].map(() =>
        service.register({
          principal: owner,
          slug: "acme",
          files: clean(),
          label: "Research",
          source: "upload",
        }),
      ),
    );
    expect(results.map((r) => r.outcome).sort()).toEqual([
      "already_registered",
      "already_registered",
      "already_registered",
      "registered",
    ]);
    const rows = await db
      .select()
      .from(extensionBundles)
      .where(eq(extensionBundles.workspaceId, workspaceId));
    expect(rows).toHaveLength(1);
    expect(await receiptsOf(workspaceId, "register_extension")).toHaveLength(1);
  });

  test("a review changes the state and leaves the digest as it was", async () => {
    const { service, store } = build();
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "owner");
    const admin = await person(workspaceId, "owner");
    const bundle = await register(service, owner);
    const approved = await service.review({
      principal: admin,
      bundleId: bundle.id,
      review: "approved",
    });
    expect(approved.outcome).toBe("reviewed");
    const stored = await store.find(workspaceId, bundle.id);
    expect(stored).toMatchObject({
      digest: bundle.digest,
      review: "approved",
      reviewedBy: admin.actor?.userId,
    });
    expect(
      (
        await service.review({
          principal: admin,
          bundleId: bundle.id,
          review: "approved",
        })
      ).outcome,
    ).toBe("unchanged");
    const writes = await receiptsOf(workspaceId, "approve_extension");
    expect(writes).toHaveLength(1);
    expect(writes[0]?.result).toEqual({
      digest: bundle.digest,
      from: "pending",
      review: "approved",
    });
    expect((await service.read(workspaceId, bundle.digest))?.digest).toBe(
      bundle.digest,
    );
  });

  test("a member, a stranger and another workspace's owner cannot manage bundles", async () => {
    const { service, objects } = build();
    const workspaceId = await workspace();
    const otherId = await workspace();
    const owner = await person(workspaceId, "owner");
    const member = await person(workspaceId, "member");
    const other = await person(otherId, "owner");
    const bundle = await register(service, owner);
    expect(objects.keys()).toHaveLength(1);

    const attempt = (by: Caller, ownerId: string, files = clean("other")) =>
      service.register({
        principal: { ...by, ownerId },
        slug: "acme",
        files,
        label: "x",
        source: "upload",
      });
    expect((await attempt(member, workspaceId)).outcome).toBe("outranked");
    // The other workspace's owner is no member of this one.
    expect((await attempt(other, workspaceId)).outcome).toBe("actor_inactive");
    expect(objects.keys()).toHaveLength(1);
    expect(
      (
        await service.review({
          principal: member,
          bundleId: bundle.id,
          review: "approved",
        })
      ).outcome,
    ).toBe("outranked");
    expect(
      (
        await service.review({
          principal: { ...other, ownerId: otherId },
          bundleId: bundle.id,
          review: "approved",
        })
      ).outcome,
    ).toBe("not_found");
  });

  test("a bundle is read only in the workspace that stored it", async () => {
    const { service, store, objects } = build();
    const a = await workspace();
    const b = await workspace();
    const ownerA = await person(a, "owner");
    const ownerB = await person(b, "owner");
    const inA = await register(service, ownerA);
    expect(await service.read(b, inA.digest)).toBeNull();
    expect(await store.find(b, inA.id)).toBeNull();
    // The same content in B is its own object under its own prefix.
    const inB = await register(service, ownerB);
    expect(inB.digest).toBe(inA.digest);
    expect(inB.id).not.toBe(inA.id);
    expect(objects.keys().sort()).toEqual(
      [a, b].map((id) => `workspaces/${id}/bundles/${inA.digest}.tar`).sort(),
    );
  });

  test("attach and detach each leave a receipt on the agent", async () => {
    const { service } = build();
    const workspaceId = await workspace();
    const other = await workspace();
    const owner = await person(workspaceId, "owner");
    const bundle = await register(service, owner);
    await approve(bundle);
    const agentId = randomUUID();
    await fixtureAgent(db, {
      id: agentId,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: `a-${agentId.slice(0, 8)}`,
      name: "agent",
    });
    for (const kind of ["attach", "detach"] as const) {
      expect(
        (
          await service.recordAttachment({
            principal: owner,
            bundleId: bundle.id,
            agentId,
            kind,
          })
        ).outcome,
      ).toBe("recorded");
    }
    for (const operation of ["attach_extension", "detach_extension"]) {
      const rows = await receiptsOf(workspaceId, operation);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.targetRef).toEqual({
        resource: { kind: "agent", id: agentId },
        workspace_id: workspaceId,
      });
      expect(rows[0]?.result).toEqual({
        bundle_id: bundle.id,
        digest: bundle.digest,
        scope: "agent",
        ...(operation === "attach_extension" ? { mode: "required" } : {}),
      });
    }
    const stranger = randomUUID();
    expect(
      (
        await service.recordAttachment({
          principal: owner,
          bundleId: bundle.id,
          agentId: stranger,
          kind: "attach",
        })
      ).outcome,
    ).toBe("agent_not_found");
    expect(
      (
        await service.recordAttachment({
          principal: owner,
          bundleId: randomUUID(),
          agentId,
          kind: "attach",
        })
      ).outcome,
    ).toBe("bundle_not_found");
    expect(await receiptsOf(other, "attach_extension")).toEqual([]);
  });

  async function agentIn(workspaceId: string) {
    const agentId = randomUUID();
    await fixtureAgent(db, {
      id: agentId,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: `a-${agentId.slice(0, 8)}`,
      name: "agent",
    });
    return agentId;
  }

  test("attach offers a version to a scope, replaces it by name, and detach takes back only the version named", async () => {
    const { service } = build();
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "owner");
    const v1 = await register(service, owner);
    const v2 = await register(
      service,
      owner,
      [...clean(), file("skills/research/notes.md", "more")],
      "Research v2",
    );
    expect(v2.digest).not.toBe(v1.digest);
    expect(v2.name).toBe(v1.name);
    await approve(v1, v2);
    const agentId = await agentIn(workspaceId);
    const otherAgent = await agentIn(workspaceId);
    const listed = async (id?: string) =>
      (
        await service.listAttachments({
          workspaceId,
          ...(id === undefined ? {} : { agentId: id }),
        })
      ).map((a) => [a.scope, a.mode, a.bundle?.id]);

    await service.recordAttachment({
      principal: owner,
      bundleId: v1.id,
      agentId,
      mode: "required",
      kind: "attach",
    });
    expect(await listed(agentId)).toEqual([["agent", "required", v1.id]]);
    await service.recordAttachment({
      principal: owner,
      bundleId: v2.id,
      agentId,
      kind: "attach",
    });
    expect(await listed(agentId)).toEqual([["agent", "required", v2.id]]);
    await service.recordAttachment({
      principal: owner,
      bundleId: v1.id,
      agentId,
      kind: "detach",
    });
    expect(await listed(agentId)).toEqual([["agent", "required", v2.id]]);
    await service.recordAttachment({
      principal: owner,
      bundleId: v1.id,
      scope: "workspace",
      mode: "forbidden",
      kind: "attach",
    });
    expect(await listed(agentId)).toEqual([
      ["agent", "required", v2.id],
      ["workspace", "forbidden", v1.id],
    ]);
    expect(await listed(otherAgent)).toEqual([
      ["workspace", "forbidden", v1.id],
    ]);
    expect(await listed()).toEqual([["workspace", "forbidden", v1.id]]);
    await service.recordAttachment({
      principal: owner,
      bundleId: v2.id,
      agentId,
      kind: "detach",
    });
    expect(await listed(agentId)).toEqual([["workspace", "forbidden", v1.id]]);
    expect(
      (
        await service.recordAttachment({
          principal: owner,
          bundleId: v1.id,
          kind: "attach",
        })
      ).outcome,
    ).toBe("agent_not_found");
    expect(
      (
        await service.recordAttachment({
          principal: owner,
          bundleId: v1.id,
          agentId: await agentIn(await workspace()),
          kind: "attach",
        })
      ).outcome,
    ).toBe("agent_not_found");
  });

  test("an owner that is no uuid (before workspaces) has no attachments instead of failing the read", async () => {
    const { store } = build();
    expect(await store.listAttachments({ workspaceId: "local" })).toEqual([]);
    expect(await store.find("local", randomUUID())).toBeNull();
    expect(
      await store.listAttachments({
        workspaceId: randomUUID(),
        agentId: "not-a-uuid",
      }),
    ).toEqual([]);
  });

  test("attaches of one name at once all record and leave a single row", async () => {
    const { service } = build();
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "owner");
    const versions = [await register(service, owner)];
    for (let i = 0; i < 3; i++) {
      versions.push(
        await register(
          service,
          owner,
          [...clean(), file(`skills/research/n${i}.md`, `v${i}`)],
          `Research n${i}`,
        ),
      );
    }
    await approve(...versions);
    const agentId = await agentIn(workspaceId);
    for (const scope of ["agent", "workspace"] as const) {
      const outcomes = await Promise.all(
        versions.map((v) =>
          service.recordAttachment({
            principal: owner,
            bundleId: v.id,
            scope,
            ...(scope === "agent" ? { agentId } : {}),
            kind: "attach",
          }),
        ),
      );
      expect(outcomes.map((o) => o.outcome)).toEqual(
        versions.map(() => "recorded"),
      );
    }
    const rows = await service.listAttachments({ workspaceId, agentId });
    expect(rows.map((r) => r.scope).sort()).toEqual(["agent", "workspace"]);
  });

  test("a member cannot attach; nothing is written", async () => {
    const { service } = build();
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "owner");
    const member = await person(workspaceId, "member");
    const bundle = await register(service, owner);
    const result = await service.recordAttachment({
      principal: member,
      bundleId: bundle.id,
      scope: "workspace",
      kind: "attach",
    });
    expect(result.outcome).toBe("outranked");
    expect(await service.listAttachments({ workspaceId })).toEqual([]);
  });

  test("the table refuses a second version of one name in a scope, and a scope that names the wrong agent", async () => {
    const { service } = build();
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "owner");
    const userId = owner.actor?.userId ?? "";
    const v1 = await register(service, owner);
    const v2 = await register(service, owner, [
      ...clean(),
      file("skills/research/notes.md", "more"),
    ]);
    const agentId = await agentIn(workspaceId);
    const row = (
      over: Partial<typeof schema.extensionAttachments.$inferInsert>,
    ) => ({
      id: randomUUID(),
      workspaceId,
      scope: "workspace",
      agentId: null,
      bundleId: v1.id,
      name: v1.name,
      mode: "required",
      createdBy: userId,
      ...over,
    });
    const insert = (values: ReturnType<typeof row>) =>
      db.insert(schema.extensionAttachments).values(values);
    expect(await refusal(insert(row({})))).toBe("accepted");
    expect(await refusal(insert(row({ bundleId: v2.id })))).toBe(
      "extension_attachments_workspace_name_idx",
    );
    expect(
      await refusal(insert(row({ scope: "agent", agentId, bundleId: v1.id }))),
    ).toBe("accepted");
    expect(
      await refusal(insert(row({ scope: "agent", agentId, bundleId: v2.id }))),
    ).toBe("extension_attachments_agent_name_idx");
    expect(await refusal(insert(row({ scope: "agent", agentId: null })))).toBe(
      "extension_attachments_scope_check",
    );
    expect(await refusal(insert(row({ scope: "workspace", agentId })))).toBe(
      "extension_attachments_scope_check",
    );
    for (const mode of ["always", "optional"]) {
      expect(await refusal(insert(row({ mode })))).toBe(
        "extension_attachments_mode_check",
      );
    }
    expect(
      await refusal(
        insert(
          row({
            workspaceId: await workspace(),
            scope: "agent",
            agentId: await agentIn(workspaceId),
          }),
        ),
      ),
    ).toBe("extension_attachments_agent_fk");
  });

  test("a session keeps the bundles resolved at create: a later attachment change does not move them, and a replay answers the same", async () => {
    const { service } = build();
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "owner");
    const bundle = await register(service, owner);
    const uow = createPostgresSessionUnitOfWork(db);
    const resolved = [
      {
        bundle_id: bundle.id,
        name: bundle.name,
        digest: bundle.digest,
        scope: "workspace" as const,
      },
    ];
    const agentReleaseId = await fixtureRelease(db, workspaceId);
    const request = (over: Record<string, unknown> = {}) => ({
      limits: { storageLimitBytes: 1e15 },
      principal: owner,
      idempotencyKey: "same-key",
      payloadHash: "same-hash",
      agentReleaseId,
      model: TEST_MODEL,
      repository: {
        id: "sample-app",
        url: "https://example.invalid/app.git",
        branch: "main",
      },
      message: "first input",
      ...over,
    });
    const first = await uow.acceptInputAtomic(
      request({ extensions: resolved }),
    );
    if (first.outcome !== "accepted") throw new Error(first.outcome);
    expect(first.response.extensions).toEqual(resolved);
    const stored = async () =>
      (
        await db
          .select({ extensions: sessions.extensions })
          .from(sessions)
          .where(eq(sessions.id, first.response.session_id))
      )[0]?.extensions;
    expect(await stored()).toEqual(resolved);

    await service.recordAttachment({
      principal: owner,
      bundleId: bundle.id,
      scope: "workspace",
      mode: "forbidden",
      kind: "attach",
    });
    expect(await stored()).toEqual(resolved);

    const replay = await uow.acceptInputAtomic(
      request({ extensions: [], extensionsRefused: true }),
    );
    expect(replay).toMatchObject({
      outcome: "replayed",
      response: { session_id: first.response.session_id, extensions: resolved },
    });
    const refused = await uow.acceptInputAtomic(
      request({
        idempotencyKey: "other-key",
        payloadHash: "other-hash",
        extensionsRefused: true,
      }),
    );
    expect(refused.outcome).toBe("unsupported");
    const count = await db
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.ownerId, workspaceId));
    expect(count).toHaveLength(1);

    const bare = await uow.acceptInputAtomic(
      request({ idempotencyKey: "bare", payloadHash: "bare" }),
    );
    if (bare.outcome !== "accepted") throw new Error(bare.outcome);
    expect(bare.response.extensions).toBeUndefined();
    const [bareRow] = await db
      .select({ extensions: sessions.extensions })
      .from(sessions)
      .where(eq(sessions.id, bare.response.session_id));
    expect(bareRow?.extensions).toBeNull();
  });

  test("the table refuses what the service never writes", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "owner");
    const userId = owner.actor?.userId ?? "";
    const row = {
      id: randomUUID(),
      workspaceId,
      name: "acme",
      digest: "a".repeat(64),
      label: "x",
      source: "upload",
      sizeBytes: 1,
      manifest: {},
      registeredBy: userId,
    };
    const insert = (
      over: Partial<
        typeof row & { review: string; reviewedBy: string; reviewedAt: Date }
      >,
    ) =>
      db.insert(extensionBundles).values({ ...row, id: randomUUID(), ...over });
    expect(await refusal(insert({ digest: "A".repeat(64) }))).toBe(
      "extension_bundles_digest_check",
    );
    expect(await refusal(insert({ name: "Bad Name" }))).toBe(
      "extension_bundles_name_check",
    );
    expect(await refusal(insert({ source: "ftp" }))).toBe(
      "extension_bundles_source_check",
    );
    expect(
      await refusal(
        insert({ review: "maybe", reviewedBy: userId, reviewedAt: new Date() }),
      ),
    ).toBe("extension_bundles_review_check");
    // An approved bundle names who approved it.
    expect(await refusal(insert({ review: "approved" }))).toBe(
      "extension_bundles_review_actor_check",
    );
    expect(await refusal(insert({}))).toBe("accepted");
    expect(await refusal(insert({}))).toBe(
      "extension_bundles_workspace_digest_idx",
    );
  });

  test("a GitHub version made current with no one behind it is refused, as an earlier host writes one", async () => {
    const workspaceId = await workspace();
    const hex = () => randomUUID().replaceAll("-", "").repeat(2);
    const base = {
      workspaceId,
      name: "acme",
      label: "x",
      source: "github",
      sizeBytes: 1,
      manifest: {},
      git: {
        location: {
          repositoryId: 7,
          path: "skills/acme",
          ref: "main",
          commit: "a".repeat(40),
        },
      },
    };
    let version = 0;
    const insert = (over: Record<string, unknown>) =>
      db.insert(extensionBundles).values({
        ...base,
        id: randomUUID(),
        digest: hex(),
        version: ++version,
        ...over,
      } as typeof extensionBundles.$inferInsert);
    const approveRow = (id: string, over: Record<string, unknown> = {}) =>
      db
        .update(extensionBundles)
        .set({ review: "approved", reviewedAt: new Date(), ...over })
        .where(eq(extensionBundles.id, id));
    expect(
      await refusal(
        insert({ review: "approved", reviewedAt: new Date(), current: true }),
      ),
    ).toBe("extension_bundles_git_approval_check");
    // Not current, it is kept: it is never handed out.
    expect(
      await refusal(insert({ review: "approved", reviewedAt: new Date() })),
    ).toBe("accepted");
    const waiting = randomUUID();
    expect(await refusal(insert({ id: waiting }))).toBe("accepted");
    expect(await refusal(approveRow(waiting, { current: true }))).toBe(
      "extension_bundles_git_approval_check",
    );
    // What the release's migration marked, and what an owner approves, pass.
    expect(
      await refusal(
        insert({
          name: "marked",
          review: "approved",
          reviewedAt: new Date(),
          current: true,
          gateAutoApproved: true,
        }),
      ),
    ).toBe("accepted");
    const owner = await person(workspaceId, "owner");
    expect(
      await refusal(
        approveRow(waiting, { reviewedBy: owner.actor?.userId, current: true }),
      ),
    ).toBe("accepted");
  });

  describe("skills", () => {
    const skillFiles = (name: string, body = "Do it.\n") => [
      file(
        `skills/${name}/SKILL.md`,
        `---\nname: ${name}\ndescription: Use for ${name}\n---\n${body}`,
      ),
    ];
    async function registerSkill(
      service: ReturnType<typeof build>["service"],
      by: Caller,
      name: string,
      body?: string,
    ) {
      return service.register({
        principal: by,
        slug: name,
        files: skillFiles(name, body),
        label: name,
        source: "upload",
        skill: true,
      });
    }
    const bundleOf = (result: Awaited<ReturnType<typeof registerSkill>>) => {
      if (result.outcome !== "registered") throw new Error(result.outcome);
      return result.bundle;
    };

    test("each new content of a name is its next version; a bundle's slug is not a skill name", async () => {
      const { service } = build();
      const workspaceId = await workspace();
      const owner = await person(workspaceId, "owner");
      const v1 = bundleOf(await registerSkill(service, owner, "research"));
      const v2 = bundleOf(
        await registerSkill(service, owner, "research", "Again.\n"),
      );
      expect([v1.version, v2.version]).toEqual([1, 2]);
      expect(
        await registerSkill(service, owner, "research", "Again.\n"),
      ).toMatchObject({ outcome: "already_registered", bundle: { id: v2.id } });
      const at = await Promise.all(
        ["a", "b", "c"].map((body) =>
          registerSkill(service, owner, "lint", body),
        ),
      );
      expect(
        at.map((r) => bundleOf(r).version).sort((x, y) => (x ?? 0) - (y ?? 0)),
      ).toEqual([1, 2, 3]);
      const legacy = await register(service, owner, clean("tools"));
      expect(legacy.version).toBeNull();
      expect(await registerSkill(service, owner, "acme")).toEqual({
        outcome: "name_taken",
      });
      const made = await receiptsOf(workspaceId, "register_extension");
      expect(
        made.find(
          (r) => (r.result as { digest?: string } | null)?.digest === v2.digest,
        )?.result,
      ).toMatchObject({ name: "research", version: 2 });
      expect((await service.read(workspaceId, v2.digest))?.digest).toBe(
        v2.digest,
      );
    });

    test("the registrant reviews only as the one manager, and the receipt says so", async () => {
      const { service } = build();
      const shared = await workspace();
      const owner = await person(shared, "owner");
      const admin = await person(shared, "owner");
      const mine = bundleOf(await registerSkill(service, owner, "research"));
      expect(
        await service.review({
          principal: owner,
          bundleId: mine.id,
          review: "approved",
        }),
      ).toEqual({ outcome: "self_review" });
      expect(
        await service.review({
          principal: admin,
          bundleId: mine.id,
          review: "approved",
        }),
      ).toMatchObject({ outcome: "reviewed", selfReview: false });

      const alone = await workspace();
      const only = await person(alone, "owner");
      await person(alone, "member");
      const solo = bundleOf(await registerSkill(service, only, "research"));
      expect(
        await service.review({
          principal: only,
          bundleId: solo.id,
          review: "approved",
        }),
      ).toMatchObject({ outcome: "reviewed", selfReview: true });
      const [receipt] = await receiptsOf(alone, "approve_extension");
      expect(receipt?.result).toMatchObject({
        review: "approved",
        self_review: "sole_manager",
      });
    });

    test("only an approved, unarchived version is attached; forbidding needs neither", async () => {
      const { service, store } = build();
      const workspaceId = await workspace();
      const owner = await person(workspaceId, "owner");
      const pending = bundleOf(await registerSkill(service, owner, "research"));
      const attach = (mode: "required" | "forbidden") =>
        service.recordAttachment({
          principal: owner,
          bundleId: pending.id,
          scope: "workspace",
          mode,
          kind: "attach",
        });
      expect((await attach("required")).outcome).toBe("not_approved");
      expect((await attach("forbidden")).outcome).toBe("recorded");
      expect(
        (
          await service.recordAttachment({
            principal: owner,
            bundleId: pending.id,
            scope: "workspace",
            kind: "detach",
          })
        ).outcome,
      ).toBe("recorded");
      expect(
        (
          await service.recordAttachment({
            principal: owner,
            bundleId: pending.id,
            scope: "workspace",
            kind: "detach",
          })
        ).outcome,
      ).toBe("not_attached");
      expect(await receiptsOf(workspaceId, "detach_extension")).toHaveLength(1);
      await approve(pending);
      expect(
        await store.archive({
          receiptId: randomUUID(),
          workspaceId,
          bundleId: pending.id,
          principal: owner,
        }),
      ).toMatchObject({ outcome: "archived" });
      expect((await attach("forbidden")).outcome).toBe("archived");
    });

    test("an agent's own manager attaches to that agent, not to another or the workspace", async () => {
      const { service, store } = build();
      const workspaceId = await workspace();
      const owner = await person(workspaceId, "owner");
      const member = await person(workspaceId, "member");
      const version = bundleOf(await registerSkill(service, owner, "research"));
      await approve(version);
      const mine = await agentIn(workspaceId);
      const theirs = await agentIn(workspaceId);
      await db.insert(schema.agentAdmins).values({
        workspaceId,
        agentId: mine,
        userId: member.actor?.userId ?? "",
      });
      const attach = (agentId: string | null) =>
        store.recordAttachment({
          receiptId: randomUUID(),
          workspaceId,
          bundleId: version.id,
          ...(agentId === null
            ? { scope: "workspace" as const }
            : { scope: "agent" as const, agentId }),
          kind: "attach",
          principal: member,
        });
      expect((await attach(mine)).outcome).toBe("recorded");
      expect((await attach(theirs)).outcome).toBe("outranked");
      expect((await attach(null)).outcome).toBe("outranked");
      const [receipt] = await receiptsOf(workspaceId, "attach_extension");
      expect(receipt?.targetRef).toMatchObject({
        resource: { kind: "agent", id: mine },
      });
    });

    test("archive refuses an attached version, one a live session runs, and the registrant while another manager can", async () => {
      const { service, store } = build();
      const workspaceId = await workspace();
      const owner = await person(workspaceId, "owner");
      const admin = await person(workspaceId, "owner");
      const archive = (bundleId: string, by: Caller = admin) =>
        store.archive({
          receiptId: randomUUID(),
          workspaceId,
          bundleId,
          principal: by,
        });
      const attached = bundleOf(
        await registerSkill(service, owner, "research"),
      );
      await approve(attached);
      await service.recordAttachment({
        principal: owner,
        bundleId: attached.id,
        scope: "workspace",
        mode: "required",
        kind: "attach",
      });
      expect(await archive(attached.id)).toEqual({ outcome: "attached" });
      expect(await archive(attached.id, owner)).toEqual({
        outcome: "self_review",
      });

      // A deleted agent takes its attachments with it, so what it named can
      // be archived; nothing else reaches those rows.
      const gone = bundleOf(
        await registerSkill(service, owner, "lint", "for the agent\n"),
      );
      await approve(gone);
      const agentId = await agentIn(workspaceId);
      expect(
        (
          await service.recordAttachment({
            principal: owner,
            bundleId: gone.id,
            scope: "agent",
            agentId,
            mode: "required",
            kind: "attach",
          })
        ).outcome,
      ).toBe("recorded");
      expect(await archive(gone.id)).toEqual({ outcome: "attached" });
      const deleted = await createPostgresAgentStore(db).archive({
        principal: owner,
        workspaceId,
        agentId,
        deletedBy: owner.actor?.userId ?? "",
      });
      expect(deleted.outcome).toBe("archived");
      const [deletion] = await receiptsOf(workspaceId, "delete_agent");
      expect(
        (deletion?.result as { extension_attachment_ids?: string[] })
          .extension_attachment_ids,
      ).toHaveLength(1);
      expect(await archive(gone.id)).toMatchObject({ outcome: "archived" });

      const running = bundleOf(
        await registerSkill(service, owner, "research", "v2\n"),
      );
      const accepted = await createPostgresSessionUnitOfWork(
        db,
      ).acceptInputAtomic({
        limits: { storageLimitBytes: 1e15 },
        principal: owner,
        idempotencyKey: randomUUID(),
        payloadHash: "hash",
        agentReleaseId: await fixtureRelease(db, workspaceId),
        model: TEST_MODEL,
        repository: {
          id: "sample-app",
          url: "https://example.invalid/app.git",
          branch: "main",
        },
        message: "go",
        extensions: [
          {
            bundle_id: running.id,
            name: running.name,
            digest: running.digest,
            scope: "workspace",
          },
        ],
      });
      if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
      // Whatever an open session reads as, its next message runs the version.
      for (const status of ["queued", "stopped", "failed"] as const) {
        await db
          .update(sessions)
          .set({ status })
          .where(eq(sessions.id, accepted.response.session_id));
        expect(await archive(running.id)).toEqual({
          outcome: "in_use",
          sessions: 1,
        });
      }
      await db
        .update(sessions)
        .set({ admissionState: "closed" })
        .where(eq(sessions.id, accepted.response.session_id));
      const done = await archive(running.id);
      expect(done).toMatchObject({ outcome: "archived" });
      expect(await archive(running.id)).toMatchObject({ outcome: "unchanged" });
      const receipts = await receiptsOf(workspaceId, "archive_extension");
      expect(receipts).toHaveLength(2);
      expect(receipts.map((row) => row.result)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "lint", digest: gone.digest }),
          { name: "research", digest: running.digest, version: 2 },
        ]),
      );
      expect((await service.read(workspaceId, running.digest))?.digest).toBe(
        running.digest,
      );
    });

    const currentOf = async (workspaceId: string, name: string) =>
      (
        await db
          .select({ version: extensionBundles.version })
          .from(extensionBundles)
          .where(
            and(
              eq(extensionBundles.workspaceId, workspaceId),
              eq(extensionBundles.name, name),
              eq(extensionBundles.current, true),
            ),
          )
      ).map((row) => row.version);

    test("approving a higher version makes it current, a lower one does not; rejecting the current one falls back", async () => {
      const { service } = build();
      const workspaceId = await workspace();
      const owner = await person(workspaceId, "owner");
      const admin = await person(workspaceId, "owner");
      const [v1, v2, v3] = [
        bundleOf(await registerSkill(service, owner, "research", "one\n")),
        bundleOf(await registerSkill(service, owner, "research", "two\n")),
        bundleOf(await registerSkill(service, owner, "research", "three\n")),
      ];
      const review = (bundleId: string, to: "approved" | "rejected") =>
        service.review({ principal: admin, bundleId, review: to });
      expect(await currentOf(workspaceId, "research")).toEqual([]);
      expect(await review(v2.id, "approved")).toMatchObject({
        outcome: "reviewed",
        bundle: { current: true },
      });
      expect(await review(v1.id, "approved")).toMatchObject({
        bundle: { current: false },
      });
      expect(await currentOf(workspaceId, "research")).toEqual([2]);
      await review(v3.id, "approved");
      expect(await currentOf(workspaceId, "research")).toEqual([3]);
      const approvals = await receiptsOf(workspaceId, "approve_extension");
      expect(
        approvals.map((row) => (row.result as { current?: unknown }).current),
      ).toEqual(
        expect.arrayContaining([
          { from: null, to: 2 },
          { from: 2, to: 3 },
          undefined,
        ]),
      );

      expect(await review(v3.id, "rejected")).toMatchObject({
        bundle: { review: "rejected", current: false },
      });
      expect(await currentOf(workspaceId, "research")).toEqual([2]);
      await review(v2.id, "rejected");
      expect(await currentOf(workspaceId, "research")).toEqual([1]);
      await review(v1.id, "rejected");
      expect(await currentOf(workspaceId, "research")).toEqual([]);
    });

    test("revert makes an earlier approved version current, and never an archived one", async () => {
      const { service, store } = build();
      const workspaceId = await workspace();
      const owner = await person(workspaceId, "owner");
      const admin = await person(workspaceId, "owner");
      const member = await person(workspaceId, "member");
      const versions: ReturnType<typeof bundleOf>[] = [];
      for (const body of ["one\n", "two\n", "three\n", "four\n"]) {
        const version = bundleOf(
          await registerSkill(service, owner, "research", body),
        );
        await service.review({
          principal: admin,
          bundleId: version.id,
          review: "approved",
        });
        versions.push(version);
      }
      const archive = (bundleId: string) =>
        store.archive({
          receiptId: randomUUID(),
          workspaceId,
          bundleId,
          principal: admin,
        });
      expect(await archive(versions[3]?.id ?? "")).toEqual({
        outcome: "current",
      });
      expect((await archive(versions[1]?.id ?? "")).outcome).toBe("archived");
      const revert = (from: number, to: number, by: Caller = admin) =>
        store.revert({
          receiptId: randomUUID(),
          workspaceId,
          name: "research",
          bundleId: versions[to - 1]?.id ?? "",
          seenBundleId: versions[from - 1]?.id ?? "",
          principal: by,
        });
      expect(await revert(4, 3, member)).toEqual({ outcome: "outranked" });
      expect(await revert(4, 2)).toEqual({ outcome: "archived" });
      expect(await revert(4, 3)).toMatchObject({
        outcome: "reverted",
        from: { version: 4, current: false },
        to: { version: 3, current: true },
      });
      expect(await revert(3, 1)).toMatchObject({
        from: { version: 3 },
        to: { version: 1 },
      });
      expect(await revert(3, 4)).toEqual({ outcome: "moved" });
      expect(await currentOf(workspaceId, "research")).toEqual([1]);
      const reverts = await receiptsOf(workspaceId, "revert_extension");
      expect(reverts).toHaveLength(2);
      expect(reverts.map((row) => row.result)).toEqual(
        expect.arrayContaining([
          {
            name: "research",
            from: expect.objectContaining({ version: 4 }),
            to: expect.objectContaining({ version: 3 }),
          },
          {
            name: "research",
            from: expect.objectContaining({ version: 3 }),
            to: expect.objectContaining({ id: versions[0]?.id, version: 1 }),
          },
        ]),
      );
      expect(
        await store.revert({
          receiptId: randomUUID(),
          workspaceId,
          name: "missing",
          bundleId: versions[0]?.id ?? "",
          seenBundleId: versions[0]?.id ?? "",
          principal: admin,
        }),
      ).toEqual({ outcome: "not_found" });
    });

    const reviewsOf = async (workspaceId: string, name: string) =>
      (
        await db
          .select({
            version: extensionBundles.version,
            review: extensionBundles.review,
            reviewedBy: extensionBundles.reviewedBy,
          })
          .from(extensionBundles)
          .where(
            and(
              eq(extensionBundles.workspaceId, workspaceId),
              eq(extensionBundles.name, name),
            ),
          )
      ).sort((a, b) => (a.version ?? 0) - (b.version ?? 0));

    test("approving a version supersedes the older ones awaiting review, and a superseded one can still be approved", async () => {
      const { service } = build();
      const workspaceId = await workspace();
      const owner = await person(workspaceId, "owner");
      const admin = await person(workspaceId, "owner");
      const [v1, v2, v3] = [
        bundleOf(await registerSkill(service, owner, "research", "one\n")),
        bundleOf(await registerSkill(service, owner, "research", "two\n")),
        bundleOf(await registerSkill(service, owner, "research", "three\n")),
      ];
      const v4 = bundleOf(
        await registerSkill(service, owner, "research", "four\n"),
      );
      const adminId = admin.actor?.userId ?? null;
      const review = (bundleId: string, to: "approved" | "rejected") =>
        service.review({ principal: admin, bundleId, review: to });
      // Rejecting supersedes nothing.
      await review(v2.id, "rejected");
      expect((await reviewsOf(workspaceId, "research"))[0]?.review).toBe(
        "pending",
      );

      expect(await review(v3.id, "approved")).toMatchObject({
        bundle: { review: "approved", current: true },
      });
      expect(await reviewsOf(workspaceId, "research")).toEqual([
        { version: 1, review: "superseded", reviewedBy: adminId },
        { version: 2, review: "rejected", reviewedBy: adminId },
        { version: 3, review: "approved", reviewedBy: adminId },
        { version: 4, review: "pending", reviewedBy: null },
      ]);
      const [approval] = (await receiptsOf(workspaceId, "approve_extension"))
        .map((row) => row.result as Record<string, unknown>)
        .filter((result) => result.digest === v3.digest);
      expect(approval).toMatchObject({
        from: "pending",
        review: "approved",
        superseded: [{ id: v1.id, version: 1 }],
      });

      // A superseded version stays reviewable; approving it moves nothing.
      expect(await review(v1.id, "approved")).toMatchObject({
        outcome: "reviewed",
        bundle: { review: "approved", current: false },
      });
      expect(await currentOf(workspaceId, "research")).toEqual([3]);
      const again = (await receiptsOf(workspaceId, "approve_extension"))
        .map((row) => row.result as Record<string, unknown>)
        .filter((result) => result.digest === v1.digest);
      expect(again).toEqual([
        expect.objectContaining({ from: "superseded", review: "approved" }),
      ]);
      expect(again[0]).not.toHaveProperty("superseded");
      expect(v4.review).toBe("pending");
    });

    test("revert takes only an approved version, never a superseded one", async () => {
      const { service, store } = build();
      const workspaceId = await workspace();
      const owner = await person(workspaceId, "owner");
      const admin = await person(workspaceId, "owner");
      const [v1, v2, v3] = [
        bundleOf(await registerSkill(service, owner, "research", "one\n")),
        bundleOf(await registerSkill(service, owner, "research", "two\n")),
        bundleOf(await registerSkill(service, owner, "research", "three\n")),
      ];
      for (const id of [v1.id, v3.id]) {
        await service.review({
          principal: admin,
          bundleId: id,
          review: "approved",
        });
      }
      expect((await reviewsOf(workspaceId, "research"))[1]?.review).toBe(
        "superseded",
      );
      const revert = (bundleId: string) =>
        store.revert({
          receiptId: randomUUID(),
          workspaceId,
          name: "research",
          bundleId,
          seenBundleId: v3.id,
          principal: admin,
        });
      expect(await revert(v2.id)).toEqual({ outcome: "not_approved" });
      expect(await revert(v1.id)).toMatchObject({
        outcome: "reverted",
        from: { version: 3 },
        to: { id: v1.id, version: 1, current: true },
      });
      const [reverted] = await receiptsOf(workspaceId, "revert_extension");
      expect(reverted?.result).not.toHaveProperty("superseded");
      expect((await reviewsOf(workspaceId, "research"))[1]?.review).toBe(
        "superseded",
      );
    });

    test("a revert supersedes a version still awaiting review below the one it makes current", async () => {
      const { service, store } = build();
      const workspaceId = await workspace();
      const owner = await person(workspaceId, "owner");
      const admin = await person(workspaceId, "owner");
      const [v1, v2, v3] = [
        bundleOf(await registerSkill(service, owner, "research", "one\n")),
        bundleOf(await registerSkill(service, owner, "research", "two\n")),
        bundleOf(await registerSkill(service, owner, "research", "three\n")),
      ];
      for (const id of [v2.id, v3.id]) {
        await service.review({
          principal: admin,
          bundleId: id,
          review: "approved",
        });
      }
      // What a replica from before superseding leaves: v1 still pending.
      await db
        .update(extensionBundles)
        .set({ review: "pending", reviewedBy: null, reviewedAt: null })
        .where(eq(extensionBundles.id, v1.id));
      expect(
        await store.revert({
          receiptId: randomUUID(),
          workspaceId,
          name: "research",
          bundleId: v2.id,
          seenBundleId: v3.id,
          principal: admin,
        }),
      ).toMatchObject({ outcome: "reverted", to: { id: v2.id, version: 2 } });
      expect((await reviewsOf(workspaceId, "research"))[0]).toEqual({
        version: 1,
        review: "superseded",
        reviewedBy: admin.actor?.userId ?? null,
      });
      const [reverted] = await receiptsOf(workspaceId, "revert_extension");
      expect(reverted?.result).toMatchObject({
        superseded: [{ id: v1.id, version: 1 }],
      });
    });

    test("a following attachment lists the current version, or none while there is none; detach takes it back", async () => {
      const { service, store } = build();
      const workspaceId = await workspace();
      const owner = await person(workspaceId, "owner");
      const admin = await person(workspaceId, "owner");
      const pending = bundleOf(await registerSkill(service, owner, "research"));
      const follow = (
        kind: "attach" | "detach",
        mode: "required" | "forbidden" = "required",
      ) =>
        store.recordAttachment({
          receiptId: randomUUID(),
          workspaceId,
          bundleId: pending.id,
          follow: true,
          scope: "workspace",
          ...(kind === "attach" ? { mode } : {}),
          kind,
          principal: admin,
        });
      expect((await follow("attach")).outcome).toBe("recorded");
      expect(await store.listAttachments({ workspaceId })).toEqual([
        {
          scope: "workspace",
          mode: "required",
          name: "research",
          follows: true,
          bundle: null,
          availability: "ok",
          ofRepository: false,
          pinnedBeforeApproval: false,
        },
      ]);
      await service.review({
        principal: admin,
        bundleId: pending.id,
        review: "approved",
      });
      const listed = await store.listAttachments({ workspaceId });
      expect(listed).toMatchObject([
        { follows: true, bundle: { id: pending.id, current: true } },
      ]);
      const v2 = bundleOf(
        await registerSkill(service, owner, "research", "two\n"),
      );
      await service.review({
        principal: admin,
        bundleId: v2.id,
        review: "approved",
      });
      expect(
        (await store.listAttachments({ workspaceId }))[0]?.bundle?.id,
      ).toBe(v2.id);
      expect(
        await store.archive({
          receiptId: randomUUID(),
          workspaceId,
          bundleId: pending.id,
          principal: admin,
        }),
      ).toMatchObject({ outcome: "archived" });

      const [attached] = await receiptsOf(workspaceId, "attach_extension");
      expect(attached?.targetRef).toMatchObject({
        resource: { kind: "skill", id: "research" },
      });
      expect((await follow("detach")).outcome).toBe("recorded");
      expect(await store.listAttachments({ workspaceId })).toEqual([]);
      expect((await follow("detach")).outcome).toBe("not_attached");
      const row = {
        workspaceId,
        scope: "workspace",
        name: "research",
        createdBy: admin.actor?.userId ?? "",
      };
      expect(
        await refusal(
          db.insert(schema.extensionAttachments).values({
            ...row,
            id: randomUUID(),
            follows: true,
            mode: "forbidden",
          }),
        ),
      ).toBe("extension_attachments_follows_check");
      expect(
        await refusal(
          db.insert(schema.extensionAttachments).values({
            ...row,
            id: randomUUID(),
            follows: false,
            mode: "required",
          }),
        ),
      ).toBe("extension_attachments_follows_check");
    });

    test("the table keeps one current version per name, and only an approved, unarchived one", async () => {
      const { service } = build();
      const workspaceId = await workspace();
      const owner = await person(workspaceId, "owner");
      const v1 = bundleOf(await registerSkill(service, owner, "research"));
      const v2 = bundleOf(
        await registerSkill(service, owner, "research", "two\n"),
      );
      expect(
        await refusal(
          db
            .update(extensionBundles)
            .set({ current: true })
            .where(eq(extensionBundles.id, v1.id)),
        ),
      ).toBe("extension_bundles_current_check");
      await approve(v1, v2);
      await db
        .update(extensionBundles)
        .set({ current: true })
        .where(eq(extensionBundles.id, v1.id));
      expect(
        await refusal(
          db
            .update(extensionBundles)
            .set({ current: true })
            .where(eq(extensionBundles.id, v2.id)),
        ),
      ).toBe("extension_bundles_workspace_name_current_idx");
    });
  });
});
