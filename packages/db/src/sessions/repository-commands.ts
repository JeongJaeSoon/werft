import {
  type AttachedEnvironmentResponse,
  BEFORE_INPUT_TURN_REASONS,
  brandedAttemptIdSchema,
  GITHUB_STAND_IN_NAMES,
  type WorkerScope,
} from "@werft-ai/contracts";
import {
  apiConnectionNote,
  apiConnectionStandIn,
  apiConnectionStandInKey,
  type ClaimInput,
  type CommandSource,
  type EnvironmentRun,
  firstRepositoryStop,
  githubStandIn,
  mergeWerftConfigs,
  type RepositoryCommandStore,
  repositoryHandover,
  type SecretBox,
  usableEnv,
  type WorkerBinding,
  type WorkerFence,
} from "@werft-ai/platform";
import { sanitizeText } from "@werft-ai/system";
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { agentIdOfRelease } from "../agents/index.ts";
import { dbNow } from "../db-clock.ts";
import {
  agentApiConnectionFields,
  apiConnectionAddresses,
  envNameUnusable,
} from "../extensions/index.ts";
import {
  causeIsLookAround,
  causeOfTurn,
  sessionLendsGitHub,
} from "../github/index.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  apiConnectionFields,
  sessionRepositoryAttachments as attachments,
  attempts,
  sessionRepositoryCommands as commands,
  sessions,
  turns,
} from "../schema.ts";
import {
  mayHaveRepositories,
  sessionRepositoryInputs,
} from "./repository-inputs.ts";
import { recordEvent } from "./session-events.ts";
import type { SessionThreadNotices } from "./thread-notices.ts";

/**
 * The workspace's connections' names and the agent's own, disabled ones too.
 * Nothing here can open a connection's key.
 */
async function connectionEnvironmentNames(
  db: Database,
  workspaceId: string,
  agentId: string | null,
) {
  const rows = await db
    .select({ name: apiConnectionFields.envName })
    .from(apiConnectionFields)
    .where(
      and(
        eq(apiConnectionFields.workspaceId, workspaceId),
        agentId === null
          ? isNull(apiConnectionFields.agentId)
          : or(
              isNull(apiConnectionFields.agentId),
              eq(apiConnectionFields.agentId, agentId),
            ),
      ),
    );
  return new Set(rows.map((row) => row.name));
}

type AttemptScope = Omit<WorkerScope, "turn_id">;

export const fenceScope = (fence: WorkerFence): AttemptScope => ({
  session_id: fence.sessionId,
  attempt_id: fence.attemptId,
  lease_epoch: fence.leaseEpoch,
  execution_generation: fence.executionGeneration,
  auth_revision: fence.authRevision,
});

/** A claim's binding with the values its worker sets, in the claim's transaction. */
export async function withSessionEnvironment(
  tx: Database,
  input: ClaimInput,
  binding: WorkerBinding,
  standInKey: Buffer | null,
): Promise<WorkerBinding> {
  const repositoryOnWire = await claimRepositoryEnvironment(
    tx,
    fenceScope(binding),
    input.sessionEnvironment === true,
    input.reportsRepositoryCommands === true,
    standInKey,
    input.attachedEnvironment === true,
    input.checksFiles === true,
  );
  return { ...binding, repositoryOnWire };
}

/**
 * The message as handed to the worker; the stored one is unchanged. Judged
 * once the turn is this attempt's. Without a secret key the claim made no
 * stand-in, so there is none to tell of.
 */
export async function withRepositoryInstructions(
  tx: Database,
  fence: WorkerFence,
  turn: { sequence: number },
  {
    message,
    secretKey = null,
  }: { message: string; secretKey?: SecretBox | null | undefined },
) {
  const scope = fenceScope(fence);
  const told = await turnToTell(tx, scope, turn.sequence);
  if (!told) return message;
  return [
    secretKey === null ? null : await connectionLines(tx, told),
    await repositoryLines(tx, scope, told),
    message,
  ]
    .filter((part) => part !== null && part !== "")
    .join("\n\n");
}

/** A turn whose input never reached the engine says nothing about the commands. */
export async function finishTurnRepositoryCommands(
  tx: Database,
  notices: Pick<SessionThreadNotices, "enqueueRepositoryStop">,
  fence: WorkerFence,
  terminal: { id: number } | undefined,
  { reason, now }: { reason: string | null; now: Date },
) {
  if (
    !terminal ||
    (BEFORE_INPUT_TURN_REASONS as readonly (string | null)[]).includes(reason)
  )
    return;
  await finishRepositoryCommands(tx, notices, {
    sessionId: fence.sessionId,
    turnId: terminal.id,
    attemptId: fence.attemptId,
    now,
  });
}

