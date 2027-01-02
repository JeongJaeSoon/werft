import {
  type SessionDetail,
  type SessionSummary,
  sessionStateOf,
  sessionStateReasonOf,
} from "@werft-ai/contracts";
import type { Database } from "../queries.ts";
import type { SessionRow } from "./fence.ts";
import { sessionStanding } from "./pending-status.ts";
import { stoppedByRestores } from "./restore-failures.ts";
import { restingSessions } from "./session-fleet.ts";
import { executionRevocationOf } from "./session-projections.ts";
import { closedByMerge } from "./task-close.ts";

/** Reads what the rows of `ids` do not say of what each is at, and tells it. */
export async function sessionStandings(db: Database, ids: string[]) {
  const { cutOff, atSave, behind, gone } = await restingSessions(db, ids);
  const merged = await closedByMerge(db, ids);
  return (
    row: SessionRow,
    awaiting: NonNullable<SessionSummary["awaiting"]>,
    waitReason: SessionSummary["wait_reason"],
  ) => {
    const stands = {
      admission_state: row.admissionState,
      ...sessionStanding(row, awaiting),
      wait_reason: waitReason,
      last_turn_cut_off: cutOff.has(row.id),
      closed_unfinished:
        row.admissionState === "closed" && row.closedUnfinished === true,
      termination: row.adminStop,
      execution_revocation: executionRevocationOf(row),
    };
    const state = sessionStateOf({
      ...stands,
      agent_deleted: gone.has(row.id),
      waits_at_save: atSave.has(row.id),
      background_work: behind.has(row.id) ? {} : null,
      ending: row.executionId !== null,
    });
    return {
      ...stands,
      state,
      state_reason: sessionStateReasonOf(state, stands, {
        merged: merged.has(row.id),
        unopened: stoppedByRestores(row),
      }),
    };
  };
}

/** What became of the session's workspace, as of `readAt`. */
export function workspaceStanding(
  row: SessionRow,
  everRan: boolean,
  readAt: string,
): Pick<SessionDetail, "workspace" | "workspace_retained_until"> {
  // A removal begun before the close (taken while it was paused) may still be
  // running or have run: no keep to promise then.
  const until =
    row.workspaceReclaimedAt === null && row.workspaceReclaimId === null
      ? row.workspaceRetainedUntil
      : null;
  const kept =
    row.admissionState !== "closed" ||
    (until !== null && until > new Date(readAt));
  return {
    workspace_retained_until: until?.toISOString() ?? null,
    workspace:
      row.executionId !== null
        ? "on"
        : !everRan
          ? null
          : kept
            ? "saved"
            : "gone",
  };
}
