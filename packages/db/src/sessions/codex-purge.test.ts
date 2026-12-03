import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SpecSource } from "@werft-ai/contracts";
import {
  createAuthorizationPolicy,
  createSessionService,
  resolveAgentRelease,
  SessionServiceError,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, is, type SQL, sql } from "drizzle-orm";
import { getTableConfig, PgDialect, PgTable } from "drizzle-orm/pg-core";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createDatabaseAgentAuthority } from "../access-control/agent-authority.ts";
import { createPostgresAuditLogReader } from "../access-control/audit-events.ts";
import { createPostgresAgentStore } from "../agents/agents.ts";
import { createPostgresSessionReader } from "../index.ts";
import { createBudgetLedger } from "../limits/budget-accounts.ts";
import { resolveUnknownBudget } from "../limits/budget-unknown.ts";
import { reconcileProviderExchanges } from "../limits/provider-exchanges.ts";
import * as schema from "../schema.ts";
import {
  agentActivationEvents,
  agentReleases,
  agents,
  authzDecisions,
  checkpointOutputs,
  checkpoints,
  providerConnections,
  providerUsage,
  receipts,
  secretValues,
  sessions,
  users,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { launchSession } from "../testing/launches.ts";
import { person } from "../testing/people.ts";
import {
  makeFixtureRelease,
  TEST_CONNECTION_ID,
} from "../testing/spec-pins.ts";
import { CODEX_PURGE_SETTING, purgeStoredCodex } from "./codex-purge.ts";
import { createPostgresSessionUnitOfWork } from "./postgres-unit-of-work.ts";

const CODEX_CONNECTION = "codex-main";
const CODEX_MODEL = "gpt-5";
const CODEX_SPEC = {
  runtime: { kind: "codex_app_server", version: "0.9.0" },
  connection: {
    id: CODEX_CONNECTION,
    kind: "openai_responses",
    endpoint: "https://api.openai.com/v1",
    billing: "per_token",
  },
} as unknown as Partial<SpecSource>;

let client: PGlite;
let db: PgliteDatabase<typeof schema>;

// The pin an older build wrote on a session of a Codex release (its runtime
// or its connection Codex's): this build no longer verifies such a spec, so
// it starts the session with no pin and the copy comes from the release row,
// before `sessions_pin_required` runs. A session of any other release gets
// nothing from it.
const OLDER_BUILD_PIN = `
CREATE FUNCTION older_build_pin() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  SELECT r.runtime_spec, r.spec_source, r.spec_source_digest, r.spec_digest
    INTO NEW.runtime_spec, NEW.spec_source, NEW.spec_source_digest, NEW.spec_digest
    FROM agent_releases r
    WHERE r.id = NEW.agent_release_id AND r.runtime_spec ->> 'model' = NEW.model
      AND (r.runtime_spec -> 'runtime' ->> 'kind' = 'codex_app_server'
           OR r.runtime_spec -> 'connection' ->> 'kind' = 'openai_responses');
  RETURN NEW;
END $$;
CREATE TRIGGER sessions_a_older_build_pin BEFORE INSERT ON sessions
  FOR EACH ROW WHEN (NEW.agent_release_id IS NOT NULL AND NEW.runtime_spec IS NULL)
  EXECUTE FUNCTION older_build_pin();`;

beforeEach(async () => {
  client = await migratedPGlite();
  await client.exec(OLDER_BUILD_PIN);
  db = drizzle(client, { schema });
}, 60_000);

afterEach(async () => {
  await client.close();
});

async function codexRelease(workspaceId: string): Promise<string> {
  return makeFixtureRelease(db, {
    workspaceId,
    model: CODEX_MODEL,
    spec: CODEX_SPEC,
  });
}

const agentOfRelease = new Map<string, string>();

/** The agent of a release, remembered so it is still known once the release is gone. */
async function agentIdBefore(releaseId: string): Promise<string> {
  const known = agentOfRelease.get(releaseId);
  if (known === undefined) throw new Error(`release ${releaseId} never read`);
  return known;
}

async function agentOf(releaseId: string): Promise<string> {
  const known = agentOfRelease.get(releaseId);
  if (known !== undefined) return known;
  const [row] = await db
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId));
  if (!row) throw new Error(`no release ${releaseId}`);
  agentOfRelease.set(releaseId, row.agentId);
  return row.agentId;
}

async function startSession(
  workspaceId: string,
  releaseId: string,
  model: string,
): Promise<string> {
  const accepted = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
    limits: { queuedInputLimitPerSession: 1_000, storageLimitBytes: 1e15 },
    principal: { ownerId: workspaceId },
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    agentReleaseId: releaseId,
    model,
    repository: {
      id: "sample-app",
      url: "https://example.invalid/app.git",
      branch: "main",
    },
    message: "first input",
  });
  if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
  return accepted.response.session_id;
}

async function connection(id: string, kind: string, workspaceId: string) {
  await db.insert(providerConnections).values({
    id,
    definition: {
      kind,
      endpoint: "https://example.invalid",
      auth: { kind: "api_key", stored: `connection:${id}` },
    },
    credentialSource: "stored",
    origin: "import",
  });
  await db.insert(secretValues).values({
    id: randomUUID(),
    workspaceId,
    ownerRef: `connection:${id}`,
    purpose: "settings_credential",
    secretVersion: 1,
    keyVersion: 1,
    nonce: new Uint8Array(12),
    ciphertext: new Uint8Array(16),
    last4: "abcd",
  });
}

async function user(): Promise<string> {
  const id = randomUUID();
  await db
    .insert(users)
    .values({ id, email: `${id}@example.invalid`, displayName: "admin" });
  return id;
}