export function currentAttempt(scope: AttemptScope) {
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

/** What a worker tells its repositories' servers apart by. */
export async function sessionStartCommands(db: Database, sessionId: string) {
  const [repositories] = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(eq(sessions.id, sessionId), mayHaveRepositories));
  if (!repositories) return [];
  // Only what a resume runs again is safe to stop without a word.
  return (await sources(db, sessionId)).flatMap(({ config }) =>
    config.start.flatMap(({ run, when }) =>
      when !== "on_request" && when.includes("resume") ? [run] : [],
    ),
  );
}

/**
 * The fields of the agent's connections whose variables a session gets. A name
 * registered before it was blocked is left out here; the connection list says
 * which.
 */
async function heldConnectionFields(
  db: Database,
  of: { workspaceId: string; agentId: string },
) {
  const fields = await agentApiConnectionFields(db, of);
  return fields.filter((field) => !envNameUnusable(field.envName));
}

/** A stand-in under each variable name of the agent's connections. */
async function connectionStandIns(
  db: Database,
  standInKey: Buffer,
  of: { sessionId: string; workspaceId: string; agentId: string },
) {
  const fields = await heldConnectionFields(db, of);
  return fields.map((field) => ({
    name: field.envName,
    value: apiConnectionStandIn(
      standInKey,
      { sessionId: of.sessionId, ...field },
      field,
    ),
    source: "api_connection" as const,
  }));
}

/** What the turn says of the stand-ins its worker's claim set. */
async function connectionLines(db: Database, turn: ToldTurn) {
  const { workspaceId, agentId } = turn;
  if (agentId === null || !turn.valuesSet || !turn.shell) return null;
  const fields = await heldConnectionFields(db, { workspaceId, agentId });
  if (fields.length === 0) return null;
  const addresses = await apiConnectionAddresses(
    db,
    fields.map(({ connectionId }) => connectionId),
  );
  return apiConnectionNote(
    fields.map((field) => ({
      ...field,
      addresses: addresses.filter(
        ({ connectionId }) => connectionId === field.connectionId,
      ),
    })),
  );
}

/**
 * A look-around run only reads, so it gets neither the repositories' commands
 * nor their values. Both delivery paths ask here.
 */
async function isLookAroundTurn(
  db: Database,
  sessionId: string,
  sequence: number,
) {
  const [session] = await db
    .select({ agentId: agentReleases.agentId })
    .from(sessions)
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .where(eq(sessions.id, sessionId));
  if (!session) return false;
  const cause = await causeOfTurn(db, { sessionId, turn: { sequence } });
  return causeIsLookAround(db, cause, session.agentId);
}

/**
 * What a claim's stand-ins are made with; null for one that takes none. Asked
 * for before the claim's transaction, which holds rows while it runs.
 */
export const claimStandInKey = async (
  box: SecretBox | null | undefined,
  { sessionEnvironment }: Pick<ClaimInput, "sessionEnvironment">,
): Promise<Buffer | null> =>
  box && sessionEnvironment === true ? apiConnectionStandInKey(box) : null;

/**
 * The gate has already refreshed the branches. Keep only capability flags on
 * the attempt. An installation with no secret key stores no connection key,
 * so it has no `standInKey` and no stand-in to hand out.
 */
export async function claimRepositoryEnvironment(
  db: Database,
  scope: AttemptScope,
  acceptsEnvironment: boolean,
  reportsResults: boolean,
  standInKey: Buffer | null,
  setsAttached = false,
  checksFiles = false,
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
        setsAttachedEnvironment: setsAttached,
        checksFiles,
      })
      .where(eq(attempts.id, scope.attempt_id));
    if (!acceptsEnvironment) return {};
    const github =
      standInKey !== null && (await sessionLendsGitHub(tx, scope.session_id))
        ? GITHUB_STAND_IN_NAMES.map((name) => ({
            name,
            value: githubStandIn(standInKey, scope.session_id),
            source: "api_connection" as const,
          }))
        : [];
    // The turn this worker is about to be handed.
    const [next] = await tx
      .select({ sequence: turns.sequence })
      .from(turns)
      .where(and(eq(turns.sessionId, scope.session_id), isNull(turns.endedAt)))
      .orderBy(turns.sequence)
      .limit(1);
    // Its GitHub token only reads, as the run does.
    if (next && (await isLookAroundTurn(tx, scope.session_id, next.sequence)))
      return github.length ? { session_environment: github } : {};
    const standIns =
      standInKey === null || session.agentId === null
        ? []
        : await connectionStandIns(tx, standInKey, {
            sessionId: scope.session_id,
            workspaceId: session.workspaceId,
            agentId: session.agentId,
          });
    const configs = await sources(tx, scope.session_id);
    const connectionNames = configs.length
      ? await connectionEnvironmentNames(
          tx,
          session.workspaceId,
          session.agentId,
        )
      : new Set<string>();
    const { env } = mergeWerftConfigs(configs, { connectionNames });
    const entries = [
      ...Object.entries(env).map(([name, value]) => ({
        name,
        value,
        source: "repository_file" as const,
      })),
      ...standIns,
      ...github,
    ];
    return entries.length ? { session_environment: entries } : {};
  });
}

