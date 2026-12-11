import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { hashWorkerToken } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { and, eq } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { ENV_START_RETENTION_MS } from "./access-control/env-variables.ts";
import { createPostgresWorkerUnitOfWork } from "./index.ts";
import * as schema from "./schema.ts";
import {
  agentReleases,
  agentVersions,
  attempts,
  envVariableGrants,
  envVariables,
  extensionBundles,
  receipts,
  sessions,
  turns,
  workspaces,
} from "./schema.ts";
import {
  purgeExpiredEnvStart,
  UNREADABLE_ENV_START,
} from "./sessions/env-start-purge.ts";
import { createPostgresSessionUnitOfWork } from "./sessions/postgres-unit-of-work.ts";
import { fixtureAgent } from "./testing/fixture-agent.ts";
import { fixtureTeam } from "./testing/fixture-team.ts";
import { launchSession } from "./testing/launches.ts";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
  TEST_MODEL,
  testClaimCatalog,
} from "./testing/spec-pins.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

const LIMITS = { queuedInputLimitPerSession: 1_000, storageLimitBytes: 1e15 };

async function refusal(query: PromiseLike<unknown>): Promise<string> {
  try {
    await query;
  } catch (error) {
    const cause = (error as { cause?: { constraint?: string } }).cause;
    return cause?.constraint ?? String(error);
  }
  return "accepted";
}

