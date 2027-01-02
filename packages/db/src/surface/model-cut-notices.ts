import { randomUUID } from "node:crypto";
import {
  DEFAULT_USER_LOCALE,
  MODEL_NOT_ALLOWED_EVENT_CODE,
  type ModelCutCause,
  type ReleaseUnappliedReason,
  type ReplacedBase,
  type SaveBlock,
  SLACK_NOTICE_MESSAGES,
  type SlackNoticeName,
  type StashLeftOut,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  backgroundLostNoticeText,
  type CheckpointStateInput,
  checkpointFallbackDedupeKey,
  checkpointFallbackNoticeText,
  checkpointStashDedupeKey,
  checkpointStashNoticeText,
  checkpointStorageLimitDedupeKey,
  checkpointStorageLimitNoticeText,
  checkpointTranscriptFullDedupeKey,
  checkpointTranscriptFullNoticeText,
  checkpointTranscriptNearFullDedupeKey,
  checkpointTranscriptNearFullNoticeText,
  checkpointUnrestoredDedupeKey,
  checkpointUnrestoredNoticeText,
  drainHeldDedupeKey,
  drainHeldNoticeText,
  type FailingSaves,
  modelCutDedupeKey,
  modelCutEventMessage,
  modelCutNoticeText,
  notSavedDedupeKey,
  notSavedNoticeText,
  releaseUnappliedDedupeKey,
  releaseUnappliedNoticeText,
  remoteBaseRefusedDedupeKey,
  remoteBaseRefusedNoticeText,
  repositoryStopText,
  runtimeRetiredDedupeKey,
  runtimeRetiredNoticeText,
  saveCauseDedupeKey,
  saveCauseNoticeText,
  savesFailingDedupeKey,
  savesFailingNoticeText,
  seatStopDedupeKey,
  seatStopNoticeText,
  surfaceOutboxSaid,
  turnAfterSaveDedupeKey,
  turnAfterSaveText,
  turnWaitsForSaveDedupeKey,
  turnWaitsForSaveText,
  unsavedDrainDedupeKey,
  unsavedDrainNoticeText,
  unsavedWorkDedupeKey,
  unsavedWorkNoticeText,
  unusedAllowDedupeKey,
  unusedAllowNoticeText,
  workerOutdatedDedupeKey,
  workerOutdatedNoticeText,
  workspaceReplacedDedupeKey,
  workspaceReplacedNoticeText,
} from "@werft-ai/platform";
import {
  type CheckpointSizeRefusal,
  readCheckpointSizeRefusal,
  TRANSCRIPT_LIMITS,
} from "@werft-ai/runtime-core";
import { eq, inArray } from "drizzle-orm";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { agents, slackOutbox } from "../schema.ts";
import {
  type BackgroundLost,
  type ModelCut,
  recordEvent,
  type SessionThreadNotices,
} from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import {
  enqueueCallerLimitedNotice,
  enqueueNoApproverNotice,
  sessionNoticeThread,
} from "./action-notices.ts";
import {
  heldWordsSayStopped,
  progressSaysLeftOnStopped,
} from "./held-posts.ts";
import { enqueueIsolationLoweredDms } from "./isolation-lowered-notices.ts";
import { redrawParkedCards } from "./parked-card-redraws.ts";
import { enqueueSignalDms } from "./session-signals-notices.ts";
import { slackUserOf } from "./wait-notices.ts";
import { saveBlockTold } from "./withheld-files.ts";

/**
 * The stream's `MODEL_NOT_ALLOWED` error event and the notice that goes with
 * it, for the caller's transaction, which already holds the session's lock.
 * The attempt is null when no attempt ran yet: a claim that gives the session
 * up.
 */