async function activation(input: {
  workspaceId: string;
  agentId: string;
  releaseId: string;
  previousReleaseId?: string;
}): Promise<string> {
  const receiptId = randomUUID();
  await db.insert(receipts).values({
    id: receiptId,
    ownerId: input.workspaceId,
    operation: "activate_agent",
    targetRef: { resource: { kind: "agent", id: input.agentId } },
    status: "succeeded",
  });
  const id = randomUUID();
  await db.insert(agentActivationEvents).values({
    id,
    workspaceId: input.workspaceId,
    agentId: input.agentId,
    kind: "activated",
    releaseId: input.releaseId,
    previousReleaseId: input.previousReleaseId ?? null,
    activationRevision: 1,
    actorUserId: await user(),
    receiptId,
  });
  return id;
}

/** The database's own message for a refused write; "allowed" when it went through. */
async function refusal(write: PromiseLike<unknown>): Promise<string> {
  try {
    await write;
  } catch (error) {
    const cause = error instanceof Error ? error.cause : undefined;
    return cause instanceof Error ? cause.message : String(error);
  }
  return "allowed";
}

const deleteRelease = (releaseId: string) =>
  db.delete(agentReleases).where(eq(agentReleases.id, releaseId));

async function inPurge<T>(work: (tx: typeof db) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT set_config(${CODEX_PURGE_SETTING}, 'on', true)`,
    );
    return work(tx as unknown as typeof db);
  });
}

describe("the release and activation event triggers", () => {
  test("a Codex release is not deleted without the setting", async () => {
    const releaseId = await codexRelease(randomUUID());
    await db
      .update(agents)
      .set({ activeReleaseId: null, activationRevision: -1 })
      .where(eq(agents.id, await agentOf(releaseId)));
    expect(await refusal(deleteRelease(releaseId))).toContain(
      "agent_releases rows are insert-only",
    );
  });

  test("with the setting a Codex release is deleted, and only a Codex one", async () => {
    const workspaceId = randomUUID();
    const codex = await codexRelease(workspaceId);
    const claude = await makeFixtureRelease(db, { workspaceId });
    for (const releaseId of [codex, claude]) {
      await db
        .update(agents)
        .set({ activeReleaseId: null, activationRevision: -1 })
        .where(eq(agents.id, await agentOf(releaseId)));
    }
    expect(
      await refusal(
        inPurge((tx) =>
          tx.delete(agentReleases).where(eq(agentReleases.id, claude)),
        ),
      ),
    ).toContain("agent_releases rows are insert-only");
    await inPurge((tx) =>
      tx.delete(agentReleases).where(eq(agentReleases.id, codex)),
    );
    expect(
      (await db.select({ id: agentReleases.id }).from(agentReleases)).map(
        ({ id }) => id,
      ),
    ).toEqual([claude]);
  });

  test("the setting set to anything but on lets nothing through", async () => {
    const releaseId = await codexRelease(randomUUID());
    await db
      .update(agents)
      .set({ activeReleaseId: null, activationRevision: -1 })
      .where(eq(agents.id, await agentOf(releaseId)));
    expect(
      await refusal(
        db.transaction(async (tx) => {
          await tx.execute(
            sql`SELECT set_config(${CODEX_PURGE_SETTING}, 'yes', true)`,
          );
          await tx.delete(agentReleases).where(eq(agentReleases.id, releaseId));
        }),
      ),
    ).toContain("agent_releases rows are insert-only");
  });

  test("with the setting an update of a release is still refused", async () => {
    const releaseId = await codexRelease(randomUUID());
    expect(
      await refusal(
        inPurge((tx) =>
          tx
            .update(agentReleases)
            .set({ cardSha256: "1".repeat(64) })
            .where(eq(agentReleases.id, releaseId)),
        ),
      ),
    ).toContain("agent_releases rows are insert-only");
  });

  test("an activation event goes only under the setting and only when it names a Codex release", async () => {
    const workspaceId = randomUUID();
    const codex = await codexRelease(workspaceId);
    const claude = await makeFixtureRelease(db, { workspaceId });
    const codexEvent = await activation({
      workspaceId,
      agentId: await agentOf(codex),
      releaseId: codex,
    });
    const claudeEvent = await activation({
      workspaceId,
      agentId: await agentOf(claude),
      releaseId: claude,
    });
    const remove = (tx: typeof db, id: string) =>
      tx.delete(agentActivationEvents).where(eq(agentActivationEvents.id, id));
    expect(await refusal(remove(db, codexEvent))).toContain("insert-only");
    expect(await refusal(inPurge((tx) => remove(tx, claudeEvent)))).toContain(
      "insert-only",
    );
    expect(
      await refusal(
        inPurge((tx) =>
          tx
            .update(agentActivationEvents)
            .set({ kind: "deactivate" })
            .where(eq(agentActivationEvents.id, codexEvent)),
        ),
      ),
    ).toContain("insert-only");
    await inPurge((tx) => remove(tx, codexEvent));
    expect(
      (
        await db
          .select({ id: agentActivationEvents.id })
          .from(agentActivationEvents)
      ).map(({ id }) => id),
    ).toEqual([claudeEvent]);
  });

  test("an activation event naming a Codex release as the previous one goes under the setting", async () => {
    const workspaceId = randomUUID();
    const codex = await codexRelease(workspaceId);
    const agentId = await agentOf(codex);
    const claude = await makeFixtureRelease(db, { workspaceId });
    const event = await activation({
      workspaceId,
      agentId,
      releaseId: claude,
      previousReleaseId: codex,
    });
    await inPurge((tx) =>
      tx
        .delete(agentActivationEvents)
        .where(eq(agentActivationEvents.id, event)),
    );
    expect(await db.select().from(agentActivationEvents)).toEqual([]);
  });

  test("with the setting a release whose connection alone says Codex stays, and so do its events", async () => {
    const workspaceId = randomUUID();
    const mixed = await makeFixtureRelease(db, {
      workspaceId,
      spec: {
        connection: CODEX_SPEC.connection,
      } as unknown as Partial<SpecSource>,
    });
    const [row] = await db
      .select({ spec: agentReleases.runtimeSpec })
      .from(agentReleases)
      .where(eq(agentReleases.id, mixed));
    expect(row?.spec).toMatchObject({
      runtime: { kind: expect.not.stringMatching("codex_app_server") },
      connection: { kind: "openai_responses" },
    });
    const agentId = await agentOf(mixed);
    const event = await activation({ workspaceId, agentId, releaseId: mixed });
    await db
      .update(agents)
      .set({ activeReleaseId: null, activationRevision: -1 })
      .where(eq(agents.id, agentId));
    expect(
      await refusal(
        inPurge((tx) =>
          tx.delete(agentReleases).where(eq(agentReleases.id, mixed)),
        ),
      ),
    ).toContain("agent_releases rows are insert-only");
    expect(
      await refusal(
        inPurge((tx) =>
          tx
            .delete(agentActivationEvents)
            .where(eq(agentActivationEvents.id, event)),
        ),
      ),
    ).toContain("agent_activation_events rows are insert-only");
    const session = await startSession(workspaceId, mixed, "claude-sonnet-5");
    // The pass does not take it for Codex either, so nothing fails.
    expect(await purgeStoredCodex(db)).toMatchObject({
      releases: 0,
      sessions: 0,
      failed: 0,
    });
    expect(
      await db
        .select({ id: agentReleases.id })
        .from(agentReleases)
        .where(eq(agentReleases.id, mixed)),
    ).toHaveLength(1);
    expect(await db.select({ id: sessions.id }).from(sessions)).toEqual([
      { id: session },
    ]);
  });

  test("agent versions stay insert-only under the setting", async () => {
    await codexRelease(randomUUID());
    expect(
      await refusal(inPurge((tx) => tx.delete(schema.agentVersions))),
    ).toContain("agent_versions rows are insert-only");
  });
});

const sessionFks = () => foreignKeysInto("sessions");
const releaseFks = () => foreignKeysInto("agent_releases");

/** Every foreign key into `parent`: the child table and its column naming the parent's id. */
function foreignKeysInto(parent: string): { table: string; column: string }[] {
  return Object.values(schema).flatMap((value) => {
    if (!is(value, PgTable)) return [];
    const config = getTableConfig(value);
    return config.foreignKeys.flatMap((fk) => {
      const reference = fk.reference();
      if (getTableConfig(reference.foreignTable).name !== parent) return [];
      const at = reference.foreignColumns.findIndex(
        (column) => column.name === "id",
      );
      const column = reference.columns[at];
      return column === undefined
        ? []
        : [{ table: config.name, column: column.name }];
    });
  });
}

/** How many rows of each table name one of `ids` through `fks`, the tables with none left out. */
async function rowsNaming(
  fks: { table: string; column: string }[],
  ids: readonly string[],
): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const { table, column } of fks) {
    const [row] = rowsOf<{ n: number }>(
      await db.execute(
        sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)}
          WHERE ${sql.identifier(column)}::text IN (${sql.join(
            ids.map((id) => sql`${id}`),
            sql`, `,
          )})`,
      ),
    );
    if (row && row.n > 0) {
      counts[`${table}.${column}`] = row.n;
    }
  }
  return counts;
}