integration("user variables on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "env_variables_it" });
    pool = new Pool({ connectionString: database.url, max: 8 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  const inputs = () => createPostgresSessionUnitOfWork(db);

  async function workspace() {
    const workspaceId = randomUUID();
    const slug = `ws-${workspaceId.slice(0, 8)}`;
    await db.insert(workspaces).values({ id: workspaceId, slug, name: slug });
    return workspaceId;
  }

  async function agentOn(workspaceId: string) {
    const agentId = randomUUID();
    await fixtureAgent(db, {
      id: agentId,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: `a-${agentId.slice(0, 8)}`,
      name: "agent",
    });
    const versionId = randomUUID();
    await db.insert(agentVersions).values({
      id: versionId,
      agentId,
      versionNo: 1,
      card: {
        role: "r",
        instructions: "i",
        model: "m",
        capabilities: { tools: null, mcp: [], forbidden: [] },
      },
      contentSha256: "0".repeat(64),
    });
    const releaseId = `rel-${randomUUID()}`;
    await db.insert(agentReleases).values({
      id: releaseId,
      agentId,
      versionId,
      cardSha256: "0".repeat(64),
      connectionId: TEST_CONNECTION_ID,
      ...releaseSpecColumns(),
      runtimeConfigSnapshot: {},
      effectiveTools: { tools: [], mcp: [] },
      policyPins: {
        tools: { default: { builtin: "allow", mcp: "ask" }, per_tool: {} },
      },
    });
    return { agentId, releaseId };
  }

  // Rows as the retired variable API left them: nothing writes them now.
  async function saved(
    workspaceId: string,
    agentId: string | null,
    name: string,
    value: string,
  ) {
    const [row] = await db
      .insert(envVariables)
      .values({
        id: randomUUID(),
        workspaceId,
        agentId,
        name,
        kind: "plain",
        value,
      })
      .returning({ id: envVariables.id, version: envVariables.version });
    if (!row) throw new Error("no variable");
    return row;
  }

  async function accepted(workspaceId: string, releaseId: string) {
    const result = await inputs().acceptInputAtomic({
      // No person: a session's actor must be a live member.
      principal: { ownerId: workspaceId },
      idempotencyKey: randomUUID(),
      payloadHash: "h",
      model: TEST_MODEL,
      repository: "none",
      agentReleaseId: releaseId,
      message: "go",
      limits: LIMITS,
    });
    if (result.outcome !== "accepted") throw new Error(result.outcome);
    return result.response.session_id;
  }

  // What an accept of an earlier release copied: no accept writes one now.
  const copyOf = (
    name: string,
    value: string,
    capturedAt = new Date().toISOString(),
  ) => ({
    entries: [{ name, scope: "agent", kind: "plain", version: 1, value }],
    skipped: [],
    captured_at: capturedAt,
  });

  /** A session accepted now, holding what an earlier release left on its row. */
  async function holding(
    workspaceId: string,
    releaseId: string,
    envStart: unknown,
  ) {
    const sessionId = await accepted(workspaceId, releaseId);
    await db
      .update(sessions)
      .set({ envStart })
      .where(eq(sessions.id, sessionId));
    return sessionId;
  }

  const expiredAt = () =>
    new Date(Date.now() - ENV_START_RETENTION_MS - 60_000).toISOString();

  const envStartOf = async (sessionId: string) =>
    (
      await db
        .select({ envStart: sessions.envStart })
        .from(sessions)
        .where(eq(sessions.id, sessionId))
    )[0]?.envStart;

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

  describe("the tables", () => {
    test("each rule the design states is a constraint, not only a service check", async () => {
      const workspaceId = await workspace();
      const { agentId } = await agentOn(workspaceId);
      const row = (over: Partial<typeof envVariables.$inferInsert>) =>
        db.insert(envVariables).values({
          id: randomUUID(),
          workspaceId,
          name: `N_${randomUUID().slice(0, 8).toUpperCase().replace(/-/g, "")}`,
          kind: "plain",
          value: "v",
          ...over,
        });

      expect(await refusal(row({ name: "lower_case" }))).toBe(
        "env_variables_name_check",
      );
      expect(await refusal(row({ name: `A${"B".repeat(64)}` }))).toBe(
        "env_variables_name_check",
      );
      expect(await refusal(row({ kind: "other" }))).toBe(
        "env_variables_kind_check",
      );
      // A secret never keeps its value here; a plain variable always does.
      expect(
        await refusal(row({ kind: "secret", value: "twelve-chars-or-more" })),
      ).toBe("env_variables_value_check");
      expect(await refusal(row({ kind: "plain", value: null }))).toBe(
        "env_variables_value_check",
      );
      expect(await refusal(row({ value: "x".repeat(48 * 1024 + 1) }))).toBe(
        "env_variables_value_check",
      );
      expect(await refusal(row({ value: "x".repeat(48 * 1024) }))).toBe(
        "accepted",
      );
      expect(await refusal(row({ engineDelivery: true }))).toBe(
        "env_variables_engine_delivery_check",
      );
      expect(
        await refusal(row({ kind: "secret", value: null, grantAll: true })),
      ).toBe("env_variables_grant_all_check");
      expect(await refusal(row({ agentId, grantAll: true }))).toBe(
        "env_variables_grant_all_check",
      );
      expect(
        await refusal(
          row({ kind: "secret", value: null, allowAutomation: true }),
        ),
      ).toBe("env_variables_allow_automation_check");
      // The agent must belong to the workspace.
      expect(await refusal(row({ agentId: randomUUID() }))).toBe(
        "env_variables_agent_fk",
      );
    });

    test("a name is unique per scope, and a workspace and an agent may share it", async () => {
      const workspaceId = await workspace();
      const { agentId } = await agentOn(workspaceId);
      await saved(workspaceId, null, "SHARED", "ws");
      await saved(workspaceId, agentId, "SHARED", "agent");
      const again = await refusal(
        db.insert(envVariables).values({
          id: randomUUID(),
          workspaceId,
          name: "SHARED",
          kind: "plain",
          value: "dup",
        }),
      );
      expect(again).toBe("env_variables_workspace_name_uniq");
    });

    test("a grant cannot name another workspace's agent, and goes with its variable", async () => {
      const workspaceId = await workspace();
      const other = await workspace();
      const { agentId } = await agentOn(workspaceId);
      const { agentId: foreign } = await agentOn(other);
      await saved(workspaceId, null, "GRANTED", "v");
      const [variable] = await db
        .select()
        .from(envVariables)
        .where(eq(envVariables.workspaceId, workspaceId));
      if (!variable) throw new Error("no variable");
      expect(
        await refusal(
          db.insert(envVariableGrants).values({
            workspaceId,
            variableId: variable.id,
            agentId: foreign,
          }),
        ),
      ).toBe("env_variable_grants_agent_fk");
      await db.insert(envVariableGrants).values({
        workspaceId,
        variableId: variable.id,
        agentId,
      });
      await db.delete(envVariables).where(eq(envVariables.id, variable.id));
      expect(
        await db
          .select()
          .from(envVariableGrants)
          .where(eq(envVariableGrants.variableId, variable.id)),
      ).toEqual([]);
    });
  });

  describe("a session's variables at accept", () => {
    test("an agent that still has variables is accepted with no copy of them and no receipt of one", async () => {
      const workspaceId = await workspace();
      const { agentId, releaseId } = await agentOn(workspaceId);
      await saved(workspaceId, agentId, "OWN_ONE", "own");
      await db.insert(envVariables).values({
        id: randomUUID(),
        workspaceId,
        name: "FOR_EVERY_AGENT",
        kind: "plain",
        value: "shared",
        grantAll: true,
      });
      const sessionId = await accepted(workspaceId, releaseId);
      expect(await envStartOf(sessionId)).toBeNull();
      for (const operation of ["resolve_session_env", "reject_session_env"]) {
        expect(await receiptsOf(workspaceId, operation)).toEqual([]);
      }
    });
  });

  describe("when a session closes", () => {
    test("the copied values go with it and the names and versions stay", async () => {
      const workspaceId = await workspace();
      const { releaseId } = await agentOn(workspaceId);
      const sessionId = await holding(
        workspaceId,
        releaseId,
        copyOf("CLOSE_ME", "private"),
      );

      // Paused keeps its copy: the session may resume.
      await db
        .update(sessions)
        .set({ admissionState: "paused" })
        .where(eq(sessions.id, sessionId));
      expect(await envStartOf(sessionId)).toMatchObject({
        entries: [{ name: "CLOSE_ME", value: "private" }],
      });

      await db
        .update(sessions)
        .set({ admissionState: "closed" })
        .where(eq(sessions.id, sessionId));
      expect(await envStartOf(sessionId)).toEqual({
        entries: [
          {
            name: "CLOSE_ME",
            scope: "agent",
            kind: "plain",
            version: 1,
          },
        ],
        skipped: [],
        captured_at: expect.any(String),
      });
    });

    test("a session without a snapshot closes as before", async () => {
      const workspaceId = await workspace();
      const { releaseId } = await agentOn(workspaceId);
      const sessionId = await accepted(workspaceId, releaseId);
      await db
        .update(sessions)
        .set({ admissionState: "closed" })
        .where(eq(sessions.id, sessionId));
      expect(await envStartOf(sessionId)).toBeNull();
    });
  });

  describe("the claim", () => {
    type Launch = Awaited<ReturnType<typeof launchSession>>;
    // A given launch is a worker retrying the claim it already made.
    async function claim(
      sessionId: string,
      again?: Launch,
      qualifiedExtensionNames = true,
    ) {
      const launch = again ?? (await launchSession(db, { sessionId }));
      return createPostgresWorkerUnitOfWork(db).claimAtomic({
        ...(qualifiedExtensionNames
          ? { qualifiedExtensionNames: true as const }
          : {}),
        settingsGeneration: Number.MAX_SAFE_INTEGER,
        unsettledRepositoryIds: new Set(),
        unsettledConnectionIds: new Set(),
        runnable: testClaimCatalog(),
        budget: { costUsd: 1_000, tokens: null },
        nonceHash: hashWorkerToken(launch.nonce),
        executionId: launch.executionId,
        executionGeneration: launch.generation,
        attemptId: `att_${randomUUID()}`,
        credentialHash: hashWorkerToken(`tok-${randomUUID()}`),
        credentialTtlMs: 60_000,
        egress: {
          providerHash: hashWorkerToken(`wep-${randomUUID()}`),
          repositoryHash: hashWorkerToken(`wer-${randomUUID()}`),
          objectStoreHash: hashWorkerToken(`weo-${randomUUID()}`),
          bindingsOf: () => ({
            provider: "provider",
            repository: "repository",
            object_store: "sessions/s/",
          }),
        },
        leaseTtlMs: 60_000,
        now: new Date(),
      });
    }

    describe("a pinned repository skill's <source>:<name>", () => {
      const pin = (name: string) => ({
        bundle_id: randomUUID(),
        name,
        digest: randomUUID().replaceAll("-", "").repeat(2),
        scope: "agent" as const,
      });
      async function pinned(names: string[]): Promise<string> {
        const workspaceId = await workspace();
        const { releaseId } = await agentOn(workspaceId);
        const sessionId = await accepted(workspaceId, releaseId);
        const pins = names.map(pin);
        // The claim reads the version rows a session pins.
        await db.insert(extensionBundles).values(
          pins.map((p) => ({
            id: p.bundle_id,
            workspaceId,
            name: p.name,
            digest: p.digest,
            label: p.name,
            source: "github",
            sizeBytes: 1,
            manifest: { schema: 1, slug: p.name.split(":")[0], skills: [] },
            git: {
              repository_id: 1,
              path: "x",
              ref: "main",
              commit: "a".repeat(40),
              trigger: { kind: "manual", user_id: null },
            },
          })),
        );
        await db
          .update(sessions)
          .set({ extensions: pins })
          .where(eq(sessions.id, sessionId));
        return sessionId;
      }
      const rowOf = (sessionId: string) =>
        db.select().from(sessions).where(eq(sessions.id, sessionId));

      test("a worker that did not announce qualified_extension_names is told to wait and nothing is written; one that did claims it", async () => {
        const sessionId = await pinned(["skills:pdf", "notes"]);
        const launch = await launchSession(db, { sessionId });
        const before = await rowOf(sessionId);
        expect((await claim(sessionId, launch, false)).outcome).toBe(
          "qualified_extension_names_unsupported",
        );
        const after = await rowOf(sessionId);
        expect(after).toEqual(before);
        expect(after[0]?.podId).toBeNull();
        const claimed = await claim(sessionId, launch);
        expect(claimed.outcome).toBe("claimed");
        if (claimed.outcome === "claimed") {
          expect(claimed.binding.extensions?.map((e) => e.name)).toEqual([
            "skills:pdf",
            "notes",
          ]);
        }
      }, 60_000);

      test("a session that pinned only bare names, as before the rename, is claimed by either worker", async () => {
        for (const qualified of [false, true]) {
          const sessionId = await pinned(["pdf"]);
          const claimed = await claim(sessionId, undefined, qualified);
          expect(claimed.outcome).toBe("claimed");
        }
      }, 60_000);

      test("a retry by a worker without it is refused the same way, before anything rotates", async () => {
        const sessionId = await pinned(["skills:pdf"]);
        const launch = await launchSession(db, { sessionId });
        expect((await claim(sessionId, launch)).outcome).toBe("claimed");
        const before = await rowOf(sessionId);
        expect((await claim(sessionId, launch, false)).outcome).toBe(
          "qualified_extension_names_unsupported",
        );
        expect(await rowOf(sessionId)).toEqual(before);
        expect((await claim(sessionId, launch)).outcome).toBe("replayed");
      }, 60_000);
    });

    test("a session with no snapshot claims as before", async () => {
      const workspaceId = await workspace();
      const { releaseId } = await agentOn(workspaceId);
      const sessionId = await accepted(workspaceId, releaseId);
      expect((await claim(sessionId)).outcome).toBe("claimed");
    });

    // A row an earlier release wrote still holds a copy. The claim neither
    // reads nor judges it: what that release refused binds like the rest.
    test.each([
      ["values", () => copyOf("CARRIED_ONE", "carried")],
      [
        "a name the platform sets itself",
        () => copyOf("NODE_OPTIONS", "carried"),
      ],
      [
        "a copy older than the retention",
        () => copyOf("OLD_ONE", "carried", expiredAt()),
      ],
      [
        "a secret that kept a value",
        () => ({
          entries: [{ name: "A_ONE", kind: "secret", value: "carried" }],
        }),
      ],
      ["what the purge leaves", () => UNREADABLE_ENV_START],
      ["a scalar", () => "carried"],
    ])(
      "a session whose env_start holds %s is claimed, and claimed again, with no env and no refusal written",
      async (_what, envStart) => {
        const workspaceId = await workspace();
        const { releaseId } = await agentOn(workspaceId);
        const held = envStart();
        const sessionId = await holding(workspaceId, releaseId, held);
        const launch = await launchSession(db, { sessionId });

        const first = await claim(sessionId, launch);
        const again = await claim(sessionId, launch);
        expect([first.outcome, again.outcome]).toEqual(["claimed", "replayed"]);
        for (const result of [first, again]) {
          expect("binding" in result && "env" in result.binding).toBe(false);
          expect(JSON.stringify(result)).not.toContain("carried");
        }

        expect(await envStartOf(sessionId)).toEqual(held);
        const [row] = await db
          .select({ status: sessions.status })
          .from(sessions)
          .where(eq(sessions.id, sessionId));
        expect(row?.status).not.toBe("failed");
        const turnRows = await db
          .select({ status: turns.status })
          .from(turns)
          .where(eq(turns.sessionId, sessionId));
        expect(turnRows.map((turn) => turn.status)).not.toContain("failed");
        const attemptRows = await db
          .select({ state: attempts.state })
          .from(attempts)
          .where(eq(attempts.sessionId, sessionId));
        expect(attemptRows).toHaveLength(1);
        expect(attemptRows[0]?.state).not.toBe("exited");
        expect(await receiptsOf(workspaceId, "reject_session_env")).toEqual([]);
      },
      60_000,
    );
  });

  describe("retention", () => {
    // env_start_without_values gives NULL for these, and NULL on an open
    // session would read as "took no variable".
    test.each([
      ["no entries", { skipped: [], value: "kept-by-mistake" }],
      ["entries that are not objects", { entries: ["kept-by-mistake"] }],
      ["a scalar", "kept-by-mistake"],
    ])(
      "the purge leaves an unreadable snapshot marked, once: %s",
      async (_why, shape) => {
        const workspaceId = await workspace();
        const { releaseId } = await agentOn(workspaceId);
        const sessionId = await holding(workspaceId, releaseId, shape);

        await purgeExpiredEnvStart(db, { limit: 100_000, dryRun: false });
        expect(await envStartOf(sessionId)).toEqual(UNREADABLE_ENV_START);
        // The purge is done with it.
        await purgeExpiredEnvStart(db, { limit: 100_000, dryRun: false });
        expect(await envStartOf(sessionId)).toEqual(UNREADABLE_ENV_START);
        expect(
          await purgeExpiredEnvStart(db, { limit: 100_000, dryRun: true }),
        ).toBe(0);
      },
    );

    test("a malformed snapshot neither blocks a close nor keeps a value past it", async () => {
      const workspaceId = await workspace();
      const { releaseId } = await agentOn(workspaceId);
      const shapes = [
        { entries: ["bad"] },
        { entries: { value: "kept-by-mistake" } },
        "scalar",
      ];
      for (const shape of shapes) {
        const sessionId = await holding(workspaceId, releaseId, shape);
        await db
          .update(sessions)
          .set({ admissionState: "closed" })
          .where(eq(sessions.id, sessionId));
        expect(await envStartOf(sessionId)).toBeNull();
      }
    });

    test("the purge drops the values of an expired open session and leaves the rest", async () => {
      const workspaceId = await workspace();
      const { releaseId } = await agentOn(workspaceId);
      const expired = await holding(
        workspaceId,
        releaseId,
        copyOf("PURGE_ME", "private", expiredAt()),
      );
      const fresh = await holding(
        workspaceId,
        releaseId,
        copyOf("PURGE_ME", "private"),
      );

      // Other tests of this database leave expired sessions too, so the count
      // is not asserted, only what happened to these two.
      expect(
        await purgeExpiredEnvStart(db, { limit: 100, dryRun: false }),
      ).toBeGreaterThan(0);
      expect(await envStartOf(expired)).toMatchObject({
        entries: [{ name: "PURGE_ME" }],
      });
      expect(JSON.stringify(await envStartOf(expired))).not.toContain(
        "private",
      );
      expect(await envStartOf(fresh)).toMatchObject({
        entries: [{ name: "PURGE_ME", value: "private" }],
      });
      // Nothing left to do on a second pass.
      expect(await purgeExpiredEnvStart(db, { limit: 10, dryRun: false })).toBe(
        0,
      );
    });

    test("a dry run counts what the purge would drop and writes nothing", async () => {
      const workspaceId = await workspace();
      const { releaseId } = await agentOn(workspaceId);
      const expired = await holding(
        workspaceId,
        releaseId,
        copyOf("PURGE_DRY", "private-dry", expiredAt()),
      );
      const before = await envStartOf(expired);

      // Other tests of this database leave expired sessions too, so the count
      // has no exact value. A large limit keeps this session inside it.
      const counted = await purgeExpiredEnvStart(db, {
        limit: 100_000,
        dryRun: true,
      });
      expect(counted).toBeGreaterThan(0);
      expect(await envStartOf(expired)).toEqual(before);
      expect(
        await purgeExpiredEnvStart(db, { limit: 100_000, dryRun: false }),
      ).toBe(counted);
      expect(JSON.stringify(await envStartOf(expired))).not.toContain(
        "private-dry",
      );
    });

    test("the purge takes at most its limit and passes over a row another transaction holds", async () => {
      const workspaceId = await workspace();
      const { releaseId } = await agentOn(workspaceId);
      const old = () =>
        holding(
          workspaceId,
          releaseId,
          copyOf("PURGE_HELD", "private-held", expiredAt()),
        );
      const held = await old();
      const free = [await old(), await old()];
      const storedText = async (id: string) =>
        JSON.stringify(await envStartOf(id));

      const holder = await pool.connect();
      try {
        await holder.query("BEGIN");
        await holder.query("SELECT id FROM sessions WHERE id = $1 FOR UPDATE", [
          held,
        ]);
        // Two are free to take; one call takes one.
        expect(
          await purgeExpiredEnvStart(db, { limit: 1, dryRun: false }),
        ).toBe(1);
        // The next takes the other and does not wait for the held row.
        expect(
          await purgeExpiredEnvStart(db, { limit: 100_000, dryRun: false }),
        ).toBe(1);
        expect(await storedText(held)).toContain("private-held");
        for (const id of free) {
          expect(await storedText(id)).not.toContain("private-held");
        }
      } finally {
        await holder.query("ROLLBACK");
        holder.release();
      }
      expect(
        await purgeExpiredEnvStart(db, { limit: 100_000, dryRun: false }),
      ).toBe(1);
      expect(await storedText(held)).not.toContain("private-held");
    });

    test("a stamp that is not a date neither stops the purge nor keeps its value", async () => {
      const workspaceId = await workspace();
      const { releaseId } = await agentOn(workspaceId);
      const bad = await holding(
        workspaceId,
        releaseId,
        copyOf("PURGE_BAD", "private-bad", "2026-99-99T00:00:00Z"),
      );
      const old = await holding(
        workspaceId,
        releaseId,
        copyOf("PURGE_OLD", "private-old", expiredAt()),
      );

      await purgeExpiredEnvStart(db, { limit: 100, dryRun: false });
      expect(JSON.stringify(await envStartOf(bad))).not.toContain(
        "private-bad",
      );
      expect(JSON.stringify(await envStartOf(old))).not.toContain(
        "private-old",
      );
    });
  });
});