export async function writeModelCut(
  tx: Database,
  input: ModelCut & { attemptId: string | null; cause: ModelCutCause },
): Promise<void> {
  await recordEvent(tx, {
    sessionId: input.sessionId,
    type: "error",
    payload: {
      code: MODEL_NOT_ALLOWED_EVENT_CODE,
      message: modelCutEventMessage(input.model, input.cause),
      model: input.model,
      cause: input.cause,
      ...(input.connectionId ? { connection_id: input.connectionId } : {}),
    },
    turnRowId: null,
    ...(input.attemptId === null ? {} : { attemptId: input.attemptId }),
    now: await dbNow(tx),
  });
  await enqueueModelCutNotices(tx, input);
}

/**
 * Writes the `model_notice` row telling the session's thread that its model
 * left its connection's list, in the caller's transaction so the error event
 * and its notice commit together. Once per message that met the stop
 * (`turnId`), or once per thread for an attempt cut while running. Each
 * writer below tells the thread (`sessionNoticeThread`) and no one person: a
 * session with no thread is told on the web only, by the event its writer
 * records. Each returns the rows it wrote, 0 or 1.
 */
export function enqueueModelCutNotices(
  tx: Database,
  input: ModelCut,
): Promise<number> {
  return enqueueThreadNotice(tx, input.sessionId, {
    tells: "model.removed",
    text: (locale) =>
      modelCutNoticeText(
        locale,
        input.model,
        input.cause,
        input.connectionId ?? null,
      ),
    dedupeKey: (workspaceId, linkId) =>
      modelCutDedupeKey(workspaceId, input.sessionId, linkId, input.turnId),
  });
}

/** The thread hears that the session stopped as `runtime_retired`. */
export function enqueueRuntimeRetiredNotices(
  tx: Database,
  input: { sessionId: string; checkpointRevision: number },
): Promise<number> {
  return enqueueThreadNotice(tx, input.sessionId, {
    tells: "session.runtime_retired",
    text: runtimeRetiredNoticeText,
    dedupeKey: (workspaceId, linkId) =>
      runtimeRetiredDedupeKey(
        workspaceId,
        input.sessionId,
        input.checkpointRevision,
        linkId,
      ),
  });
}

/**
 * The thread hears that the agent's settings changed and the session keeps
 * the ones it had; once per release it could not be pinned to.
 */
export function enqueueReleaseUnappliedNotices(
  tx: Database,
  input: {
    sessionId: string;
    releaseId: string;
    reason: ReleaseUnappliedReason;
  },
): Promise<number> {
  return enqueueThreadNotice(tx, input.sessionId, {
    tells: "session.settings_kept",
    text: (locale, agent) =>
      releaseUnappliedNoticeText(locale, agent, input.reason),
    dedupeKey: (workspaceId, linkId) =>
      releaseUnappliedDedupeKey(
        workspaceId,
        input.sessionId,
        input.releaseId,
        linkId,
      ),
  });
}

/**
 * The thread hears that the session's restore fell back from its latest
 * checkpoint to an earlier one, losing what the newer ones held.
 */
export function enqueueCheckpointFallbackNotices(
  tx: Database,
  input: {
    sessionId: string;
    pointerRevision: number;
    restoredRevision: number;
  },
): Promise<number> {
  return enqueueThreadNotice(tx, input.sessionId, {
    throughMute: true,
    tells: "save.fell_back",
    text: checkpointFallbackNoticeText,
    dedupeKey: (workspaceId, linkId) =>
      checkpointFallbackDedupeKey(
        workspaceId,
        input.sessionId,
        input.pointerRevision,
        input.restoredRevision,
        linkId,
      ),
  });
}

/**
 * The thread hears that the session keeps its worker because the workspace
 * is over what one checkpoint may pin; once until a checkpoint commits again.
 */
