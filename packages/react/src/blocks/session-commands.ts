import type { SessionDetail } from "@werft-ai/contracts";
import type { SessionControl } from "../sessions.ts";

/** The commands with a button; stopping the running turn is the composer's. */
export type ControlAction = Exclude<SessionControl["action"], "interrupt">;

const CONTROL_ACTIONS = ["pause", "resume", "restart", "terminate"] as const;

/** What each admission state takes, for a server that does not say. */
const ACTIONS_BY_ADMISSION: Partial<
  Record<SessionDetail["admission_state"], readonly ControlAction[]>
> = {
  active: ["pause", "restart", "terminate"],
  pausing: ["resume", "terminate"],
  // A restart leaves it paused: the new context starts with the resume.
  paused: ["resume", "restart", "terminate"],
  resuming: ["terminate"],
  recovery_required: ["terminate"],
  closing: ["terminate"],
  stopped: ["resume", "restart"],
};

/** The commands the session takes now; recovery has its own screen. */
export function actionsFor(session: SessionDetail): readonly ControlAction[] {
  const taken = session.available_actions;
  if (taken) return CONTROL_ACTIONS.filter((action) => taken.includes(action));
  // An owner's stop is not resumed or restarted: only a new session goes on.
  if (session.termination) return [];
  return ACTIONS_BY_ADMISSION[session.admission_state] ?? [];
}

export function commandFor(
  action: ControlAction,
  session: SessionDetail,
  // The admission a terminate's dialog was opened on, when it was.
  decidedOn: SessionDetail["admission_state"] = session.admission_state,
  discardUnsaved = false,
): SessionControl {
  const expected_revision = session.revision;
  if (action === "restart") return { action, discardUnsaved };
  if (action !== "terminate") return { action, body: { expected_revision } };
  return {
    action,
    body: { expected_revision, expected_admission_state: decidedOn },
  };
}
