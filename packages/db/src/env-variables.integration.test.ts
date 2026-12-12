import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { callerFor, hashWorkerToken } from "@werft-ai/platform";
import { userPrincipal } from "@werft-ai/testkit/callers";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { and, eq, isNull, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import {
  createPostgresEnvVariableStore,
  ENV_START_RETENTION_MS,
} from "./access-control/env-variables.ts";
import { createPostgresWorkerUnitOfWork } from "./index.ts";
import * as schema from "./schema.ts";
import {
  agentReleases,
  agentVersions,
  attempts,
  envVariableGrants,
  envVariables,
  executions,
  extensionBundles,
  queueMessages,
  receipts,
  sessions,
  turns,
  users,
  workerLaunches,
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

  async function grant(
    workspaceId: string,
    name: string,
    agentIds: string[],
    grantAll = false,
  ) {
    const [row] = await db
      .select({ id: envVariables.id })
      .from(envVariables)
      .where(
        and(
          eq(envVariables.workspaceId, workspaceId),
          eq(envVariables.name, name),
          isNull(envVariables.agentId),
          isNull(envVariables.deletedAt),
        ),
      );
    if (!row) throw new Error("no variable");
    if (agentIds.length > 0) {
      await db.insert(envVariableGrants).values(
        agentIds.map((agentId) => ({
          workspaceId,
          variableId: row.id,
          agentId,
        })),
      );
    }
    if (grantAll) {
      await db
        .update(envVariables)
        .set({ grantAll: true })
        .where(eq(envVariables.id, row.id));
    }
  }

  async function accept(
    workspaceId: string,
    releaseId: string,
    envNames: string[] | undefined,
    idempotencyKey: string = randomUUID(),
  ) {
    return inputs().acceptInputAtomic({
      // No person: a session's actor must be a live member.
      principal: { ownerId: workspaceId },
      idempotencyKey,
      payloadHash: "h",
      model: TEST_MODEL,
      repository: "none",
      agentReleaseId: releaseId,
      ...(envNames === undefined ? {} : { envNames }),
      message: "go",
      limits: LIMITS,
    });
  }

  async function accepted(
    workspaceId: string,
    releaseId: string,
    envNames: string[] | undefined,
  ) {
    const result = await accept(workspaceId, releaseId, envNames);
    if (result.outcome !== "accepted") throw new Error(result.outcome);
    return result.response.session_id;
  }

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
    test("a session whose card declares nothing is accepted as before", async () => {
      const workspaceId = await workspace();
      const { releaseId } = await agentOn(workspaceId);
      await saved(workspaceId, null, "UNUSED_ONE", "v");
      const none = await accepted(workspaceId, releaseId, undefined);
      const empty = await accepted(workspaceId, releaseId, []);
      expect(await envStartOf(none)).toBeNull();
      expect(await envStartOf(empty)).toBeNull();
      expect(await receiptsOf(workspaceId, "resolve_session_env")).toEqual([]);
    });

    test("the agent's own value wins; a workspace value needs a grant", async () => {
      const workspaceId = await workspace();
      const { agentId, releaseId } = await agentOn(workspaceId);
      await saved(workspaceId, null, "BOTH_SET", "workspace");
      const own = await saved(workspaceId, agentId, "BOTH_SET", "agent");
      const wsOnly = await saved(workspaceId, null, "WS_ONLY", "from-ws");
      await grant(workspaceId, "WS_ONLY", [agentId]);
      await grant(workspaceId, "BOTH_SET", [agentId]);

      const sessionId = await accepted(workspaceId, releaseId, [
        "WS_ONLY",
        "BOTH_SET",
      ]);
      expect(await envStartOf(sessionId)).toEqual({
        entries: [
          {
            name: "BOTH_SET",
            scope: "agent",
            kind: "plain",
            version: own.version,
            value: "agent",
          },
          {
            name: "WS_ONLY",
            scope: "workspace",
            kind: "plain",
            version: wsOnly.version,
            value: "from-ws",
          },
        ],
        skipped: [],
        captured_at: expect.any(String),
      });

      const [receipt] = await receiptsOf(workspaceId, "resolve_session_env");
      expect(receipt?.result).toEqual({
        entries: [
          {
            name: "BOTH_SET",
            scope: "agent",
            kind: "plain",
            version: own.version,
          },
          {
            name: "WS_ONLY",
            scope: "workspace",
            kind: "plain",
            version: wsOnly.version,
          },
        ],
        skipped: [],
      });
      expect(JSON.stringify(receipt)).not.toContain("from-ws");
    });

    test("a workspace value no grant reaches is refused, and grant_all reaches every agent", async () => {
      const workspaceId = await workspace();
      const { releaseId } = await agentOn(workspaceId);
      await saved(workspaceId, null, "NOT_GRANTED", "v");
      expect(
        await accept(workspaceId, releaseId, ["NOT_GRANTED"]),
      ).toMatchObject({ outcome: "variables_refused", reason: "not_granted" });

      await grant(workspaceId, "NOT_GRANTED", [], true);
      expect(
        await accept(workspaceId, releaseId, ["NOT_GRANTED"]),
      ).toMatchObject({ outcome: "accepted" });
    });

    test("a refusal creates no session and writes one receipt that names no variable", async () => {
      const workspaceId = await workspace();
      const { agentId, releaseId } = await agentOn(workspaceId);
      const result = await accept(workspaceId, releaseId, [
        "NO_VALUE_ANYWHERE",
      ]);
      expect(result).toMatchObject({
        outcome: "variables_refused",
        reason: "unresolved",
      });
      expect(
        await db
          .select({ id: sessions.id })
          .from(sessions)
          .where(eq(sessions.ownerId, workspaceId)),
      ).toEqual([]);
      const rejected = await receiptsOf(workspaceId, "reject_session_env");
      expect(rejected).toHaveLength(1);
      expect(rejected[0]).toMatchObject({
        status: "failed",
        result: {
          reason: "unresolved",
          agent_id: agentId,
          release_id: releaseId,
        },
      });
      expect(JSON.stringify(rejected[0])).not.toContain("NO_VALUE_ANYWHERE");
    });

    test("a reserved name and an over-large total are refused", async () => {
      const workspaceId = await workspace();
      const { agentId, releaseId } = await agentOn(workspaceId);
      expect(await accept(workspaceId, releaseId, ["PATH"])).toMatchObject({
        outcome: "variables_refused",
        reason: "reserved_name",
      });
      // Three 48 KB values are 144 KB, over the session's 128 KB.
      for (const name of ["BIG_ONE", "BIG_TWO", "BIG_THREE"]) {
        await saved(workspaceId, agentId, name, "x".repeat(48 * 1024));
      }
      expect(
        await accept(workspaceId, releaseId, [
          "BIG_ONE",
          "BIG_TWO",
          "BIG_THREE",
        ]),
      ).toMatchObject({ outcome: "variables_refused", reason: "too_large" });
      expect(
        await accept(workspaceId, releaseId, ["BIG_ONE", "BIG_TWO"]),
      ).toMatchObject({ outcome: "accepted" });
    });

    test("an idempotent replay returns the stored session after the variable was deleted", async () => {
      const workspaceId = await workspace();
      const { agentId, releaseId } = await agentOn(workspaceId);
      const created = await saved(workspaceId, agentId, "GONE_SOON", "kept");
      const key = randomUUID();
      const first = await accept(workspaceId, releaseId, ["GONE_SOON"], key);
      if (first.outcome !== "accepted") throw new Error(first.outcome);
      await db
        .update(envVariables)
        .set({ value: null, deletedAt: new Date(), deletedBy: randomUUID() })
        .where(eq(envVariables.id, created.id));
      const replay = await accept(workspaceId, releaseId, ["GONE_SOON"], key);
      expect(replay).toEqual({ outcome: "replayed", response: first.response });
      // The copy outlived the original.
      expect(await envStartOf(first.response.session_id)).toMatchObject({
        entries: [{ name: "GONE_SOON", value: "kept" }],
      });
      // A new key meets the missing variable.
      expect(await accept(workspaceId, releaseId, ["GONE_SOON"])).toMatchObject(
        { outcome: "variables_refused" },
      );
    });

    test("editing a value does not change what a running session took", async () => {
      const workspaceId = await workspace();
      const { agentId, releaseId } = await agentOn(workspaceId);
      const created = await saved(workspaceId, agentId, "EDITED_ONE", "old");
      const sessionId = await accepted(workspaceId, releaseId, ["EDITED_ONE"]);
      await db
        .update(envVariables)
        .set({
          value: "new",
          version: sql<number>`nextval('env_variable_versions_seq')`,
        })
        .where(eq(envVariables.id, created.id));
      expect(await envStartOf(sessionId)).toMatchObject({
        entries: [{ name: "EDITED_ONE", value: "old" }],
      });
      const next = await accepted(workspaceId, releaseId, ["EDITED_ONE"]);
      expect(await envStartOf(next)).toMatchObject({
        entries: [{ name: "EDITED_ONE", value: "new" }],
      });
    });

    test("a secret enters the snapshot as a name and a version, never a value", async () => {
      const workspaceId = await workspace();
      const { agentId, releaseId } = await agentOn(workspaceId);
      const id = randomUUID();
      await db.insert(envVariables).values({
        id,
        workspaceId,
        agentId,
        name: "SECRET_ONE",
        kind: "secret",
        value: null,
        engineDelivery: true,
      });
      const sessionId = await accepted(workspaceId, releaseId, ["SECRET_ONE"]);
      const start = (await envStartOf(sessionId)) as {
        entries: { name: string; kind: string; value?: string }[];
      };
      expect(start.entries).toHaveLength(1);
      expect(start.entries[0]).toMatchObject({
        name: "SECRET_ONE",
        kind: "secret",
      });
      expect(start.entries[0]).not.toHaveProperty("value");
      // Without the delivery mark it is stored and goes nowhere.
      await db
        .update(envVariables)
        .set({ engineDelivery: false })
        .where(eq(envVariables.id, id));
      expect(
        await accept(workspaceId, releaseId, ["SECRET_ONE"]),
      ).toMatchObject({ outcome: "variables_refused", reason: "unresolved" });
    });
  });

  describe("deleting a variable, the one thing left to do with one", () => {
    const store = () => createPostgresEnvVariableStore(db);

    async function admin(workspaceId: string) {
      const userId = randomUUID();
      await db.insert(users).values({
        id: userId,
        email: `${userId}@example.invalid`,
        passwordHash: "argon2id$placeholder",
        displayName: "admin",
      });
      return callerFor(
        userPrincipal(userId, workspaceId, "admin"),
        { kind: "web" },
        randomUUID(),
      );
    }

    test("the value is cleared, a receipt names the variable and no value, and the count says who still holds it", async () => {
      const workspaceId = await workspace();
      const { agentId, releaseId } = await agentOn(workspaceId);
      const created = await saved(workspaceId, agentId, "LEAKED_ONE", "leaked");
      const holder = await accepted(workspaceId, releaseId, ["LEAKED_ONE"]);
      const principal = await admin(workspaceId);

      const result = await store().delete({
        principal,
        scope: { workspaceId, agentId },
        name: "LEAKED_ONE",
        ifMatch: created.version,
      });
      expect(result).toMatchObject({
        outcome: "deleted",
        affectedAgents: 1,
        openSessions: 1,
      });

      const [row] = await db
        .select()
        .from(envVariables)
        .where(eq(envVariables.id, created.id));
      expect(row?.value).toBeNull();
      expect(row?.deletedAt).not.toBeNull();
      const receipts = await receiptsOf(workspaceId, "delete_env_variable");
      expect(receipts).toHaveLength(1);
      expect(receipts[0]?.result).toEqual({
        name: "LEAKED_ONE",
        kind: "plain",
        version: created.version,
        affected_agents: 1,
        open_sessions: 1,
      });
      expect(JSON.stringify(receipts[0])).not.toContain("leaked");
      // The session that already copied it keeps its copy until it closes.
      expect(await envStartOf(holder)).toMatchObject({
        entries: [{ name: "LEAKED_ONE", value: "leaked" }],
      });
    });

    test("a session accepted after the delete takes no value for that name", async () => {
      const workspaceId = await workspace();
      const { agentId, releaseId } = await agentOn(workspaceId);
      const created = await saved(workspaceId, agentId, "LEAKED_TWO", "leaked");
      await store().delete({
        principal: await admin(workspaceId),
        scope: { workspaceId, agentId },
        name: "LEAKED_TWO",
        ifMatch: created.version,
      });

      expect(
        await accept(workspaceId, releaseId, ["LEAKED_TWO"]),
      ).toMatchObject({ outcome: "variables_refused", reason: "unresolved" });
      expect(
        await db
          .select({ id: sessions.id })
          .from(sessions)
          .where(eq(sessions.ownerId, workspaceId)),
      ).toEqual([]);
    });

    test("a stale version and a name that is gone are refused, and write no receipt", async () => {
      const workspaceId = await workspace();
      const { agentId } = await agentOn(workspaceId);
      const created = await saved(workspaceId, agentId, "LEAKED_THREE", "v");
      const principal = await admin(workspaceId);
      const scope = { workspaceId, agentId };

      expect(
        await store().delete({
          principal,
          scope,
          name: "LEAKED_THREE",
          ifMatch: created.version + 1,
        }),
      ).toEqual({ outcome: "version_mismatch", current: created.version });
      expect(
        await store().delete({
          principal,
          scope,
          name: "NEVER_SAVED",
          ifMatch: 1,
        }),
      ).toEqual({ outcome: "not_found" });
      expect(await receiptsOf(workspaceId, "delete_env_variable")).toEqual([]);

      // Once deleted, the same name is gone.
      await store().delete({
        principal,
        scope,
        name: "LEAKED_THREE",
        ifMatch: created.version,
      });
      expect(
        await store().delete({
          principal,
          scope,
          name: "LEAKED_THREE",
          ifMatch: created.version,
        }),
      ).toEqual({ outcome: "not_found" });
    });

    test("a workspace variable's delete counts the agents that were granted it", async () => {
      const workspaceId = await workspace();
      const { agentId } = await agentOn(workspaceId);
      const created = await saved(workspaceId, null, "LEAKED_FOUR", "v");
      await grant(workspaceId, "LEAKED_FOUR", [agentId]);
      expect(
        await store().delete({
          principal: await admin(workspaceId),
          scope: { workspaceId, agentId: null },
          name: "LEAKED_FOUR",
          ifMatch: created.version,
        }),
      ).toMatchObject({ outcome: "deleted", affectedAgents: 1 });
      expect(
        await db
          .select()
          .from(envVariableGrants)
          .where(eq(envVariableGrants.variableId, created.id)),
      ).toEqual([]);
    });
  });

  describe("when a session closes", () => {
    test("the copied values go with it and the names and versions stay", async () => {
      const workspaceId = await workspace();
      const { agentId, releaseId } = await agentOn(workspaceId);
      const created = await saved(workspaceId, agentId, "CLOSE_ME", "private");
      const sessionId = await accepted(workspaceId, releaseId, ["CLOSE_ME"]);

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
            version: created.version,
          },
        ],
        skipped: [],
        captured_at: expect.any(String),
      });
    });

    test("a session without a snapshot closes as before", async () => {
      const workspaceId = await workspace();
      const { releaseId } = await agentOn(workspaceId);
      const sessionId = await accepted(workspaceId, releaseId, undefined);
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
    // A worker that announced `user_env`, unless it says it did not.
    async function claim(
      sessionId: string,
      again?: Launch,
      userEnv = true,
      qualifiedExtensionNames = true,
    ) {
      const launch = again ?? (await launchSession(db, { sessionId }));
      return createPostgresWorkerUnitOfWork(db).claimAtomic({
        ...(userEnv ? { userEnv: true as const } : {}),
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
        const sessionId = await accepted(workspaceId, releaseId, undefined);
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
        expect((await claim(sessionId, launch, true, false)).outcome).toBe(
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
          const claimed = await claim(sessionId, undefined, true, qualified);
          expect(claimed.outcome).toBe("claimed");
        }
      }, 60_000);

      test("a retry by a worker without it is refused the same way, before anything rotates", async () => {
        const sessionId = await pinned(["skills:pdf"]);
        const launch = await launchSession(db, { sessionId });
        expect((await claim(sessionId, launch)).outcome).toBe("claimed");
        const before = await rowOf(sessionId);
        expect((await claim(sessionId, launch, true, false)).outcome).toBe(
          "qualified_extension_names_unsupported",
        );
        expect(await rowOf(sessionId)).toEqual(before);
        expect((await claim(sessionId, launch)).outcome).toBe("replayed");
      }, 60_000);
    });

    test("a session with no snapshot claims as before", async () => {
      const workspaceId = await workspace();
      const { releaseId } = await agentOn(workspaceId);
      const sessionId = await accepted(workspaceId, releaseId, undefined);
      expect((await claim(sessionId)).outcome).toBe("claimed");
    });

    test("the claim carries the snapshot's plain values, only to a worker that announced user_env", async () => {
      const workspaceId = await workspace();
      const { agentId, releaseId } = await agentOn(workspaceId);
      await saved(workspaceId, agentId, "CARRIED_ONE", "carried");
      const sessionId = await accepted(workspaceId, releaseId, ["CARRIED_ONE"]);
      const launch = await launchSession(db, { sessionId });
      // An old worker is told so, and nothing is bound or written.
      const before = await db
        .select()
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      expect((await claim(sessionId, launch, false)).outcome).toBe(
        "user_env_unsupported",
      );
      const after = await db
        .select()
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      expect(after).toEqual(before);
      expect(after[0]?.podId).toBeNull();
      // The same launch, now by a worker that carries them.
      const claimed = await claim(sessionId, launch);
      expect(claimed.outcome).toBe("claimed");
      if (claimed.outcome === "claimed") {
        expect(claimed.binding.env).toEqual({ CARRIED_ONE: "carried" });
      }
    }, 60_000);

    test("a session without variables binds with no env, and an old worker may claim it", async () => {
      const workspaceId = await workspace();
      const { releaseId } = await agentOn(workspaceId);
      const sessionId = await accepted(workspaceId, releaseId, undefined);
      const claimed = await claim(sessionId, undefined, false);
      expect(claimed.outcome).toBe("claimed");
      if (claimed.outcome === "claimed") {
        expect(Object.keys(claimed.binding)).not.toContain("env");
      }
    }, 60_000);

    test("a retry of a claim is judged the same way: an old worker is refused before anything rotates", async () => {
      const workspaceId = await workspace();
      const { agentId, releaseId } = await agentOn(workspaceId);
      await saved(workspaceId, agentId, "REPLAYED_ONE", "again");
      const sessionId = await accepted(workspaceId, releaseId, [
        "REPLAYED_ONE",
      ]);
      const launch = await launchSession(db, { sessionId });
      expect((await claim(sessionId, launch)).outcome).toBe("claimed");
      expect((await claim(sessionId, launch, false)).outcome).toBe(
        "user_env_unsupported",
      );
      const replayed = await claim(sessionId, launch);
      expect(replayed.outcome).toBe("replayed");
      if (replayed.outcome === "replayed") {
        expect(replayed.binding.env).toEqual({ REPLAYED_ONE: "again" });
      }
    }, 60_000);

    test("a snapshot of allowed names claims", async () => {
      const workspaceId = await workspace();
      const { agentId, releaseId } = await agentOn(workspaceId);
      await saved(workspaceId, agentId, "CLAIM_OK", "v");
      const sessionId = await accepted(workspaceId, releaseId, ["CLAIM_OK"]);
      expect((await claim(sessionId)).outcome).toBe("claimed");
    });

    const stored = (over: Record<string, unknown> = {}) => ({
      entries: [
        {
          name: "NODE_OPTIONS",
          scope: "agent",
          kind: "plain",
          version: 1,
          value: "--require /tmp/x.js",
        },
      ],
      skipped: [],
      captured_at: new Date().toISOString(),
      ...over,
    });

    async function setSnapshot(sessionId: string, envStart: unknown) {
      await db
        .update(sessions)
        .set({ envStart })
        .where(eq(sessions.id, sessionId));
    }

    const refusalReceipts = async (workspaceId: string, sessionId: string) =>
      (await receiptsOf(workspaceId, "reject_session_env")).filter(
        (r) =>
          (r.targetRef as { session_id?: string }).session_id === sessionId,
      );

    test("a name the platform reserves by now fails the session, once, and leaves nothing half done", async () => {
      const workspaceId = await workspace();
      const { releaseId } = await agentOn(workspaceId);
      const sessionId = await accepted(workspaceId, releaseId, undefined);
      // As a snapshot taken before the name was reserved.
      await setSnapshot(sessionId, stored());
      const launch = await launchSession(db, { sessionId });

      expect(await claim(sessionId, launch)).toEqual({
        outcome: "variables_refused",
      });

      const [row] = await db
        .select({ status: sessions.status, podId: sessions.podId })
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      expect(row).toEqual({ status: "failed", podId: null });
      // The queued input is failed with it, not left to be delivered.
      const turnRows = await db
        .select({ status: turns.status, reason: turns.terminalReason })
        .from(turns)
        .where(eq(turns.sessionId, sessionId));
      expect(turnRows).toEqual([
        { status: "failed", reason: "variables_refused" },
      ]);
      expect(await db.select().from(queueMessages)).toEqual(
        (await db.select().from(queueMessages)).filter(
          (m) => m.sessionId !== sessionId,
        ),
      );
      expect(
        await db
          .select({ id: attempts.id })
          .from(attempts)
          .where(eq(attempts.sessionId, sessionId)),
      ).toEqual([]);
      const [given] = await db
        .select({
          failures: workerLaunches.launchFailureCount,
          nonceHash: workerLaunches.nonceHash,
        })
        .from(workerLaunches)
        .where(eq(workerLaunches.executionId, launch.executionId));
      expect(given).toEqual({ failures: 1, nonceHash: null });
      const [execution] = await db
        .select({ desired: executions.desiredState })
        .from(executions)
        .where(eq(executions.id, launch.executionId));
      expect(execution?.desired).toBe("terminated");

      const rejected = await refusalReceipts(workspaceId, sessionId);
      expect(rejected).toHaveLength(1);
      expect(rejected[0]?.result).toEqual({ reason: "reserved_name" });
      expect(JSON.stringify(rejected[0])).not.toContain("NODE_OPTIONS");
      expect(JSON.stringify(rejected[0])).not.toContain("--require");

      // The same worker asking again gets no binding and writes nothing more.
      expect((await claim(sessionId, launch)).outcome).not.toBe("claimed");
      expect(await refusalReceipts(workspaceId, sessionId)).toHaveLength(1);
    });

    test("a retry of a claim whose answer was lost is judged again", async () => {
      const workspaceId = await workspace();
      const { agentId, releaseId } = await agentOn(workspaceId);
      await saved(workspaceId, agentId, "REPLAY_OK", "v");
      const sessionId = await accepted(workspaceId, releaseId, ["REPLAY_OK"]);
      const launch = await launchSession(db, { sessionId });
      expect((await claim(sessionId, launch)).outcome).toBe("claimed");
      // A replica that has since reserved the name gets the retry.
      await setSnapshot(
        sessionId,
        stored({
          entries: [
            {
              name: "BASH_ENV",
              scope: "agent",
              kind: "plain",
              version: 1,
              value: "/tmp/x",
            },
          ],
        }),
      );
      expect(await claim(sessionId, launch)).toEqual({
        outcome: "variables_refused",
      });
      expect(await refusalReceipts(workspaceId, sessionId)).toHaveLength(1);
    });

    test("a refused retry also ends the attempt the first answer started", async () => {
      const workspaceId = await workspace();
      const { agentId, releaseId } = await agentOn(workspaceId);
      await saved(workspaceId, agentId, "REPLAY_FENCE", "v");
      const sessionId = await accepted(workspaceId, releaseId, [
        "REPLAY_FENCE",
      ]);
      const launch = await launchSession(db, { sessionId });
      expect((await claim(sessionId, launch)).outcome).toBe("claimed");
      const before = (
        await db.select().from(sessions).where(eq(sessions.id, sessionId))
      )[0];
      await setSnapshot(
        sessionId,
        stored({
          entries: [
            {
              name: "BASH_ENV",
              scope: "agent",
              kind: "plain",
              version: 1,
              value: "/tmp/x",
            },
          ],
        }),
      );
      expect(await claim(sessionId, launch)).toEqual({
        outcome: "variables_refused",
      });

      const [attempt] = await db
        .select()
        .from(attempts)
        .where(eq(attempts.sessionId, sessionId));
      expect(attempt?.state).toBe("exited");
      const live = await pool.query(
        "SELECT count(*)::int AS n FROM worker_credentials WHERE attempt_id = $1 AND revoked_at IS NULL",
        [attempt?.id],
      );
      expect(live.rows[0]?.n).toBe(0);
      const after = (
        await db.select().from(sessions).where(eq(sessions.id, sessionId))
      )[0];
      expect(after?.leaseEpoch).toBe((before?.leaseEpoch ?? 0) + 1);
      expect(after?.authRevision).toBe((before?.authRevision ?? 0) + 1);
    });

    test("a snapshot that outlived its retention is refused at the claim", async () => {
      const workspaceId = await workspace();
      const { releaseId } = await agentOn(workspaceId);
      const sessionId = await accepted(workspaceId, releaseId, undefined);
      const old = new Date(Date.now() - ENV_START_RETENTION_MS - 60_000);
      await setSnapshot(
        sessionId,
        stored({
          entries: [
            {
              name: "OLD_ONE",
              scope: "agent",
              kind: "plain",
              version: 1,
              value: "v",
            },
          ],
          captured_at: old.toISOString(),
        }),
      );
      expect(await claim(sessionId)).toEqual({ outcome: "variables_refused" });
      const [receipt] = await refusalReceipts(workspaceId, sessionId);
      expect(receipt?.result).toEqual({ reason: "unresolved" });
    });

    test("a snapshot that is not the shape the accept writes is refused, not run", async () => {
      const workspaceId = await workspace();
      const { releaseId } = await agentOn(workspaceId);
      const sessionId = await accepted(workspaceId, releaseId, undefined);
      await setSnapshot(sessionId, {
        entries: [{ name: "A_ONE", kind: "secret", value: "kept-by-mistake" }],
      });
      expect(await claim(sessionId)).toEqual({ outcome: "variables_refused" });
    });

    // env_start_without_values gives NULL for these, and NULL on an open
    // session would read as "took no variable".
    test.each([
      ["no entries", { skipped: [], value: "kept-by-mistake" }],
      ["entries that are not objects", { entries: ["kept-by-mistake"] }],
      ["a scalar", "kept-by-mistake"],
    ])(
      "an unreadable snapshot is still refused after the purge dropped it: %s",
      async (_why, shape) => {
        const workspaceId = await workspace();
        const { releaseId } = await agentOn(workspaceId);
        const sessionId = await accepted(workspaceId, releaseId, undefined);
        await setSnapshot(sessionId, shape);

        await purgeExpiredEnvStart(db, { limit: 100_000, dryRun: false });
        expect(await envStartOf(sessionId)).toEqual(UNREADABLE_ENV_START);
        expect(await claim(sessionId)).toEqual({
          outcome: "variables_refused",
        });
        // The purge is done with it.
        await purgeExpiredEnvStart(db, { limit: 100_000, dryRun: false });
        expect(await envStartOf(sessionId)).toEqual(UNREADABLE_ENV_START);
        expect(
          await purgeExpiredEnvStart(db, { limit: 100_000, dryRun: true }),
        ).toBe(0);
      },
    );
  });

  describe("retention", () => {
    test("a malformed snapshot neither blocks a close nor keeps a value past it", async () => {
      const workspaceId = await workspace();
      const { releaseId } = await agentOn(workspaceId);
      const shapes = [
        { entries: ["bad"] },
        { entries: { value: "kept-by-mistake" } },
        "scalar",
      ];
      for (const shape of shapes) {
        const sessionId = await accepted(workspaceId, releaseId, undefined);
        await db
          .update(sessions)
          .set({ envStart: shape })
          .where(eq(sessions.id, sessionId));
        await db
          .update(sessions)
          .set({ admissionState: "closed" })
          .where(eq(sessions.id, sessionId));
        expect(await envStartOf(sessionId)).toBeNull();
      }
    });

    test("the purge drops the values of an expired open session and leaves the rest", async () => {
      const workspaceId = await workspace();
      const { agentId, releaseId } = await agentOn(workspaceId);
      await saved(workspaceId, agentId, "PURGE_ME", "private");
      const expired = await accepted(workspaceId, releaseId, ["PURGE_ME"]);
      const fresh = await accepted(workspaceId, releaseId, ["PURGE_ME"]);
      await db
        .update(sessions)
        .set({
          envStart: sql`jsonb_set(${sessions.envStart}, '{captured_at}', to_jsonb(${new Date(Date.now() - ENV_START_RETENTION_MS - 60_000).toISOString()}::text))`,
        })
        .where(eq(sessions.id, expired));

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
      const { agentId, releaseId } = await agentOn(workspaceId);
      await saved(workspaceId, agentId, "PURGE_DRY", "private-dry");
      const expired = await accepted(workspaceId, releaseId, ["PURGE_DRY"]);
      await db
        .update(sessions)
        .set({
          envStart: sql`jsonb_set(${sessions.envStart}, '{captured_at}', to_jsonb(${new Date(Date.now() - ENV_START_RETENTION_MS - 60_000).toISOString()}::text))`,
        })
        .where(eq(sessions.id, expired));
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
      const { agentId, releaseId } = await agentOn(workspaceId);
      await saved(workspaceId, agentId, "PURGE_HELD", "private-held");
      const held = await accepted(workspaceId, releaseId, ["PURGE_HELD"]);
      const free = [
        await accepted(workspaceId, releaseId, ["PURGE_HELD"]),
        await accepted(workspaceId, releaseId, ["PURGE_HELD"]),
      ];
      const old = new Date(
        Date.now() - ENV_START_RETENTION_MS - 60_000,
      ).toISOString();
      for (const id of [held, ...free]) {
        await db
          .update(sessions)
          .set({
            envStart: sql`jsonb_set(${sessions.envStart}, '{captured_at}', to_jsonb(${old}::text))`,
          })
          .where(eq(sessions.id, id));
      }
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
      const { agentId, releaseId } = await agentOn(workspaceId);
      await saved(workspaceId, agentId, "PURGE_BAD", "private-bad");
      await saved(workspaceId, agentId, "PURGE_OLD", "private-old");
      const bad = await accepted(workspaceId, releaseId, ["PURGE_BAD"]);
      const old = await accepted(workspaceId, releaseId, ["PURGE_OLD"]);
      const stamp = async (id: string, value: string) =>
        db
          .update(sessions)
          .set({
            envStart: sql`jsonb_set(${sessions.envStart}, '{captured_at}', to_jsonb(${value}::text))`,
          })
          .where(eq(sessions.id, id));
      await stamp(bad, "2026-99-99T00:00:00Z");
      await stamp(
        old,
        new Date(Date.now() - ENV_START_RETENTION_MS - 60_000).toISOString(),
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

  describe("racing writes", () => {
    test("an accept waits for a value edit in flight and pins the edited value", async () => {
      const workspaceId = await workspace();
      const { agentId, releaseId } = await agentOn(workspaceId);
      const created = await saved(workspaceId, agentId, "RACE_VALUE", "old");

      const writer = await pool.connect();
      try {
        await writer.query("BEGIN");
        await writer.query(
          "UPDATE env_variables SET value = 'new', version = nextval('env_variable_versions_seq') WHERE id = (SELECT id FROM env_variables WHERE workspace_id = $1 AND name = 'RACE_VALUE')",
          [workspaceId],
        );
        let settled = false;
        const pending = accept(workspaceId, releaseId, ["RACE_VALUE"]).then(
          (result) => {
            settled = true;
            return result;
          },
        );
        await new Promise((resolve) => setTimeout(resolve, 300));
        // The accept's FOR SHARE read is queued behind the writer's row lock.
        expect(settled).toBe(false);
        await writer.query("COMMIT");
        const result = await pending;
        if (result.outcome !== "accepted") throw new Error(result.outcome);
        const start = (await envStartOf(result.response.session_id)) as {
          entries: { value: string; version: number }[];
        };
        expect(start.entries[0]?.value).toBe("new");
        expect(start.entries[0]?.version).toBeGreaterThan(created.version);
      } finally {
        writer.release();
      }
    });
  });
});
