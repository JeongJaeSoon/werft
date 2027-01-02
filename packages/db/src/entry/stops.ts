import { dropFollowUpsOfRestart } from "../conversations/follow-up-wake.ts";
import { untoldAnswers } from "../handoffs/index.ts";
import type { Database } from "../queries.ts";
import { createPostgresTurnInterrupts as createTurnInterruptsWith } from "../sessions/interrupt-control.ts";
import { interruptRevokedTurns as interruptRevokedTurnsWith } from "../sessions/revoked-turns.ts";
import { createPostgresSessionStops as createSessionStopsWith } from "../sessions/stop-control.ts";
import { slackSessionStopParticipation } from "../surface/channel-stop.ts";
import { slackOutsideStopNotices } from "../surface/outside-stop-notices.ts";
import { stopsWork } from "../surface/stopped-work.ts";
import {
  cancelSessionWaits,
  endWaitsOfRestart,
  openSessionWaits,
} from "../waits/index.ts";
import { continuationSources } from "./parts.ts";

export * from "../sessions/execution-revocation.ts";
export * from "../sessions/interrupt-control.ts";
export * from "../sessions/stop-control.ts";
export {
  endHandedSession,
  endWriterGoneSession,
} from "../sessions/system-terminate.ts";
export { expireOverdueInterrupts } from "../sessions/turn-interrupts.ts";

/** Interrupt active turns whose requesters may no longer submit input. */
export const interruptRevokedTurns = (db: Database, workspaceId?: string) =>
  interruptRevokedTurnsWith(db, continuationSources, workspaceId);

/**
 * The requester's stops: cancelled input changes the thread's status, and what
 * the session waits for outside goes on, kept while it rests. A restart ends the
 * session's waits, to be armed again, and its thread's follow-up.
 */
export const createPostgresSessionStops = (db: Database) =>
  createSessionStopsWith(db, {
    ...continuationSources,
    queuedInputCancelled: slackSessionStopParticipation.queuedInputCancelled,
    waitsTakenBack: cancelSessionWaits,
    waitsOpen: async (tx, sessionId) =>
      (await openSessionWaits(tx, sessionId)) +
      (await untoldAnswers(tx, sessionId)),
    ...stopsWork,
    async contextRestarted(tx, restart) {
      await endWaitsOfRestart(tx, restart);
      await dropFollowUpsOfRestart(tx, restart);
    },
  });

/** The interrupts: a parked turn carried on keeps its sources. */
export const createPostgresTurnInterrupts = (
  db: Database,
  options?: Parameters<typeof createTurnInterruptsWith>[2],
) =>
  createTurnInterruptsWith(
    db,
    { ...continuationSources, ...slackOutsideStopNotices, ...stopsWork },
    options,
  );