/**
 * Every repository attached under this attempt with the values its commands
 * may take, for the worker to set. One with none is listed too: while it is
 * checked out, no other repository's values apply.
 */
export async function attachedRepositoryEnvironment(
  db: Database,
  fence: WorkerFence,
): Promise<AttachedEnvironmentResponse["repositories"]> {
  const { sessionId, attemptId } = fence;
  const [current] = await db
    .select({
      workspaceId: sessions.workspaceId,
      agentId: agentIdOfRelease(sessions.agentReleaseId),
      sequence: turns.sequence,
    })
    .from(sessions)
    .innerJoin(attempts, eq(attempts.sessionId, sessions.id))
    .innerJoin(
      turns,
      and(eq(turns.sessionId, sessions.id), eq(turns.attemptId, attempts.id)),
    )
    .where(
      and(
        currentAttempt(fenceScope(fence)),
        eq(turns.status, "running"),
        isNull(turns.endedAt),
      ),
    );
  if (
    !current?.workspaceId ||
    (await isLookAroundTurn(db, sessionId, current.sequence))
  )
    return [];
  const attached = await db
    .select({ repositoryId: attachments.repositoryId })
    .from(attachments)
    .where(
      and(
        eq(attachments.sessionId, sessionId),
        eq(attachments.attemptId, attemptId),
        eq(attachments.status, "attached"),
      ),
    )
    .orderBy(attachments.requestedAt, attachments.repositoryId);
  if (!attached.length) return [];
  const connectionNames = await connectionEnvironmentNames(
    db,
    current.workspaceId,
    current.agentId,
  );
  const configs = await sources(db, sessionId);
  return attached.map(({ repositoryId }) => {
    const config = configs.find(
      (source) => source.repositoryId === repositoryId,
    )?.config;
    const { env } = usableEnv(config?.env ?? {}, { connectionNames });
    return { repository_id: repositoryId, env };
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
      status: turns.status,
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
  // Silence says nothing about a turn that did not run to its end.
  const unfinished = (row: (typeof latest)[number]) =>
    row.outcome === "no_result" &&
    (row.status !== "completed" || row.unknown === true);
  for (const row of latest) {
    // Neither counted nor starting the count over: silence that says nothing,
    // and a refusal, which is not a failed command.
    if (
      !row.ended ||
      !row.outcome ||
      row.outcome === "refused" ||
      unfinished(row) ||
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
  // The worker that goes on may never have run a delivery whose turn was
  // cut, parked or did not finish in silence, so it is not resumed from.
  return {
    handedOver: latest.some((row) => row.outcome !== null && !unfinished(row)),
    toldBefore: latest.length > 0,
    runs,
  };
}

type Grant = Parameters<RepositoryCommandStore["available"]>[0];

/** The grant's attempt, still holding its session, on a worker that reports. */
function reportingAttempt(grant: Grant) {
  return and(
    eq(sessions.id, grant.sessionId),
    eq(attempts.id, grant.attemptId),
    eq(attempts.leaseEpoch, sessions.leaseEpoch),
    eq(attempts.authRevision, sessions.authRevision),
    eq(attempts.executionGeneration, sessions.executionGeneration),
    isNull(attempts.endedAt),
    sql`${attempts.leaseExpiresAt} > clock_timestamp()`,
    eq(attempts.reportsRepositoryCommands, true),
  );
}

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
        reportingAttempt(grant),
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
    // Not tied to a delivery: an engine lists tools once, before its first
    // input. `record` is what requires one.
    async available(grant) {
      const rows = await db
        .select({ id: attempts.id })
        .from(sessions)
        .innerJoin(attempts, eq(attempts.sessionId, sessions.id))
        .where(reportingAttempt(grant))
        .limit(1);
      return rows.length > 0;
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
            reason:
              input.outcome === "refused" && input.reason?.trim()
                ? sanitizeText(input.reason.trim()).slice(0, 500)
                : null,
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
  if (!deliveries.length) return;
  const [turn] = await tx
    .select({ status: turns.status })
    .from(turns)
    .where(eq(turns.id, turnId));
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
    // No result was asked for, so there is none to record.
    if (!row.canReport) continue;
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
        ...(row.reason ? { reason: row.reason } : {}),
      },
    });
    const failed =
      outcome === "command_failed" ||
      (outcome === "no_result" && turn?.status === "completed");
    if (!failed) continue;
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
  scope: AttemptScope,
  sequence: number,
  attachment?: string,
) {
  return db.transaction(async (tx) => {
    const turn = await turnToTell(tx, scope, sequence, attachment);
    return turn ? repositoryLines(tx, scope, turn, attachment) : null;
  });
}

type ToldTurn = NonNullable<Awaited<ReturnType<typeof turnToTell>>>;

/**
 * The turn being handed over, until its worker's engine has had one that says
 * what the session starts with; null after that, and for a look-around run.
 */
async function turnToTell(
  tx: Database,
  scope: AttemptScope,
  sequence: number,
  attachment?: string,
) {
  const sessionId = scope.session_id;
  const [current] = await tx
    .select({
      workspaceId: sessions.workspaceId,
      agentId: agentIdOfRelease(sessions.agentReleaseId),
      checkpoint: sessions.checkpointRevision,
      spec: sessions.specSource,
      acceptsEnvironment: attempts.acceptsSessionEnvironment,
      reportsResults: attempts.reportsRepositoryCommands,
      setsAttached: attempts.setsAttachedEnvironment,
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
    // The next input comes here under its fence (lockFenceRows).
    .for("no key update", { of: sessions });
  if (!current?.workspaceId) return null;
  const earlier = attachment
    ? []
    : await tx
        .select({ sequence: turns.sequence, reason: turns.terminalReason })
        .from(turns)
        .where(
          and(
            eq(turns.sessionId, sessionId),
            eq(turns.attemptId, scope.attempt_id),
            lt(turns.sequence, sequence),
          ),
        )
        .orderBy(turns.sequence);
  // The engine has the commands once a turn that carries them reached it: a
  // look-around run's turn carries none.
  for (const turn of earlier) {
    if (
      !(BEFORE_INPUT_TURN_REASONS as readonly (string | null)[]).includes(
        turn.reason,
      ) &&
      !(await isLookAroundTurn(tx, sessionId, turn.sequence))
    )
      return null;
  }
  if (await isLookAroundTurn(tx, sessionId, sequence)) return null;
  // A claim for a look-around turn set no values, so a person who steps
  // into that session gets them as text.
  const [first] = earlier;
  const lacksValues =
    first !== undefined &&
    (await isLookAroundTurn(tx, sessionId, first.sequence));
  const tools = current.spec?.tools;
  return {
    ...current,
    workspaceId: current.workspaceId,
    shell: Array.isArray(tools) && tools.includes("Bash"),
    valuesSet: current.acceptsEnvironment && !lacksValues,
  };
}

async function repositoryLines(
  tx: Database,
  scope: AttemptScope,
  current: ToldTurn,
  attachment?: string,
) {
  const sessionId = scope.session_id;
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
    current.agentId,
  );
  const result = repositoryHandover(inputs, {
    connectionNames,
    destination: attachment
      ? { kind: "attachment", repositoryId: attachment }
      : {
          kind: "worker",
          attemptId: brandedAttemptIdSchema.parse(scope.attempt_id),
          previousTurnAttemptId: null,
          acceptsEnvironment: current.valuesSet,
          sessionHasSavedCopy: current.checkpoint !== null,
        },
    shell: current.shell,
    reportsResults: current.reportsResults,
    workerTakesValues: current.acceptsEnvironment,
    workerSetsAttached: current.setsAttached,
  });
  const now = await dbNow(tx);
  for (const delivery of result.deliveries) {
    const { repositoryId, commit, moment, environmentHash, due, said } =
      delivery;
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
        canReport: current.reportsResults && due,
      })
      .onConflictDoNothing()
      .returning({ id: commands.repositoryId });
    if (!inserted.length || !said) continue;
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
}
