import { brandedAttemptIdSchema, type WorkerScope } from "@werft-ai/contracts";
import {
  type CommandSource,
  type EnvironmentRun,
  mergeWerftConfigs,
  repositoryHandover,
} from "@werft-ai/platform";
import { and, desc, eq, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  apiConnectionFields,
  attempts,
  sessionRepositoryCommands as commands,
  sessions,
  turns,
} from "../schema.ts";
import { sessionRepositoryInputs } from "./repository-inputs.ts";
import { recordEvent } from "./session-events.ts";

/** Include disabled connections too. Nothing here can open a connection's key. */
export async function connectionEnvironmentNames(
  db: Database,
  workspaceId: string,
) {
  const rows = await db
    .select({ name: apiConnectionFields.envName })
    .from(apiConnectionFields)
    .where(eq(apiConnectionFields.workspaceId, workspaceId));
  return new Set(rows.map((row) => row.name));
}

function currentAttempt(scope: WorkerScope) {
  return and(
    eq(attempts.id, scope.attempt_id),
    eq(attempts.sessionId, scope.session_id),
    eq(attempts.leaseEpoch, scope.lease_epoch),
    eq(attempts.executionGeneration, scope.execution_generation),
    eq(attempts.authRevision, scope.auth_revision),
    isNull(attempts.endedAt),
    sql`${attempts.leaseExpiresAt} > now()`,
    eq(sessions.leaseEpoch, scope.lease_epoch),
    eq(sessions.executionGeneration, scope.execution_generation),
    eq(sessions.authRevision, scope.auth_revision),
  );
}

async function sources(db: Database, sessionId: string) {
  const { repositories } = await sessionRepositoryInputs(
    db,
    sessionId,
    new Date(0),
  );
  return repositories.flatMap(({ repositoryId, good }) =>
    good ? [{ repositoryId, ...good }] : [],
  );
}

/** The gate has already refreshed the branches. Keep only capability flags on the attempt. */
export async function claimRepositoryEnvironment(
  db: Database,
  scope: WorkerScope,
  acceptsEnvironment: boolean,
  reportsResults: boolean,
) {
  return db.transaction(async (tx) => {
    const [session] = await tx
      .select({ workspaceId: sessions.workspaceId })
      .from(sessions)
      .innerJoin(attempts, eq(attempts.sessionId, sessions.id))
      .where(currentAttempt(scope))
      .for("update", { of: sessions });
    if (!session?.workspaceId) return {};
    await tx
      .update(attempts)
      .set({
        acceptsSessionEnvironment: acceptsEnvironment,
        reportsRepositoryCommands: reportsResults,
      })
      .where(eq(attempts.id, scope.attempt_id));
    if (!acceptsEnvironment) return {};
    const configs = await sources(tx, scope.session_id);
    if (!configs.length) return {};
    const connectionNames = await connectionEnvironmentNames(
      tx,
      session.workspaceId,
    );
    const { env } = mergeWerftConfigs(configs, { connectionNames });
    const entries = Object.entries(env).map(([name, value]) => ({
      name,
      value,
      source: "repository_file" as const,
    }));
    return entries.length ? { session_environment: entries } : {};
  });
}

export async function commandHistory(
  db: Database,
  sessionId: string,
  repositoryId: string,
  before?: number,
) {
  const latest = await db
    .select()
    .from(commands)
    .where(
      and(
        eq(commands.sessionId, sessionId),
        eq(commands.repositoryId, repositoryId),
        before === undefined ? undefined : lt(commands.turnId, before),
      ),
    )
    .orderBy(desc(commands.turnId));
  const runs: EnvironmentRun[] = [];
  for (const row of latest) {
    if (!row.outcome || (row.outcome === "no_result" && !row.canReport))
      continue;
    runs.push({
      environmentHash: row.configHash,
      moment: row.moment,
      result:
        row.outcome === "succeeded"
          ? { ran: true }
          : { ran: false, reason: row.outcome },
    });
    if (runs.length === 3) break;
  }
  return { handedOver: latest.length > 0, runs: runs.reverse() };
}

/** Called for a fenced delivery, never for the stored human message. */
export async function repositoryTurnInstructions(
  db: Database,
  scope: WorkerScope,
  sequence: number,
  attachment?: string,
) {
  return db.transaction(async (tx) => {
    const sessionId = scope.session_id;
    const [current] = await tx
      .select({
        workspaceId: sessions.workspaceId,
        checkpoint: sessions.checkpointRevision,
        spec: sessions.specSource,
        acceptsEnvironment: attempts.acceptsSessionEnvironment,
        reportsResults: attempts.reportsRepositoryCommands,
        turn: turns.id,
      })
      .from(sessions)
      .innerJoin(attempts, eq(attempts.sessionId, sessions.id))
      .innerJoin(
        turns,
        and(eq(turns.sessionId, sessions.id), eq(turns.attemptId, attempts.id)),
      )
      .where(
        and(
          currentAttempt(scope),
          eq(turns.sequence, sequence),
          isNull(turns.endedAt),
        ),
      )
      .for("update", { of: sessions });
    if (!current?.workspaceId) return null;
    const [previous] = await tx
      .select({ attempt: turns.attemptId })
      .from(turns)
      .where(
        and(
          eq(turns.sessionId, sessionId),
          lt(turns.sequence, sequence),
          isNotNull(turns.attemptId),
        ),
      )
      .orderBy(desc(turns.sequence))
      .limit(1);
    if (!attachment && previous?.attempt === scope.attempt_id) return null;
    const configs = await sources(tx, sessionId);
    if (!configs.length) return null;
    const inputs: CommandSource[] = [];
    for (const source of configs)
      inputs.push({
        ...source,
        ...(await commandHistory(
          tx,
          sessionId,
          source.repositoryId,
          current.turn,
        )),
      });
    const connectionNames = await connectionEnvironmentNames(
      tx,
      current.workspaceId,
    );
    const tools = current.spec?.tools;
    const result = repositoryHandover(inputs, {
      connectionNames,
      destination: attachment
        ? { kind: "attachment", repositoryId: attachment }
        : {
            kind: "worker",
            attemptId: brandedAttemptIdSchema.parse(scope.attempt_id),
            previousTurnAttemptId: previous?.attempt
              ? brandedAttemptIdSchema.parse(previous.attempt)
              : null,
            acceptsEnvironment: current.acceptsEnvironment,
            sessionHasSavedCopy: current.checkpoint !== null,
          },
      shell: Array.isArray(tools) && tools.includes("Bash"),
      reportsResults: current.reportsResults,
    });
    const now = await dbNow(tx);
    for (const delivery of result.deliveries) {
      const { repositoryId, commit, moment, environmentHash } = delivery;
      const inserted = await tx
        .insert(commands)
        .values({
          sessionId,
          repositoryId,
          turnId: current.turn,
          attemptId: scope.attempt_id,
          moment,
          configCommit: commit,
          configHash: environmentHash,
          canReport: current.reportsResults,
        })
        .onConflictDoNothing()
        .returning({ id: commands.repositoryId });
      if (!inserted.length) continue;
      await recordEvent(tx, {
        sessionId,
        turnRowId: current.turn,
        type: "system",
        now,
        payload: {
          type: "system",
          subtype: "repository_commands",
          repository: repositoryId,
          commit,
          moment,
          skipped: result.skippedEnv
            .filter((item) => item.repositoryId === repositoryId)
            .map((item) => item.reason),
        },
      });
    }
    return result.instructions;
  });
}