export function enqueueCheckpointStorageLimitNotices(
  tx: Database,
  input: {
    sessionId: string;
    pointerRevision: number;
    limitBytes: number;
    refusal?: CheckpointSizeRefusal;
  },
): Promise<number> {
  return enqueueThreadNotice(tx, input.sessionId, {
    throughMute: true,
    tells: "save.limit",
    text: (locale) =>
      checkpointStorageLimitNoticeText(locale, input.limitBytes, input.refusal),
    dedupeKey: (workspaceId, linkId) =>
      checkpointStorageLimitDedupeKey(
        workspaceId,
        input.sessionId,
        input.pointerRevision,
        linkId,
      ),
  });
}

/**
 * What the thread hears when a refusal that outlives the turn is first
 * recorded: a workspace over what one checkpoint may pin (once until a
 * checkpoint commits again), or a transcript past what it may hold (once per
 * session, which it ends), each saying what went over when
 * the worker's detail reads as a size.
 */
export async function enqueueCheckpointRefusalNotices(
  tx: Database,
  input: Pick<
    CheckpointStateInput,
    "pendingReason" | "preparation" | "workspaceLimitBytes"
  >,
  at: { sessionId: string; pointerRevision: number },
): Promise<void> {
  const refusal =
    input.preparation?.status === "rejected"
      ? readCheckpointSizeRefusal(input.preparation.detail)
      : undefined;
  if (
    input.pendingReason === "transcript_too_large" ||
    input.pendingReason === "transcript_part_too_large"
  ) {
    await enqueueThreadNotice(tx, at.sessionId, {
      throughMute: true,
      tells: "transcript.full",
      text: (locale) => checkpointTranscriptFullNoticeText(locale, refusal),
      dedupeKey: (workspaceId, linkId) =>
        checkpointTranscriptFullDedupeKey(workspaceId, at.sessionId, linkId),
    });
  } else if (
    input.pendingReason === "workspace_too_large" &&
    input.workspaceLimitBytes !== undefined
  ) {
    await enqueueCheckpointStorageLimitNotices(tx, {
      ...at,
      limitBytes: input.workspaceLimitBytes,
      ...(refusal && { refusal }),
    });
  }
}

/**
 * The thread hears that the transcript passed the warning share of what a
 * checkpoint holds, while there is room to move on; once per session.
 */
export function enqueueTranscriptNearFullNotices(
  tx: Database,
  sessionId: string,
  transcriptBytes: number,
): Promise<number> {
  return enqueueThreadNotice(tx, sessionId, {
    tells: "transcript.near_full",
    text: (locale) =>
      checkpointTranscriptNearFullNoticeText(
        locale,
        transcriptBytes,
        TRANSCRIPT_LIMITS.totalBytes,
      ),
    dedupeKey: (workspaceId, linkId) =>
      checkpointTranscriptNearFullDedupeKey(workspaceId, sessionId, linkId),
  });
}

/**
 * The thread hears which paths a restore left out because .gitignore kept
 * them from the checkpoint; once per revision brought back.
 */
export function enqueueCheckpointUnrestoredNotices(
  tx: Database,
  input: {
    sessionId: string;
    restoredRevision: number;
    unrestored: { paths: readonly string[]; count: number };
  },
): Promise<number> {
  return enqueueThreadNotice(tx, input.sessionId, {
    throughMute: true,
    tells: "save.not_restored",
    text: (locale) => checkpointUnrestoredNoticeText(locale, input.unrestored),
    dedupeKey: (workspaceId, linkId) =>
      checkpointUnrestoredDedupeKey(
        workspaceId,
        input.sessionId,
        input.restoredRevision,
        linkId,
      ),
  });
}

/** The thread hears that background work was stopped to hand the slot on. */
export async function enqueueSeatStopNotices(
  tx: Database,
  input: { sessionId: string; attemptId: string },
): Promise<number> {
  if (await progressSaysLeftOnStopped(tx, input.sessionId)) return 0;
  return enqueueThreadNotice(tx, input.sessionId, {
    tells: "session.seat_stopped",
    text: seatStopNoticeText,
    dedupeKey: (workspaceId, linkId) =>
      seatStopDedupeKey(workspaceId, input.sessionId, input.attemptId, linkId),
  });
}

