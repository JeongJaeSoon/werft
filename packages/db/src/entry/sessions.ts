import type {
  ReadBy,
  SecretBox,
  SessionReader,
  TurnRecord,
} from "@werft-ai/platform";
import { sessionAudienceCount } from "../access-control/session-shares.ts";
import { sessionAgentStopOf } from "../agents/agent-emergency-stop.ts";
import { conversationSessionSourceParticipation as sessionSources } from "../conversations/session-source-participation.ts";
import { withTurnWords } from "../conversations/turn-words.ts";
import {
  handedSessionsWith,
  withoutUnseenCalls,
  withoutUnseenWords,
} from "../handoffs/index.ts";
import type { Database } from "../queries.ts";
import { readStartingRoutines, withPersonRoutine } from "../routines/index.ts";
import { agentsNamedIn } from "../sessions/agent-names.ts";
import { actionsWhileHeld } from "../sessions/available-actions.ts";
import { withContinueRefused } from "../sessions/continue-refused.ts";
import { createPostgresSessionControl as createSessionControlWith } from "../sessions/control-unit-of-work.ts";
import { withMessageFiles } from "../sessions/message-files.ts";
import {
  createPostgresSessionReader as createSessionReaderWith,
  createPostgresSessionUnitOfWork as createSessionUnitOfWorkWith,
} from "../sessions/postgres-unit-of-work.ts";
import { createPostgresSessionOutcomes as createSessionOutcomesWith } from "../sessions/session-outcomes.ts";
import { createPostgresTaskCloses as createTaskClosesWith } from "../sessions/task-close.ts";
import { withStartingRoutines } from "../sessions/usage-record.ts";
import {
  withoutUnseenChannels,
  withoutWithheldPlace,
} from "../sessions/withheld-from-viewer.ts";
import { markPullRequestTold } from "../surface/code-channel-stops.ts";
import {
  emergencyStopBindingOf,
  emergencyStopHolds,
} from "../surface/emergency-stop-hold.ts";
import { withLateAnswers } from "../surface/late-answers.ts";
import { slackSessionThreadNotices } from "../surface/model-cut-notices.ts";
import { slackOutsideStopNotices } from "../surface/outside-stop-notices.ts";
import {
  withoutOwnAccountNames,
  withoutRefusedNames,
} from "../surface/own-account-events.ts";
import { slackSessionCloseParticipation } from "../surface/session-close-participation.ts";
import { withUnreadFiles } from "../surface/session-files.ts";
import { slackSessionInputParticipation } from "../surface/session-input-participation.ts";
import { sessionProgressOf } from "../surface/session-progress.ts";
import { withSentFiles, withUnsentFiles } from "../surface/slack-sent-files.ts";
import { withStoppedThreadPosts } from "../surface/stopped-thread-posts.ts";
import {
  saveBlockTold,
  withoutWithheldCalls,
  withoutWithheldFiles,
  withoutWithheldPushFiles,
} from "../surface/withheld-files.ts";
import { answersNotForAll, continuationSources, draftParts } from "./parts.ts";

export { attachmentConfigurationDelivery } from "../sessions/attachment-configuration.ts";
export {
  AUDIT_EXPORT_KEY_FILE,
  readAuditExportKey,
} from "../sessions/audit-export-key.ts";
export * from "../sessions/audit-export-status.ts";
export * from "../sessions/audit-exports.ts";
export * from "../sessions/control-unit-of-work.ts";
export {
  markPostAuthorsSince,
  POST_AUTHORS_SINCE_KEY,
} from "../sessions/post-authors-since.ts";
export * from "../sessions/postgres-unit-of-work.ts";
export * from "../sessions/session-allow-rules.ts";
export * from "../sessions/session-events.ts";
export { createPostgresSessionForks } from "../sessions/session-forks.ts";
export { sessionStatesOf } from "../sessions/session-state-sql.ts";
export * from "../sessions/session-titles.ts";
export * from "../sessions/task-close.ts";
export * from "../sessions/task-fields.ts";
export * from "../sessions/telemetry-ingest-store.ts";

/** The acceptance of a session's input: a parked turn it wakes keeps its sources. */
export function createPostgresSessionUnitOfWork(db: Database, box?: SecretBox) {
  return createSessionUnitOfWorkWith(
    db,
    slackSessionInputParticipation,
    continuationSources,
    handedSessionsWith({ ...draftParts, answersNotForAll }),
    box,
  );
}

/**
 * The acceptance alone, for an installation no surface takes part in. A
 * refusal still tells the thread, which writes nothing where none is.
 */
export const createSessionUnitOfWorkWithoutSurface = (
  db: Database,
  participation?: Parameters<typeof createSessionUnitOfWorkWith>[1],
) =>
  createSessionUnitOfWorkWith(db, participation, {
    continuedSources: async () => null,
    notices: slackSessionThreadNotices,
  });

