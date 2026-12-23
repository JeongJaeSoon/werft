import {
  type AttachmentConfiguration,
  environmentHash,
  mergeWerftConfigs,
} from "@werft-ai/platform";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  sessionRepositoryAttachments as attachments,
  attempts,
  sessionRepositoryCommands as commands,
  launchPlans,
  sessions,
  turns,
  workerLaunches,
} from "../schema.ts";
import { attemptHoldsConditions } from "./fence.ts";
import { repositoryTurnInstructions } from "./repository-commands.ts";
import {
  sessionConfigKeys,
  sessionRepositoryInputs,
} from "./repository-inputs.ts";
import { recordEvent } from "./session-events.ts";

type Request = Parameters<AttachmentConfiguration["deliver"]>[0];

async function current(db: Database, request: Request) {
  const { sessionId, attemptId, repositoryId, receiptId } = request;
  const [row] = await db
    .select({
      turn: turns.id,
      sequence: turns.sequence,
      leaseEpoch: attempts.leaseEpoch,
      generation: attempts.executionGeneration,
      authRevision: attempts.authRevision,
      executionId: attempts.executionId,
      previous: commands.turnId,
      hash: commands.configHash,
      outcome: commands.outcome,
    })
    .from(sessions)
    .innerJoin(attempts, eq(attempts.sessionId, sessions.id))
    .innerJoin(
      turns,
      and(eq(turns.sessionId, sessions.id), eq(turns.attemptId, attempts.id)),
    )
    .innerJoin(
      attachments,
      and(
        eq(attachments.sessionId, sessions.id),
        eq(attachments.attemptId, attempts.id),
      ),
    )
    .leftJoin(
      commands,
      and(
        eq(commands.sessionId, sessions.id),
        eq(commands.repositoryId, attachments.repositoryId),
        eq(commands.attemptId, attachments.attemptId),
      ),
    )
    .where(
      and(
        eq(sessions.id, sessionId),
        eq(attempts.id, attemptId),
        ...attemptHoldsConditions("asker", sql`clock_timestamp()`),
        eq(turns.status, "running"),
        isNull(turns.endedAt),
        eq(attachments.repositoryId, repositoryId),
        eq(attachments.receiptId, receiptId),
        eq(attachments.status, "attached"),
      ),
    )
    .orderBy(desc(commands.turnId))
    .limit(1);
  if (
    !row ||
    row.outcome ||
    (row.previous !== null && row.previous !== row.turn)
  )
    return null;
  return row;
}

export function attachmentConfigurationDelivery(
  db: Database,
): AttachmentConfiguration["deliver"] {
  return async (request, refresh) => {
    const { sessionId, attemptId, repositoryId } = request;
    const before = await current(db, request);
    if (!before) return null;
    const key = (await sessionConfigKeys(db, sessionId)).find(
      (item) => item.repositoryId === repositoryId,
    );
    if (!key) return null;
    // No session lock is held across a forge call. A retry reuses the
    // original delivery and never substitutes a changed set of commands.
    const read = before.previous === null ? await refresh(key) : null;
    return db.transaction(async (tx) => {
      await tx
        .select({ id: sessions.id })
        .from(sessions)
        .where(eq(sessions.id, sessionId))
        .for("update");
      const active = await current(tx, request);
      if (!active || active.turn !== before.turn) return null;
      const { repositories } = await sessionRepositoryInputs(
        tx,
        sessionId,
        new Date(0),
      );
      const entry = repositories.find(
        (item) =>
          item.repositoryId === repositoryId && item.branch === key.branch,
      );
      if (!entry) return null;
      const { good } = entry;
      if (
        active.previous !== null &&
        (!good || environmentHash(good.config) !== active.hash)
      )
        return null;
      const outcome = read ?? entry.outcome;
      const lines: string[] = [];
      if (outcome !== "ok" && outcome !== "absent")
        lines.push(
          good
            ? `Repository configuration ${outcome}. Using the last valid configuration.`
            : outcome === "unreachable"
              ? "The repository is attached. Its configuration was unavailable. Retry attach_repository with wait_seconds set to 4 to check again."
              : `Repository configuration ${outcome}. The repository is attached without configuration.`,
        );
      if (active.previous === null)
        await recordEvent(tx, {
          sessionId,
          turnRowId: active.turn,
          type: "system",
          now: await dbNow(tx),
          payload: {
            type: "system",
            subtype: "repository_attachment_config",
            repository: repositoryId,
            outcome,
            commit: good?.commit ?? null,
          },
        });
      if (good) {
        const [plan] = await tx
          .select({
            docker: launchPlans.docker,
            tools: launchPlans.tools,
            unavailable: launchPlans.toolDeviation,
          })
          .from(workerLaunches)
          .innerJoin(launchPlans, eq(workerLaunches.planId, launchPlans.id))
          .where(
            and(
              eq(workerLaunches.executionId, active.executionId),
              eq(launchPlans.sessionId, sessionId),
              isNull(workerLaunches.slotReleasedAt),
            ),
          );
        const { tools, conflicts } = mergeWerftConfigs(
          repositories.flatMap((item) =>
            item.good
              ? [{ repositoryId: item.repositoryId, config: item.good.config }]
              : [],
          ),
          { connectionNames: new Set() },
        );
        for (const conflict of conflicts)
          if (conflict.lost.repositoryId === repositoryId)
            lines.push(
              `Keeping ${JSON.stringify(conflict.tool)} from the earlier repository ${JSON.stringify(conflict.kept.repositoryId)}.`,
            );
        if (
          (good.config.docker && !plan?.docker) ||
          Object.keys(good.config.tools).some(
            (tool) => plan?.unavailable || plan?.tools[tool] !== tools[tool],
          )
        )
          lines.push(
            "This installation cannot provide the Docker or tool versions this repository asks for. Continue without them, and tell the person what you could not do.",
          );
        const instructions = await repositoryTurnInstructions(
          tx,
          {
            session_id: sessionId,
            attempt_id: attemptId,
            lease_epoch: active.leaseEpoch,
            execution_generation: active.generation,
            auth_revision: active.authRevision,
          },
          active.sequence,
          repositoryId,
        );
        if (instructions) lines.push(instructions);
      }
      return lines.join("\n") || null;
    });
  };
}