async function firstTurn(sessionId: string): Promise<number> {
  const [turn] = await db
    .select({ id: schema.turns.id })
    .from(schema.turns)
    .where(eq(schema.turns.sessionId, sessionId));
  if (!turn) throw new Error("no turn");
  return turn.id;
}

/** A claimed worker that ran, called its model once and left a checkpoint with an output. */
async function ranOnce(sessionId: string, model: string): Promise<void> {
  const { executionId, generation } = await launchSession(db, { sessionId });
  const attemptId = `att_${randomUUID()}`;
  await db.insert(schema.attempts).values({
    id: attemptId,
    sessionId,
    executionId,
    leaseEpoch: 1,
    executionGeneration: generation,
    authRevision: 0,
    state: "active",
    leaseExpiresAt: new Date(Date.now() + 60_000),
  });
  await db
    .update(schema.workerLaunches)
    .set({ claimedAttemptId: attemptId })
    .where(eq(schema.workerLaunches.executionId, executionId));
  await db.insert(providerUsage).values({
    exchangeId: randomUUID(),
    sessionId,
    attemptId,
    model,
    inputTokens: 10,
    outputTokens: 5,
    cacheCreationInputTokens: 0,
    cacheCreation1hInputTokens: 0,
    cacheReadInputTokens: 0,
    estimated: false,
    costUsd: 0.01,
    pricedBy: "table",
  });
  // A request no one could answer, already told.
  await db
    .insert(schema.noApproverNotices)
    .values({ sessionId, requestId: "req_no_approver" });
  await db.insert(schema.events).values({
    sessionId,
    type: "status",
    payload: {},
    turnId: await firstTurn(sessionId),
    attemptId,
  });
  await db.insert(checkpoints).values({
    sessionId,
    revision: 1,
    manifestRef: `s3://bucket/${sessionId}/manifest.json`,
    manifestSha256: "sha256",
    turnId: await firstTurn(sessionId),
  });
  await db.insert(checkpointOutputs).values({
    sessionId,
    revision: 1,
    objectKey: `sessions/${sessionId}/out`,
    bytes: 100,
  });
}

async function auditRows(sessionId: string, workspaceId: string) {
  await db.insert(authzDecisions).values({
    id: randomUUID(),
    ownerId: workspaceId,
    surface: { kind: "api" },
    action: "session.read",
    resourceKind: "session",
    resourceId: sessionId,
    outcome: "allow",
    reasonCode: "role",
    policyVersion: "1",
    requestId: randomUUID(),
    sessionId,
  });
  await db.insert(schema.toolCallAudits).values({
    ownerId: workspaceId,
    sessionId,
    turnId: await firstTurn(sessionId),
    attemptId: "att_audit",
    callKey: "t:k",
    phase: "decided",
    toolName: "Bash",
    decision: "allow",
    basis: "policy",
    source: "platform",
    recordVersion: 1,
  });
}