async function enqueueBackgroundLostNotice(
  tx: Database,
  input: BackgroundLost & { sessionId: string },
): Promise<number> {
  if (
    (await progressSaysLeftOnStopped(tx, input.sessionId)) ||
    (await heldWordsSayStopped(tx, input))
  ) {
    return 0;
  }
  return enqueueThreadNotice(tx, input.sessionId, {
    tells: "session.seat_stopped",
    calls: input.actorId,
    text: backgroundLostNoticeText,
    dedupeKey: (workspaceId, linkId) =>
      seatStopDedupeKey(workspaceId, input.sessionId, input.attemptId, linkId),
  });
}

/**
 * The thread hears how many stash entries a restore did not bring back and
 * why; once per revision brought back.
 */
export function enqueueCheckpointStashNotices(
  tx: Database,
  input: {
    sessionId: string;
    restoredRevision: number;
    stashLeftOut: StashLeftOut;
  },
): Promise<number> {
  return enqueueThreadNotice(tx, input.sessionId, {
    throughMute: true,
    tells: "save.not_restored",
    text: (locale) => checkpointStashNoticeText(locale, input.stashLeftOut),
    dedupeKey: (workspaceId, linkId) =>
      checkpointStashDedupeKey(
        workspaceId,
        input.sessionId,
        input.restoredRevision,
        linkId,
      ),
  });
}

/**
 * The thread hears that a checkpoint's changes were merged onto a new base;
 * once per revision brought back.
 */
export function enqueueWorkspaceReplacedNotices(
  tx: Database,
  input: {
    sessionId: string;
    restoredRevision: number;
    replacedBase: ReplacedBase;
  },
): Promise<number> {
  return enqueueThreadNotice(tx, input.sessionId, {
    throughMute: true,
    tells: "save.replaced",
    text: (locale) => workspaceReplacedNoticeText(locale, input.replacedBase),
    dedupeKey: (workspaceId, linkId) =>
      workspaceReplacedDedupeKey(
        workspaceId,
        input.sessionId,
        input.restoredRevision,
        linkId,
      ),
  });
}

/**
 * The thread hears that the session stopped because a repository refused the
 * fetch its checkpoint needs, by name when it is an attached one.
 */
export function enqueueRemoteBaseRefusedNotices(
  tx: Database,
  input: {
    sessionId: string;
    checkpointRevision: number;
    restoreSuccessCount?: number;
    attachedId?: string;
  },
): Promise<number> {
  return enqueueThreadNotice(tx, input.sessionId, {
    throughMute: true,
    tells: "repository.base_refused",
    text: (locale) => remoteBaseRefusedNoticeText(locale, input.attachedId),
    dedupeKey: (workspaceId, linkId) =>
      remoteBaseRefusedDedupeKey(
        workspaceId,
        input.sessionId,
        input.checkpointRevision,
        linkId,
        input.restoreSuccessCount,
        input.attachedId,
      ),
  });
}

/**
 * The thread hears that its work is not being saved while its worker stays,
 * once a stretch. A workspace over its limit has said so by its own line
 * when it was first refused, unless that was before an earlier worker went
 * without its work.
 */
export async function tellNotSaved(
  tx: Database,
  input: FailingSaves & {
    sessionId: string;
    tooLarge: boolean;
    pushable: boolean;
    block: SaveBlock | null;
  },
): Promise<void> {
  const { sessionId } = input;
  const link = await sessionNoticeThread(tx, sessionId, "through_mute");
  if (!link) return;
  const dedupeKey = (workspaceId: string, linkId: string) =>
    notSavedDedupeKey(workspaceId, sessionId, input, linkId);
  const keys = [dedupeKey(link.workspaceId, link.id)];
  if (input.tooLarge && input.unsavedTurn === null) {
    keys.push(
      checkpointStorageLimitDedupeKey(
        link.workspaceId,
        sessionId,
        input.pointerRevision ?? -1,
        link.id,
      ),
    );
  }
  const [told] = await tx
    .select({ id: slackOutbox.id })
    .from(slackOutbox)
    .where(inArray(slackOutbox.dedupeKey, keys))
    .limit(1);
  if (told !== undefined) return;
  const block = await saveBlockTold(tx, sessionId, input.block);
  await enqueueThreadNotice(tx, sessionId, {
    throughMute: true,
    tells: "save.failing",
    text: (locale) => notSavedNoticeText(locale, input.pushable, block),
    dedupeKey,
  });
}

