import type { SessionAction, SessionDetail } from "@werft-ai/contracts";
import { storedPendingReasonHoldsWork } from "@werft-ai/platform";
import { workspaceStopHolds } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import type { sessions } from "../schema.ts";
import {
  liveDrainer as claimedDrainer,
  earliestUnknownTurn,
} from "./control-locks.ts";
import { refusesInput } from "./park-order.ts";
import { pauseBlocker } from "./pause-control.ts";
import { pausedResumeRefusal } from "./pause-policy.ts";
import { pausedForGood } from "./pending-status.ts";
import {
  resumableFromStopped,
  retryRestoreRefusal,
  startFreshPlan,
} from "./recovery-control.ts";
import { liveDrainer } from "./resume-control.ts";
import { agentBudgetRefusesSession, agentIsDeleted } from "./runnable-gates.ts";
import { pinRefusesLive } from "./session-spec-pin.ts";
import { stoppedBeforeAnswer } from "./stopped-before-answer.ts";

type SessionRow = typeof sessions.$inferSelect;
type Read = Pick<
  Required<SessionDetail>,
  | "start_fresh_available"
  | "available_actions"
  | "stopped_before_answer"
  | "continues_from_save"
>;

/** What an emergency stop of the session's agent or channel refuses. */
const PUTS_TO_WORK: readonly SessionAction[] = [
  "message",
  "resume",
  "start_fresh",
  "retry_restore",
];

/** The same read while the session's surface holds it stopped. */
export function actionsWhileHeld<T extends Partial<Read>>(session: T): T {
  return {
    ...session,
    ...(session.start_fresh_available !== undefined && {
      start_fresh_available: false,
    }),
    ...(session.available_actions !== undefined && {
      available_actions: session.available_actions.filter(
        (action) => !PUTS_TO_WORK.includes(action),
      ),
    }),
  };
}

/**
 * What the session would take now, by the checks its commands make: one
 * listed here is not refused for the session's state. `pendingCount` is of
 * the requests a person can still answer; `goesOn`, the last save the session
 * goes on from (continuesFromSave).
 */
export async function availableActions(
  tx: Database,
  session: SessionRow,
  pendingCount: number,
  goesOn: Read["continues_from_save"],
): Promise<Read> {
  const { admissionState } = session;
  const fromSave = goesOn?.waits === true;
  const plan =
    session.podId !== null && session.executionId === null
      ? null
      : await startFreshPlan(tx, session, null);
  const fresh = plan !== null && !("refused" in plan) ? plan : null;
  const stopped = fresh
    ? fresh.stopped
    : await stoppedBeforeAnswer(tx, session);
  // What refuses every command that puts the session to work.
  const barred =
    session.sourceDeletedAt !== null ||
    session.executionRevokedAt !== null ||
    session.adminStop !== null ||
    session.takeoverRequiredAt !== null ||
    (await agentIsDeleted(tx, session.agentReleaseId)) ||
    (await workspaceStopHolds(tx, session.workspaceId));
  const startable = !barred && !(await agentBudgetRefusesSession(tx, session));
  const startsOver =
    admissionState === "recovery_required" && fresh?.stopped != null;
  const unknown = await earliestUnknownTurn(tx, session.id);
  const resumable =
    admissionState === "stopped" && (await resumableFromStopped(tx, session));

  const takes: Record<SessionAction, () => boolean | Promise<boolean>> = {
    message: () =>
      startable &&
      (startsOver ||
        fromSave ||
        (!refusesInput(session) &&
          !storedPendingReasonHoldsWork(session.checkpointPendingReason) &&
          !(session.status === "failed" && pinRefusesLive(session)))),
    pause: async () =>
      admissionState === "active" &&
      !(session.executionId === null && session.podId !== null) &&
      ((await claimedDrainer(tx, session.executionId)) !== undefined ||
        (await pauseBlocker(tx, session)) === null),
    resume: async () => {
      if (!startable) return false;
      if (admissionState === "pausing") {
        return (await liveDrainer(tx, session)) !== undefined;
      }
      return (
        (admissionState === "paused" || resumable) &&
        pausedResumeRefusal(session, unknown) === null &&
        session.workspaceReclaimId === null &&
        !pinRefusesLive(session) &&
        // A person's pause gives its open requests back; the park's own wait
        // goes on with their answers alone.
        (pendingCount === 0 || pausedForGood(session))
      );
    },
    // A resume brings back what a restart leaves; before one, or on its way
    // to one, there is nothing a person would restart.
    restart: () =>
      !barred &&
      (admissionState === "active" ||
        admissionState === "paused" ||
        fromSave ||
        resumable),
    terminate: () =>
      admissionState !== "closed" &&
      !(session.podId !== null && session.executionId === null),
    // A session stopped before its first answer, or one that goes on from its
    // last save, has one way on: the next message.
    abandon: () =>
      admissionState === "recovery_required" &&
      stopped === null &&
      !fromSave &&
      unknown !== null &&
      session.executionId === null,
    retry_restore: async () =>
      !barred && (await retryRestoreRefusal(tx, session)) === null,
    start_fresh: () => !barred && fresh !== null,
  };
  const listed: SessionAction[] = [];
  for (const [action, taken] of Object.entries(takes)) {
    if (await taken()) listed.push(action as SessionAction);
  }
  return {
    start_fresh_available: fresh !== null,
    available_actions: listed,
    continues_from_save: goesOn,
    stopped_before_answer:
      stopped === null
        ? null
        : {
            reason: stopped.reason,
            turn_id: String(stopped.turn.sequence),
            outside_unknown: stopped.outsideUnknown,
          },
  };
}