async function world() {
  const workspaceId = randomUUID();
  const codex = await codexRelease(workspaceId);
  await connection(CODEX_CONNECTION, "openai_responses", workspaceId);
  await connection(TEST_CONNECTION_ID, "anthropic", workspaceId);
  const claude = await makeFixtureRelease(db, { workspaceId });
  // An agent that ran on Codex and moved to the claude engine since.
  const moved = await codexRelease(workspaceId);
  const movedAgent = await agentOf(moved);
  const movedNow = await secondRelease(movedAgent, workspaceId);
  // An agent on the claude engine with a draft saved on the Codex connection.
  const drafted = await makeFixtureRelease(db, { workspaceId });
  const [draftVersion] = await db
    .select({ id: schema.agentVersions.id })
    .from(schema.agentVersions)
    .where(eq(schema.agentVersions.agentId, await agentOf(drafted)));
  await db
    .update(agents)
    .set({
      draftVersionId: draftVersion?.id,
      draftConnectionId: CODEX_CONNECTION,
    })
    .where(eq(agents.id, await agentOf(drafted)));

  const codexSession = await startSession(workspaceId, codex, CODEX_MODEL);
  const claudeSession = await startSession(
    workspaceId,
    claude,
    "claude-sonnet-5",
  );
  const movedSession = await startSession(workspaceId, moved, CODEX_MODEL);
  await ranOnce(codexSession, CODEX_MODEL);
  await ranOnce(claudeSession, "claude-sonnet-5");
  for (const session of [codexSession, claudeSession]) {
    await auditRows(session, workspaceId);
  }
  await activation({
    workspaceId,
    agentId: await agentOf(codex),
    releaseId: codex,
  });
  await activation({
    workspaceId,
    agentId: await agentOf(claude),
    releaseId: claude,
  });
  await activation({
    workspaceId,
    agentId: movedAgent,
    releaseId: movedNow,
    previousReleaseId: moved,
  });
  return {
    workspaceId,
    codex,
    claude,
    moved,
    movedNow,
    movedAgent,
    drafted,
    codexSession,
    claudeSession,
    movedSession,
  };
}

/** Another release of `agentId` on the claude engine, made active. */
async function secondRelease(
  agentId: string,
  workspaceId: string,
): Promise<string> {
  const other = await makeFixtureRelease(db, { workspaceId });
  const [row] = await db
    .select()
    .from(agentReleases)
    .where(eq(agentReleases.id, other));
  if (!row) throw new Error("no release");
  const id = `sha256:${randomUUID().replaceAll("-", "").padEnd(64, "1")}`;
  const [version] = await db
    .select({ id: schema.agentVersions.id })
    .from(schema.agentVersions)
    .where(eq(schema.agentVersions.agentId, agentId));
  await db
    .insert(agentReleases)
    .values({ ...row, id, agentId, versionId: version?.id ?? "" });
  await db
    .update(agents)
    .set({ activeReleaseId: id, activationRevision: 1 })
    .where(eq(agents.id, agentId));
  return id;
}