/** The thread that was told saves fail hears of another cause of it. */
export async function tellSaveCause(
  tx: Database,
  input: FailingSaves & { sessionId: string; block: SaveBlock },
): Promise<number> {
  const block = await saveBlockTold(tx, input.sessionId, input.block);
  return enqueueThreadNotice(tx, input.sessionId, {
    throughMute: true,
    tells: "save.failing",
    text: (locale) => saveCauseNoticeText(locale, block),
    dedupeKey: (workspaceId, linkId) =>
      saveCauseDedupeKey(
        workspaceId,
        input.sessionId,
        input,
        input.block,
        linkId,
      ),
  });
}

/** The thread hears that its next turn waits for a save that failed. */
export async function tellTurnWaitsForSave(
  tx: Database,
  input: Parameters<SessionThreadNotices["tellTurnWaitsForSave"]>[1],
): Promise<number> {
  const block = await saveBlockTold(tx, input.sessionId, input.block);
  return enqueueThreadNotice(tx, input.sessionId, {
    throughMute: true,
    tells: "save.turn_waits",
    text: (locale) => turnWaitsForSaveText(locale, block, input.files),
    dedupeKey: (workspaceId, linkId) =>
      turnWaitsForSaveDedupeKey(
        workspaceId,
        input.sessionId,
        input.turnSequence,
        linkId,
      ),
  });
}

/** The thread hears that its next turn starts once the work before it is saved. */
export function tellTurnAfterSave(
  tx: Database,
  input: Parameters<SessionThreadNotices["tellTurnAfterSave"]>[1],
): Promise<number> {
  return enqueueThreadNotice(tx, input.sessionId, {
    tells: "save.under_way",
    text: turnAfterSaveText,
    dedupeKey: (workspaceId, linkId) =>
      turnAfterSaveDedupeKey(
        workspaceId,
        input.sessionId,
        input.turnSequence,
        linkId,
      ),
  });
}

/**
 * The thread hears that work which still cannot be saved is given up, once a
 * stretch. Only this line counts as told: the others about a save that
 * failed do not say that anything is lost. With no thread to post to, or
 * nothing posted, no one has been told, as when Slack never took the post.
 */
export async function tellSavesFailing(
  tx: Database,
  input: FailingSaves & {
    sessionId: string;
    pushable: boolean;
    block: SaveBlock | null;
  },
): Promise<Date | null | "undelivered"> {
  const { sessionId } = input;
  const link = await sessionNoticeThread(tx, sessionId, "through_mute");
  if (!link) return "undelivered";
  const dedupeKey = (workspaceId: string, linkId: string) =>
    savesFailingDedupeKey(workspaceId, sessionId, input, linkId);
  const [told] = await tx
    .select({ status: slackOutbox.status, slackTs: slackOutbox.slackTs })
    .from(slackOutbox)
    .where(eq(slackOutbox.dedupeKey, dedupeKey(link.workspaceId, link.id)))
    .limit(1);
  if (told === undefined) {
    const block = await saveBlockTold(tx, sessionId, input.block);
    const written = await enqueueThreadNotice(tx, sessionId, {
      throughMute: true,
      tells: "save.failing",
      text: (locale) => savesFailingNoticeText(locale, input.pushable, block),
      dedupeKey,
    });
    return written === 0 ? "undelivered" : null;
  }
  if (told.status === "pending" || told.status === "sending") return null;
  if (told.status !== "sent") return "undelivered";
  // A post's ts is the time Slack took it, in seconds.
  const sentAt = Number(told.slackTs ?? Number.NaN) * 1_000;
  return Number.isFinite(sentAt) ? new Date(sentAt) : dbNow(tx);
}

