import { brandedAttemptIdSchema, type WorkerScope } from "@werft-ai/contracts";
import {
  apiConnectionStandIn,
  type CommandSource,
  type EnvironmentRun,
  firstRepositoryStop,
  mergeWerftConfigs,
  type RepositoryCommandStore,
  repositoryHandover,
  type SecretKey,
} from "@werft-ai/platform";
import { and, desc, eq, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { agentIdOfRelease } from "../agents/index.ts";
import { dbNow } from "../db-clock.ts";
import { agentApiConnectionFields } from "../extensions/api-connections/agent-fields.ts";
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
import type { SessionThreadNotices } from "./thread-notices.ts";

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

/** A stand-in under each variable name of the agent's connections. */
async function connectionStandIns(
  db: Database,
  secretKey: SecretKey,
  of: { sessionId: string; workspaceId: string; agentId: string },
) {
  const fields = await agentApiConnectionFields(db, of);
  return fields.map((field) => ({
    name: field.envName,
    value: apiConnectionStandIn(
      secretKey,
      { sessionId: of.sessionId, ...field },
      field,
    ),
    source: "api_connection" as const,
  }));
}

/**
 * The gate has already refreshed the branches. Keep only capability flags on
 * the attempt. An installation with no secret key stores no connection key,
 * so it has no stand-in to hand out.
 */
export async function claimRepositoryEnvironment(
  db: Database,
  scope: WorkerScope,
  acceptsEnvironment: boolean,
  reportsResults: boolean,
  secretKey: SecretKey | null,
) {
  return db.transaction(async (tx) => {
    const [session] = await tx
      .select({
        workspaceId: sessions.workspaceId,
        agentId: agentIdOfRelease(sessions.agentReleaseId),
      })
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
    const standIns =
      secretKey === null || session.agentId === null
        ? []
        : await connectionStandIns(tx, secretKey, {
            sessionId: scope.session_id,
            workspaceId: session.workspaceId,
            agentId: session.agentId,
          });
    const configs = await sources(tx, scope.session_id);
    const connectionNames = configs.length
      ? await connectionEnvironmentNames(tx, session.workspaceId)
      : new Set<string>();
    const { env } = mergeWerftConfigs(configs, { connectionNames });
    const entries = [
      ...Object.entries(env).map(([name, value]) => ({
        name,
        value,
        source: "repository_file" as const,
      })),
      ...standIns,
    ];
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
    .select({
      canReport: commands.canReport,
      configHash: commands.configHash,
      moment: commands.moment,
      outcome: commands.outcome,
      ended: turns.endedAt,
      unknown: turns.outcomeUnknown,
    })
    .from(commands)
    .innerJoin(turns, eq(turns.id, commands.turnId))
    .where(
      and(
        eq(commands.sessionId, sessionId),
        eq(commands.repositoryId, repositoryId),
        before === undefined ? undefined : lt(commands.turnId, before),
      ),
    )
    .orderBy(commands.turnId);
  const runs: EnvironmentRun[] = [];
  for (const row of latest) {
    if (
      !row.ended ||
      row.unknown ||
      !row.outcome ||
      (row.outcome === "no_result" && !row.canReport)
    )
      continue;
    runs.push({
      environmentHash: row.configHash,
      moment: row.moment,
      result:
        row.outcome === "succeeded"
          ? { ran: true }
          : { ran: false, reason: row.outcome },
    });
  }
  return { handedOver: latest.length > 0, runs };
}

type Grant = Parameters<RepositoryCommandStore["available"]>[0];

function activeDeliveries(db: Database, grant: Grant) {
  return db
    .select({
      repository: commands.repositoryId,
      turn: commands.turnId,
      result: commands.outcome,
    })
    .from(sessions)
    .innerJoin(attempts, eq(attempts.sessionId, sessions.id))
    .innerJoin(
      turns,
      and(eq(turns.sessionId, sessions.id), eq(turns.attemptId, attempts.id)),
    )
    .innerJoin(
      commands,
      and(
        eq(commands.sessionId, sessions.id),
        eq(commands.attemptId, attempts.id),
        eq(commands.turnId, turns.id),
      ),
    )
    .where(
      and(
        eq(sessions.id, grant.sessionId),
        eq(attempts.id, grant.attemptId),
        eq(attempts.leaseEpoch, sessions.leaseEpoch),
        eq(attempts.authRevision, sessions.authRevision),
        eq(attempts.executionGeneration, sessions.executionGeneration),
        isNull(attempts.endedAt),
        sql`${attempts.leaseExpiresAt} > clock_timestamp()`,
        eq(attempts.reportsRepositoryCommands, true),
        eq(commands.canReport, true),
        eq(turns.status, "running"),
        isNull(turns.endedAt),
      ),
    );
}

export function createPostgresRepositoryCommandStore(
  db: Database,
): RepositoryCommandStore {
  return {
    async available(grant) {
      return (await activeDeliveries(db, grant).limit(1)).length > 0;
    },
    record(grant, input) {
      return db.transaction(async (tx) => {
        // Recheck after waiting for a concurrent report or finalization.
        await tx
          .select({ id: sessions.id })
          .from(sessions)
          .where(eq(sessions.id, grant.sessionId))
          .for("update");
        // Keep arbitrary tool arguments out of SQL parameters and query logs.
        const row = (await activeDeliveries(tx, grant)).find(
          (item) => item.repository === input.repository,
        );
        if (!row || row.result === "no_result") return null;
        if (row.result)
          return row.result === "command_failed" ? "failed" : row.result;
        await tx
          .update(commands)
          .set({
            outcome:
              input.outcome === "failed" ? "command_failed" : input.outcome,
            reportedAt: await dbNow(tx),
          })
          .where(
            and(
              eq(commands.sessionId, grant.sessionId),
              eq(commands.repositoryId, row.repository),
              eq(commands.turnId, row.turn),
              eq(commands.attemptId, grant.attemptId),
              isNull(commands.outcome),
            ),
          );
        return input.outcome;
      });
    },
  };
}

/** The fenced finalizer owns the session lock and closes each turn once. */
export async function finishRepositoryCommands(
  tx: Database,
  notices: Pick<SessionThreadNotices, "enqueueRepositoryStop">,
  input: { sessionId: string; turnId: number; attemptId: string; now: Date },
) {
  const { sessionId, turnId, attemptId, now } = input;
  const deliveries = await tx
    .select()
    .from(commands)
    .where(
      and(
        eq(commands.sessionId, sessionId),
        eq(commands.turnId, turnId),
        eq(commands.attemptId, attemptId),
      ),
    );
  for (const row of deliveries) {
    const { repositoryId: repository, moment } = row;
    const outcome = row.outcome ?? "no_result";
    if (!row.outcome)
      await tx
        .update(commands)
        .set({ outcome, reportedAt: now })
        .where(
          and(
            eq(commands.sessionId, sessionId),
            eq(commands.repositoryId, repository),
            eq(commands.turnId, turnId),
          ),
        );
    await recordEvent(tx, {
      sessionId,
      turnRowId: turnId,
      type: "system",
      now,
      payload: {
        type: "system",
        subtype: "repository_command_result",
        repository,
        moment,
        outcome,
      },
    });
    if (!row.canReport || outcome === "succeeded") continue;
    const { runs } = await commandHistory(tx, sessionId, repository);
    if (!firstRepositoryStop(runs)) continue;
    await recordEvent(tx, {
      sessionId,
      turnRowId: turnId,
      type: "system",
      now,
      payload: {
        type: "system",
        subtype: "repository_commands_stopped",
        repository,
        reason: outcome,
      },
    });
    await notices.enqueueRepositoryStop(tx, {
      sessionId,
      repository,
      reason: outcome,
    });
  }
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