describe("purgeStoredCodex", () => {
  test("deletes the Codex sessions, releases and connection with every row hanging off them", async () => {
    const w = await world();
    const sessionsBefore = await rowsNaming(sessionFks(), [w.claudeSession]);
    const releasesBefore = (
      await db.select({ id: agentReleases.id }).from(agentReleases)
    ).map(({ id }) => id);
    const usageBefore = await db.select().from(schema.providerUsageTotals);
    const outputsBefore = await db.select().from(schema.checkpointOutputTotals);

    // The Codex session holds the same kinds of row as this one.
    expect(Object.keys(sessionsBefore).sort()).toEqual([
      "attempts.session_id",
      "checkpoints.session_id",
      "events.session_id",
      "executions.session_id",
      "no_approver_notices.session_id",
      "provider_usage.session_id",
      "queue_messages.session_id",
      "turns.session_id",
      "unassigned_sessions.session_id",
      "worker_launches.session_id",
    ]);
    const purged = await purgeStoredCodex(db);

    expect(purged).toEqual({
      agents: 2,
      releases: 2,
      sessions: 2,
      activationEvents: 2,
      connections: 1,
      credentials: 1,
      drafts: 1,
      childRows: expect.any(Number),
      failed: 0,
      failures: {},
    });
    const codexSessions = [w.codexSession, w.movedSession];
    expect(await rowsNaming(sessionFks(), codexSessions)).toEqual({});
    expect(await rowsNaming(releaseFks(), [w.codex, w.moved])).toEqual({});
    expect(await db.select({ id: sessions.id }).from(sessions)).toEqual([
      { id: w.claudeSession },
    ]);
    // Nothing of the claude engine's moved.
    expect(await rowsNaming(sessionFks(), [w.claudeSession])).toEqual(
      sessionsBefore,
    );
    expect(
      (await db.select({ id: agentReleases.id }).from(agentReleases))
        .map(({ id }) => id)
        .sort(),
    ).toEqual(
      releasesBefore.filter((id) => id !== w.codex && id !== w.moved).sort(),
    );
    expect(
      (
        await db
          .select({ id: providerConnections.id })
          .from(providerConnections)
      ).map(({ id }) => id),
    ).toEqual([TEST_CONNECTION_ID]);
    expect(
      (
        await db.select({ ownerRef: secretValues.ownerRef }).from(secretValues)
      ).map(({ ownerRef }) => ownerRef),
    ).toEqual([`connection:${TEST_CONNECTION_ID}`]);
    // Audit rows age out on their own: the Codex session's stay.
    expect(
      (
        await db
          .select({ sessionId: authzDecisions.sessionId })
          .from(authzDecisions)
      )
        .map(({ sessionId }) => sessionId)
        .sort(),
    ).toEqual([w.codexSession, w.claudeSession].sort());
    expect(await db.select().from(schema.toolCallAudits)).toHaveLength(2);
    // The deleted usage and outputs leave the totals.
    const usageAfter = await db.select().from(schema.providerUsageTotals);
    expect(usageBefore.map((row) => row.calls).reduce((a, b) => a + b, 0)).toBe(
      2,
    );
    expect(usageAfter.map((row) => row.model)).toEqual(["claude-sonnet-5"]);
    expect(outputsBefore).not.toEqual(
      await db.select().from(schema.checkpointOutputTotals),
    );
  });

  test("an agent left on no release, and its draft on the Codex connection, are cleared", async () => {
    const w = await world();
    await purgeStoredCodex(db);
    const read = async (agentId: string) => {
      const [row] = await db
        .select()
        .from(agents)
        .where(eq(agents.id, agentId));
      return row;
    };
    const codexAgent = await read(await agentIdBefore(w.codex));
    expect(codexAgent?.activeReleaseId).toBeNull();
    expect(codexAgent?.activationRevision).toBe(-1);
    const moved = await read(w.movedAgent);
    expect(moved?.activeReleaseId).toBe(w.movedNow);
    expect(moved?.activationRevision).toBe(1);
    const drafted = await read(await agentIdBefore(w.drafted));
    expect(drafted?.activeReleaseId).toBe(w.drafted);
    expect(drafted?.draftVersionId).toBeNull();
    expect(drafted?.draftConnectionId).toBeNull();

    // A start on the release it had answers as a release that never existed.
    const store = createPostgresAgentStore(db);
    await expect(
      resolveAgentRelease(
        { store, catalog: { connections: {} } },
        w.workspaceId,
        w.codex,
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("a Codex row an older replica writes after a run goes on the next", async () => {
    const w = await world();
    await purgeStoredCodex(db);
    const late = await codexRelease(w.workspaceId);
    await connection(CODEX_CONNECTION, "openai_responses", w.workspaceId);
    const lateSession = await startSession(w.workspaceId, late, CODEX_MODEL);
    // Of a release on the claude engine, but it ran Codex.
    const engineSession = await startSession(
      w.workspaceId,
      w.claude,
      "claude-sonnet-5",
    );
    await db
      .update(sessions)
      .set({ runtimeEngine: "codex" })
      .where(eq(sessions.id, engineSession));

    const again = await purgeStoredCodex(db);

    expect(again).toMatchObject({
      releases: 1,
      sessions: 2,
      connections: 1,
      failed: 0,
    });
    expect(
      await rowsNaming(sessionFks(), [lateSession, engineSession]),
    ).toEqual({});
    expect(await rowsNaming(releaseFks(), [late])).toEqual({});
    expect(
      (await db.select({ id: sessions.id }).from(sessions)).map(({ id }) => id),
    ).toEqual([w.claudeSession]);
    expect(await purgeStoredCodex(db)).toEqual({
      agents: 0,
      releases: 0,
      sessions: 0,
      activationEvents: 0,
      connections: 0,
      credentials: 0,
      drafts: 0,
      childRows: 0,
      failed: 0,
      failures: {},
    });
  });

  test("an installation with no Codex row is left as it is", async () => {
    const workspaceId = randomUUID();
    const claude = await makeFixtureRelease(db, { workspaceId });
    await connection(TEST_CONNECTION_ID, "anthropic", workspaceId);
    const session = await startSession(workspaceId, claude, "claude-sonnet-5");
    await ranOnce(session, "claude-sonnet-5");
    const before = await rowsNaming(sessionFks(), [session]);
    expect((await purgeStoredCodex(db)).agents).toBe(0);
    expect(await rowsNaming(sessionFks(), [session])).toEqual(before);
    expect(await db.select().from(providerConnections)).toHaveLength(1);
  });
});

/** The database, with the transactions `times` picks (counted from 1) cancelled as a statement timeout. */
function timingOut(times: (n: number) => boolean) {
  let transactions = 0;
  const counted = new Proxy(db, {
    get(target, key, receiver) {
      if (key !== "transaction") return Reflect.get(target, key, receiver);
      return (...args: Parameters<typeof db.transaction>) => {
        transactions += 1;
        if (times(transactions)) {
          return Promise.reject(
            Object.assign(
              new Error("canceling statement due to statement timeout"),
              { code: "57014" },
            ),
          );
        }
        return target.transaction(...args);
      };
    },
  });
  return { db: counted, transactions: () => transactions };
}

const timeout = () =>
  Object.assign(new Error("canceling statement due to statement timeout"), {
    code: "57014",
  });

/**
 * The database, each statement its transactions execute shown to `hook`
 * first, which may throw to fail it there, and kept in `statements`.
 */
function hooked(hook: (statement: string) => void) {
  const dialect = new PgDialect();
  const statements: string[] = [];
  const wrap = (tx: unknown) =>
    new Proxy(tx as typeof db, {
      get(target, key, receiver) {
        if (key !== "execute") return Reflect.get(target, key, receiver);
        return (query: SQL) => {
          const statement = dialect.sqlToQuery(query).sql;
          statements.push(statement);
          hook(statement);
          return target.execute(query);
        };
      },
    });
  const proxied = new Proxy(db, {
    get(target, key, receiver) {
      if (key !== "transaction") return Reflect.get(target, key, receiver);
      return (...[work, config]: Parameters<typeof db.transaction>) =>
        target.transaction((tx) => work(wrap(tx) as never), config);
    },
  });
  return { db: proxied, statements };
}

const agentLocks = (statements: readonly string[]) =>
  statements.filter(
    (statement) =>
      statement.startsWith('SELECT "id" FROM "agents" WHERE "id" =') &&
      statement.includes("FOR UPDATE"),
  ).length;

/** Another release of the same agent, a copy of `releaseId` under a new id. */
async function copyRelease(releaseId: string): Promise<string> {
  const [row] = await db
    .select()
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId));
  if (!row) throw new Error("no release");
  const id = `sha256:${randomUUID().replaceAll("-", "").padEnd(64, "2")}`;
  await db.insert(agentReleases).values({ ...row, id });
  return id;
}

describe("purgeStoredCodex, by stored markers and in batches", () => {
  test("a connection id a deleted Codex connection had names no Codex row since", async () => {
    const workspaceId = randomUUID();
    const claude = await makeFixtureRelease(db, { workspaceId });
    // The Codex connection was deleted and its id given to another kind.
    await connection(CODEX_CONNECTION, "anthropic", workspaceId);
    const session = await startSession(workspaceId, claude, "claude-sonnet-5");
    await db
      .update(sessions)
      .set({
        runtimeSpec: sql`jsonb_set(${sessions.runtimeSpec}, '{connection,id}', to_jsonb(${CODEX_CONNECTION}::text))`,
      })
      .where(eq(sessions.id, session));
    const agentId = await agentOf(claude);
    const [version] = await db
      .select({ id: schema.agentVersions.id })
      .from(schema.agentVersions)
      .where(eq(schema.agentVersions.agentId, agentId));
    await db
      .update(agents)
      .set({ draftVersionId: version?.id, draftConnectionId: CODEX_CONNECTION })
      .where(eq(agents.id, agentId));

    expect(await purgeStoredCodex(db)).toMatchObject({
      sessions: 0,
      releases: 0,
      connections: 0,
      drafts: 0,
      failed: 0,
    });
    expect(await db.select({ id: sessions.id }).from(sessions)).toEqual([
      { id: session },
    ]);
    const [agent] = await db
      .select({ draft: agents.draftConnectionId })
      .from(agents)
      .where(eq(agents.id, agentId));
    expect(agent?.draft).toBe(CODEX_CONNECTION);
  });

  test("an agent's Codex sessions go a batch per transaction, its releases after them", async () => {
    const workspaceId = randomUUID();
    const codex = await codexRelease(workspaceId);
    const agentId = await agentOf(codex);
    for (let n = 0; n < 3; n++) {
      await startSession(workspaceId, codex, CODEX_MODEL);
    }
    let transactions = 0;
    let failAt = 3;
    const counted = new Proxy(db, {
      get(target, key, receiver) {
        if (key !== "transaction") return Reflect.get(target, key, receiver);
        return (...args: Parameters<typeof db.transaction>) => {
          transactions += 1;
          if (transactions === failAt) {
            return Promise.reject(new Error("the second batch fails"));
          }
          return target.transaction(...args);
        };
      },
    });

    // After the agents are found, the first batch commits; the second fails
    // before the releases' turn.
    const first = await purgeStoredCodex(counted, { batchSize: 1 });
    expect(first).toMatchObject({
      agents: 1,
      sessions: 1,
      releases: 0,
      failed: 1,
      failures: { Error: 1 },
    });
    expect(await db.select({ id: sessions.id }).from(sessions)).toHaveLength(2);
    const [still] = await db
      .select({ active: agents.activeReleaseId })
      .from(agents)
      .where(eq(agents.id, agentId));
    expect(still?.active).toBe(codex);

    transactions = 0;
    failAt = 0;
    const rest = await purgeStoredCodex(counted, { batchSize: 1 });
    expect(rest).toMatchObject({
      agents: 1,
      sessions: 2,
      releases: 1,
      failed: 0,
    });
    // The agents found, two session batches, a release chunk, the
    // releaseless pass, the connections.
    expect(transactions).toBe(6);
    expect(await db.select().from(sessions)).toEqual([]);
    expect(await rowsNaming(releaseFks(), [codex])).toEqual({});
  });

  test("a batch that times out goes again at half the size", async () => {
    const workspaceId = randomUUID();
    const codex = await codexRelease(workspaceId);
    for (let n = 0; n < 3; n++) {
      await startSession(workspaceId, codex, CODEX_MODEL);
    }
    const run = timingOut((n) => n === 2);
    expect(await purgeStoredCodex(run.db, { batchSize: 4 })).toMatchObject({
      agents: 1,
      sessions: 3,
      releases: 1,
      failed: 0,
    });
    // The agents found, the timed-out batch of four, two at a time after
    // it, a release chunk, the releaseless pass, the connections.
    expect(run.transactions()).toBe(7);
    expect(await db.select().from(sessions)).toEqual([]);
  });

  test("an agent whose batch times out even at one session fails alone; the next agent goes", async () => {
    const workspaceId = randomUUID();
    const releases = [
      await codexRelease(workspaceId),
      await codexRelease(workspaceId),
    ];
    for (const release of releases) {
      await startSession(workspaceId, release, CODEX_MODEL);
    }
    const [slow, other] = (
      await Promise.all(
        releases.map(async (release) => ({
          release,
          agentId: await agentOf(release),
        })),
      )
    ).sort((a, b) => a.agentId.localeCompare(b.agentId));
    // The first agent's batches of four, two and one all time out.
    const run = timingOut((n) => n >= 2 && n <= 4);
    expect(await purgeStoredCodex(run.db, { batchSize: 4 })).toMatchObject({
      agents: 1,
      sessions: 1,
      releases: 1,
      failed: 1,
      failures: { "57014": 1 },
    });
    expect(
      (await db.select({ id: agentReleases.id }).from(agentReleases)).map(
        ({ id }) => id,
      ),
    ).toContain(slow?.release ?? "");
    expect(await rowsNaming(releaseFks(), [other?.release ?? ""])).toEqual({});
  });

  test("an agent's Codex releases go a chunk per transaction, shrinking on a timeout", async () => {
    const workspaceId = randomUUID();
    const codex = await codexRelease(workspaceId);
    const agentId = await agentOf(codex);
    const more = [];
    for (let n = 0; n < 4; n++) more.push(await copyRelease(codex));
    for (const releaseId of [codex, ...more.slice(0, 2)]) {
      await activation({ workspaceId, agentId, releaseId });
    }
    let timedOut = false;
    const run = hooked((statement) => {
      if (!timedOut && statement.startsWith('DELETE FROM "agent_releases"')) {
        timedOut = true;
        throw timeout();
      }
    });

    expect(await purgeStoredCodex(run.db, { batchSize: 4 })).toMatchObject({
      agents: 1,
      releases: 5,
      activationEvents: 3,
      failed: 0,
    });
    // The session phase, the chunk of four that timed out, then two, two
    // and one: the agent locked again in each.
    expect(agentLocks(run.statements)).toBe(5);
    expect(await rowsNaming(releaseFks(), [codex, ...more])).toEqual({});
    const [agent] = await db
      .select({ active: agents.activeReleaseId })
      .from(agents)
      .where(eq(agents.id, agentId));
    expect(agent?.active).toBeNull();
  });

  test("a Codex session added before the releases' turn sends the agent back to its sessions", async () => {
    const workspaceId = randomUUID();
    const codex = await codexRelease(workspaceId);
    let transactions = 0;
    let late = "";
    const run = new Proxy(db, {
      get(target, key, receiver) {
        if (key !== "transaction") return Reflect.get(target, key, receiver);
        return async (...args: Parameters<typeof db.transaction>) => {
          transactions += 1;
          // The agents found, its (empty) session batch, then the first
          // release chunk: an older image starts a session just before it.
          if (transactions === 3) {
            late = await startSession(workspaceId, codex, CODEX_MODEL);
          }
          return target.transaction(...args);
        };
      },
    });
    expect(await purgeStoredCodex(run)).toMatchObject({
      sessions: 1,
      releases: 1,
      failed: 0,
    });
    expect(late).not.toBe("");
    expect(await rowsNaming(sessionFks(), [late])).toEqual({});
    expect(await rowsNaming(releaseFks(), [codex])).toEqual({});
  });

  test("Codex sessions still arriving after the agent went back once count as failed; the next run purges them", async () => {
    const workspaceId = randomUUID();
    const codex = await codexRelease(workspaceId);
    let transactions = 0;
    const late: string[] = [];
    const run = new Proxy(db, {
      get(target, key, receiver) {
        if (key !== "transaction") return Reflect.get(target, key, receiver);
        return async (...args: Parameters<typeof db.transaction>) => {
          transactions += 1;
          // The agents found, its (empty) session batch, a release chunk,
          // the session batch again, the release chunk again: an older
          // image starts a session just before each release chunk.
          if (transactions === 3 || transactions === 5) {
            late.push(await startSession(workspaceId, codex, CODEX_MODEL));
          }
          return target.transaction(...args);
        };
      },
    });
    expect(await purgeStoredCodex(run)).toMatchObject({
      agents: 1,
      sessions: 1,
      releases: 0,
      failed: 1,
      failures: { CodexSessionsArriving: 1 },
    });
    expect(late).toHaveLength(2);
    expect(await rowsNaming(sessionFks(), [late[0] ?? ""])).toEqual({});

    expect(await purgeStoredCodex(db)).toMatchObject({
      sessions: 1,
      releases: 1,
      failed: 0,
    });
    expect(await rowsNaming(sessionFks(), late)).toEqual({});
    expect(await rowsNaming(releaseFks(), [codex])).toEqual({});
  });

  test("a timeout after the agent lock and some deletes rolls the whole batch back; each try locks again", async () => {
    const workspaceId = randomUUID();
    const codex = await codexRelease(workspaceId);
    const session = await startSession(workspaceId, codex, CODEX_MODEL);
    await ranOnce(session, CODEX_MODEL);
    const before = await rowsNaming(sessionFks(), [session]);
    expect(Object.keys(before).length).toBeGreaterThan(3);
    // The session row itself goes last in its batch, after its children.
    const run = hooked((statement) => {
      if (statement.startsWith('DELETE FROM "sessions" WHERE "id" IN')) {
        throw timeout();
      }
    });

    expect(await purgeStoredCodex(run.db, { batchSize: 4 })).toMatchObject({
      sessions: 0,
      releases: 0,
      childRows: 0,
      failed: 1,
      failures: { "57014": 1 },
    });
    // Tried at four, two and one, each a transaction of its own.
    expect(agentLocks(run.statements)).toBe(3);
    expect(await rowsNaming(sessionFks(), [session])).toEqual(before);
    expect(await db.select({ id: sessions.id }).from(sessions)).toEqual([
      { id: session },
    ]);

    expect(await purgeStoredCodex(db)).toMatchObject({
      sessions: 1,
      releases: 1,
      failed: 0,
    });
  });

  test("finding the agents runs under the pass's timeout; a timeout there leaves the agents and still deletes the connections", async () => {
    const w = await world();
    const run = hooked((statement) => {
      if (statement.includes('SELECT DISTINCT r."agent_id"')) throw timeout();
    });
    expect(await purgeStoredCodex(run.db)).toMatchObject({
      agents: 0,
      releases: 0,
      sessions: 0,
      activationEvents: 0,
      connections: 1,
      credentials: 1,
      drafts: 1,
      childRows: 0,
      failed: 1,
      failures: { "57014": 1 },
    });
    expect(
      await db
        .select({ id: providerConnections.id })
        .from(providerConnections)
        .where(eq(providerConnections.id, CODEX_CONNECTION)),
    ).toEqual([]);
    const timeoutAt = run.statements.findIndex((statement) =>
      statement.startsWith("SET LOCAL statement_timeout"),
    );
    const findAt = run.statements.findIndex((statement) =>
      statement.includes('SELECT DISTINCT r."agent_id"'),
    );
    expect(timeoutAt).toBeGreaterThanOrEqual(0);
    expect(timeoutAt).toBeLessThan(findAt);
    expect(await db.select({ id: sessions.id }).from(sessions)).toHaveLength(3);

    // The next run finds the agents and purges what the failed one left,
    // the connection already gone.
    expect(await purgeStoredCodex(db)).toMatchObject({
      agents: 2,
      releases: 2,
      sessions: 2,
      connections: 0,
      failed: 0,
    });
    expect(await rowsNaming(sessionFks(), [w.codexSession])).toEqual({});
    expect(await rowsNaming(releaseFks(), [w.codex, w.moved])).toEqual({});
    expect(await db.select({ id: sessions.id }).from(sessions)).toEqual([
      { id: w.claudeSession },
    ]);
  });

  test("tool descriptions go; an exchange still holding budget stays until the reconciler and an operator end it", async () => {
    const w = await world();
    for (const session of [w.codexSession, w.claudeSession]) {
      await db.insert(schema.toolDescriptions).values({
        sessionId: session,
        name: "Bash",
        description: "Runs a command",
        eventId: 1,
      });
    }
    const operator = await person(db, w.workspaceId, "admin");
    const [attempt] = await db
      .select({ id: schema.attempts.id })
      .from(schema.attempts)
      .where(eq(schema.attempts.sessionId, w.codexSession));
    const exchange = async (
      budget: boolean,
      released: boolean,
    ): Promise<string> => {
      const exchangeId = `exch-${randomUUID()}`;
      let account: string | null = null;
      if (budget) {
        await createBudgetLedger(db).reserve({
          callId: exchangeId,
          workspaceId: w.workspaceId,
          choice: {
            rootKind: "user",
            owner: { kind: "user", userId: operator.actor?.userId ?? "" },
          },
          reserve: { costUsd: 2, tokens: 200 },
          unmetered: false,
        });
        const [held] = await db
          .select({ accountId: schema.budgetReservations.accountId })
          .from(schema.budgetReservations)
          .where(eq(schema.budgetReservations.callId, exchangeId));
        account = held?.accountId ?? null;
      }
      await db.insert(schema.providerExchanges).values({
        exchangeId,
        sessionId: w.codexSession,
        attemptId: attempt?.id ?? "",
        reserve: { model: CODEX_MODEL } as never,
        leaseExpiresAt: new Date(Date.now() - 60_000),
        releasedAt: released ? new Date() : null,
        ...(budget
          ? {
              budgetRootKind: "user" as const,
              budgetAccountId: account as never,
            }
          : {}),
      });
      return exchangeId;
    };
    const held = await exchange(true, false);
    await exchange(false, false);
    await exchange(false, true);
    const reserved = async () => {
      const [account] = await db
        .select({
          costUsd: schema.budgetAccounts.reservedCostUsd,
          tokens: schema.budgetAccounts.reservedTokens,
        })
        .from(schema.budgetAccounts);
      return account;
    };
    expect(await reserved()).toEqual({ costUsd: 2, tokens: 200 });

    await purgeStoredCodex(db);

    expect(
      (
        await db
          .select({ sessionId: schema.toolDescriptions.sessionId })
          .from(schema.toolDescriptions)
      ).map(({ sessionId }) => sessionId),
    ).toEqual([w.claudeSession]);
    expect(
      (
        await db
          .select({ id: schema.providerExchanges.exchangeId })
          .from(schema.providerExchanges)
      ).map(({ id }) => id),
    ).toEqual([held]);
    expect(await reserved()).toEqual({ costUsd: 2, tokens: 200 });

    // Past its lease the reconciler marks the hold's end unknown, its
    // session gone or not, and an operator's resolve takes it off.
    expect(
      await reconcileProviderExchanges(db, { limit: 10, dryRun: false }),
    ).toMatchObject({ unknown: 1 });
    const resolved = await resolveUnknownBudget(db, {
      callIds: [held],
      by: `${operator.actor?.userId}@example.invalid`,
      resolution: "refunded",
      reason: "its Codex session was deleted",
      dryRun: false,
      runId: randomUUID(),
    });
    expect(resolved).toMatchObject({
      outcome: "resolved",
      lines: [{ callId: held, outcome: "resolved" }],
    });
    expect(await reserved()).toEqual({ costUsd: 0, tokens: 0 });
  });
});

describe("receipts naming a purged row", () => {
  test("are kept, and read as a receipt or a clean refusal, never an error", async () => {
    const w = await world();
    const connectionReceipt = randomUUID();
    await db.insert(receipts).values({
      id: connectionReceipt,
      ownerId: w.workspaceId,
      operation: "set_settings_credential",
      targetRef: {
        resource: { kind: "workspace", id: w.workspaceId },
        workspace_id: w.workspaceId,
      },
      status: "succeeded",
      result: { connection_id: CODEX_CONNECTION, last4: "abcd" },
    });
    const sessionReceipts = (
      await db
        .select({ id: receipts.id })
        .from(receipts)
        .where(
          sql`${receipts.targetRef}->>'session_id' IN (${w.codexSession}, ${w.movedSession})`,
        )
    ).map(({ id }) => id);
    expect(sessionReceipts).toHaveLength(2);
    const kept = [...sessionReceipts, connectionReceipt];
    const before = await db.select().from(receipts);

    await purgeStoredCodex(db);

    expect(await db.select().from(receipts)).toEqual(before);
    const unreachable = new Proxy(
      {},
      {
        get: () => () => {
          throw new Error("unexpected call");
        },
      },
    ) as never;
    const service = createSessionService({
      place: { observe: async () => {} },
      authorization: createAuthorizationPolicy({
        agents: createDatabaseAgentAuthority(db),
      }),
      reader: createPostgresSessionReader(db),
      inputs: unreachable,
      controls: unreachable,
      catalog: unreachable,
      limits: unreachable,
    });
    // The owner's key reads each receipt as it was written.
    for (const id of kept) {
      expect((await service.getReceipt(testCaller(w.workspaceId), id)).id).toBe(
        id,
      );
    }
    // A key bound to the agent whose session is gone is refused cleanly.
    const agentKey = createSessionService({
      place: { observe: async () => {} },
      authorization: createAuthorizationPolicy({
        identity: {
          reread: async (subject) => ({
            status: "ok",
            principal: subject.principal,
            keyAgentId: await agentIdBefore(w.codex),
          }),
        },
        agents: createDatabaseAgentAuthority(db),
      }),
      reader: createPostgresSessionReader(db),
      inputs: unreachable,
      controls: unreachable,
      catalog: unreachable,
      limits: unreachable,
    });
    for (const id of sessionReceipts) {
      const refused = await agentKey
        .getReceipt(testCaller(w.workspaceId), id)
        .then(
          () => null,
          (error: unknown) => error,
        );
      expect(refused).toBeInstanceOf(SessionServiceError);
      expect(refused).toMatchObject({ code: "FORBIDDEN" });
    }
    const page = await createPostgresAuditLogReader(db).page(
      w.workspaceId,
      {},
      undefined,
      100,
    );
    expect(
      page.items
        .filter((item) => kept.includes(item.id))
        .map((item) => item.id)
        .sort(),
    ).toEqual([...kept].sort());
  });
});