/** The thread hears that a worker went without what it could not save. */
export function enqueueUnsavedWorkNotice(
  tx: Database,
  input: Parameters<SessionThreadNotices["enqueueUnsavedWorkNotice"]>[1],
): Promise<number> {
  return enqueueThreadNotice(tx, input.sessionId, {
    throughMute: true,
    tells: "save.dropped",
    text: (locale) =>
      unsavedWorkNoticeText(
        locale,
        input.savedAt,
        input.leftFor,
        input.repository,
      ),
    dedupeKey: (workspaceId, linkId) =>
      unsavedWorkDedupeKey(
        workspaceId,
        input.sessionId,
        input.turnSequence,
        linkId,
      ),
  });
}

/** `!mute` hides the cut turn's line, so a muted thread hears this one. */
export function enqueueMutedUnsavedDrainNotice(
  tx: Database,
  input: { sessionId: string; turnSequence: number },
): Promise<number> {
  return enqueueThreadNotice(tx, input.sessionId, {
    mutedOnly: true,
    tells: "save.unsaved_by_shutdown",
    text: unsavedDrainNoticeText,
    dedupeKey: (workspaceId, linkId) =>
      unsavedDrainDedupeKey(
        workspaceId,
        input.sessionId,
        input.turnSequence,
        linkId,
      ),
  });
}

function enqueueRequestsCancelledNotice(
  tx: Database,
  input: { sessionId: string; changeId: string },
): Promise<number> {
  return enqueueThreadNotice(tx, input.sessionId, {
    throughMute: true,
    tells: "requestsCancelledTeamChanged",
    text: (locale) =>
      SLACK_NOTICE_MESSAGES[locale ?? DEFAULT_USER_LOCALE]
        .requestsCancelledTeamChanged,
    dedupeKey: (_workspaceId, linkId) =>
      `requests-cancelled:${input.changeId}:${input.sessionId}:${linkId}`,
  });
}

/** The Slack thread's part of the session runtime's notices. */
export const slackSessionThreadNotices: SessionThreadNotices = {
  enqueueRepositoryStop(tx, { sessionId, repository, reason }) {
    return enqueueThreadNotice(tx, sessionId, {
      tells: "repository.setup_stopped",
      text: (locale) => repositoryStopText(locale, repository, reason),
      dedupeKey: () => `repository-stop:${sessionId}:${repository}`,
    });
  },
  enqueueWorkerOutdatedNotices(tx, { sessionId, since }) {
    return enqueueThreadNotice(tx, sessionId, {
      tells: "session.worker_outdated",
      text: workerOutdatedNoticeText,
      dedupeKey: (workspaceId, linkId) =>
        workerOutdatedDedupeKey(workspaceId, sessionId, since, linkId),
    });
  },
  enqueueNoApproverNotice,
  enqueueRequestsCancelledNotice,
  enqueueCallerLimitedNotice,
  writeModelCut,
  enqueueRuntimeRetiredNotices,
  enqueueReleaseUnappliedNotices,
  enqueueIsolationLoweredDms,
  enqueueSignalDms,
  enqueueCheckpointFallbackNotices,
  enqueueCheckpointStorageLimitNotices,
  enqueueCheckpointRefusalNotices,
  enqueueTranscriptNearFullNotices,
  enqueueCheckpointUnrestoredNotices,
  enqueueSeatStopNotices,
  enqueueBackgroundLostNotice,
  enqueueCheckpointStashNotices,
  enqueueWorkspaceReplacedNotices,
  enqueueRemoteBaseRefusedNotices,
  tellNotSaved,
  tellSaveCause,
  tellSavesFailing,
  tellTurnWaitsForSave,
  tellTurnAfterSave,
  enqueueUnsavedWorkNotice,
  enqueueMutedUnsavedDrainNotice,
  enqueueDrainHeldNotice,
  enqueueUnusedAllowNotice(tx, { sessionId, turnSequence }) {
    return enqueueThreadNotice(tx, sessionId, {
      everyReportMode: true,
      tells: "allow.unused",
      text: unusedAllowNoticeText,
      dedupeKey: (workspaceId, linkId) =>
        unusedAllowDedupeKey(workspaceId, sessionId, turnSequence, linkId),
    });
  },
  redrawParkedCards,
};