/**
 * The session reads: a deleted source withholds what it gave, a task's
 * detail counts its threads' activity, and a session's detail says whether
 * an emergency stop holds it and names the binding whose stop holds its
 * channel.
 */
export const createPostgresSessionReader = (
  db: Database,
  options?: Parameters<typeof createSessionReaderWith>[2],
): SessionReader => {
  const sources = { ...sessionSources, readStartingRoutines };
  const reader = createSessionReaderWith(
    db,
    sources,
    options,
    slackSessionCloseParticipation,
  );
  const turnsAsRead = async <T extends TurnRecord>(
    ownerId: string,
    sessionId: string,
    turns: T[],
    readBy: ReadBy | undefined,
  ): Promise<T[]> => {
    let found = await withTurnWords(db, sessionId, turns);
    // What Slack gave them, what of them it did not take, and their files.
    for (const read of [
      withLateAnswers,
      withStoppedThreadPosts,
      withUnreadFiles,
      withUnsentFiles,
      withMessageFiles,
      withSentFiles,
      withoutWithheldFiles,
      withoutRefusedNames,
    ]) {
      found = await read(db, sessionId, found);
    }
    found = await withContinueRefused(db, sessionId, found, {
      held: emergencyStopHolds,
      sources,
    });
    found = await withPersonRoutine(db, ownerId, sessionId, found);
    found = await withoutWithheldPlace(db, sessionId, found, readBy);
    const seen = await withoutUnseenWords(db, sessionId, found, readBy);
    const messages = seen.map(({ message }) => message);
    const named = await agentsNamedIn(db, sessionId, messages, readBy);
    return withStartingRoutines(
      db,
      ownerId,
      seen.map((turn) => ({ ...turn, message: named(turn.message) })),
      sources,
    );
  };
  return {
    ...reader,
    async listTurns(ownerId, sessionId, query, readBy) {
      const page = await reader.listTurns(ownerId, sessionId, query);
      if (!page) return page;
      return {
        ...page,
        items: await turnsAsRead(ownerId, sessionId, page.items, readBy),
      };
    },
    async getTurn(ownerId, sessionId, turnId, readBy) {
      const turn = await reader.getTurn(ownerId, sessionId, turnId);
      if (!turn) return turn;
      const [shown] = await turnsAsRead(ownerId, sessionId, [turn], readBy);
      return shown ?? null;
    },
    async readEvents(ownerId, sessionId, query, readBy) {
      const page = await reader.readEvents(ownerId, sessionId, query);
      if (!page) return page;
      const kept = await withoutWithheldCalls(db, sessionId, page.items);
      const calls = await withoutUnseenCalls(db, sessionId, kept, readBy);
      const places = await withoutUnseenChannels(db, sessionId, calls, readBy);
      return {
        ...page,
        items: await withoutOwnAccountNames(db, sessionId, places, readBy),
      };
    },
    async getReceipt(ownerId, receiptId) {
      const receipt = await reader.getReceipt(ownerId, receiptId);
      return receipt && withoutWithheldPushFiles(db, receipt);
    },
    async getSession(ownerId, sessionId, viewer) {
      const session = await reader.getSession(ownerId, sessionId, viewer);
      if (!session) return session;
      // A stop refuses start_fresh whatever the session's state says.
      const held = await emergencyStopHolds(db, session.id);
      const stop = await sessionAgentStopOf(db, session.id);
      const binding = await emergencyStopBindingOf(db, session.id);
      const cause = session.durability.checkpoint_pending_cause;
      return {
        ...(held ? actionsWhileHeld(session) : session),
        durability: {
          ...session.durability,
          checkpoint_pending_cause: await saveBlockTold(db, session.id, cause),
        },
        emergency_stop_binding_id: binding?.id ?? null,
        emergency_stop_channel_only: binding?.only ?? null,
        stoppedPlace: binding?.place ?? null,
        emergency_stopped: held,
        agent_emergency_stop: stop,
        audience_count: await sessionAudienceCount(db, session.id),
        progress: await sessionProgressOf(db, session.id),
      };
    },
  };
};

/**
 * The owner's controls: a resume or recovery waits on a channel's stop, and
 * a resumed parked turn carries its sources on.
 */
export const createPostgresSessionControl = (
  db: Database,
  options?: Parameters<typeof createSessionControlWith>[2],
) =>
  createSessionControlWith(
    db,
    {
      sessionHeld: slackSessionInputParticipation.sessionHeld,
      continuedSources: sessionSources.continuedSources,
      notices: slackSessionThreadNotices,
      ...slackOutsideStopNotices,
    },
    options,
  );

/** The outcomes, and the task closes, on the activity and hand-off of a task's threads. */
export const createPostgresSessionOutcomes = (db: Database) =>
  createSessionOutcomesWith(db, markPullRequestTold);
export const createPostgresTaskCloses = (db: Database) =>
  createTaskClosesWith(db, slackSessionCloseParticipation);