/** The thread hears that the session waits for a person after repeated drains. */
export function enqueueDrainHeldNotice(
  tx: Database,
  input: { sessionId: string; turnSequence: number },
): Promise<number> {
  return enqueueThreadNotice(tx, input.sessionId, {
    everyReportMode: true,
    tells: "save.held_by_shutdown",
    text: drainHeldNoticeText,
    dedupeKey: (workspaceId, linkId) =>
      drainHeldDedupeKey(
        workspaceId,
        input.sessionId,
        input.turnSequence,
        linkId,
      ),
  });
}

export async function enqueueThreadNotice(
  tx: Database,
  sessionId: string,
  notice: {
    mutedOnly?: true;
    /** Told whatever the thread reports, and when it is muted. */
    everyReportMode?: true;
    /** A muted thread takes it too (mutedWorkTakes). */
    throughMute?: true;
    tells: SlackNoticeName;
    /** The person it opens by naming, where they have a Slack account. */
    calls?: string | null;
    text: (locale: UserLocale | null, agent: string) => string;
    /** The addresses `text` links (`SurfaceOutboxBody.own_links`). */
    links?: readonly string[];
    dedupeKey: (workspaceId: string, linkId: string) => string;
  },
): Promise<number> {
  const link = await sessionNoticeThread(
    tx,
    sessionId,
    notice.mutedOnly || notice.everyReportMode
      ? "any"
      : notice.throughMute
        ? "through_mute"
        : "reporting",
  );
  if (!link || (notice.mutedOnly && !link.muted)) return 0;
  const [agent] = await tx
    .select({ name: agents.name })
    .from(agents)
    .where(eq(agents.id, link.agentId))
    .limit(1);
  if (!agent) return 0;
  const called =
    notice.calls == null
      ? null
      : await slackUserOf(
          tx,
          {
            workspaceId: link.workspaceId,
            askedBy: { kind: "user", id: notice.calls },
          },
          link.installationId,
        );
  const text = notice.text(link.locale, agent.name);
  const [row] = await tx
    .insert(slackOutbox)
    .values({
      id: randomUUID(),
      workspaceId: link.workspaceId,
      agentId: link.agentId,
      slackAppId: link.slackAppId,
      installationId: link.installationId,
      ...surfaceOutboxSaid({
        kind: "model_notice",
        body: {
          tells: notice.tells,
          text: called === null ? text : `<@${called}> ${text}`,
          ...(called === null ? {} : { mention_user_ids: [called] }),
          ...(notice.links?.length ? { own_links: notice.links } : {}),
          ...(link.locale === null ? {} : { locale: link.locale }),
        },
      }),
      channelId: link.channelId,
      threadTs: link.threadTs,
      slackUserId: null,
      sessionId,
      sessionLinkId: link.id,
      dedupeKey: notice.dedupeKey(link.workspaceId, link.id),
    })
    .onConflictDoNothing({ target: slackOutbox.dedupeKey })
    .returning({ id: slackOutbox.id });
  if (!row) return 0;
  await wakeSlack(tx, "outbox");
  return 1;
}
