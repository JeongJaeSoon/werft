import type { SlackNoticeName } from "@werft-ai/contracts";
import type { SurfacePromptCard } from "@werft-ai/platform";

const UNDECIDED = [
  "expired",
  "waitEnded",
  "besideDenied",
  "closed",
  "stopped",
  "workspaceStopped",
  // A push request an update ended unsent.
  "notPushed",
] as const;

/** How a request ended, as its card says once it is settled. */
export type SlackPromptResult =
  | "allowed"
  | "allowedSession"
  | "denied"
  | "answered"
  | "approved"
  | "rejected"
  | (typeof UNDECIDED)[number];

/** What the line of a settled request is, by how it was settled. */
export const SLACK_SETTLED_TELLS = {
  allowed: "request.granted",
  allowedSession: "request.granted",
  answered: "request.granted",
  approved: "request.granted",
  denied: "request.refused",
  rejected: "request.refused",
  expired: "request.over",
  waitEnded: "request.over",
  besideDenied: "request.over",
  closed: "request.over",
  stopped: "request.over",
  workspaceStopped: "request.over",
  notPushed: "request.over",
} as const satisfies Record<SlackPromptResult, SlackNoticeName>;

/** A result a person chose, as opposed to one the request ran out to. */
export type SlackDecidedResult = Exclude<
  SlackPromptResult,
  (typeof UNDECIDED)[number]
>;

export function isDecidedResult(
  result: SlackPromptResult,
): result is SlackDecidedResult {
  return !(UNDECIDED as readonly SlackPromptResult[]).includes(result);
}

/** How a request ended, or null while a person can still settle it. */
export function slackSettledResult(
  display: SurfacePromptCard["display"],
): SlackPromptResult | null {
  if (display.kind === "push") {
    if (display.state === "requested") return null;
    if (display.endedUnsent) return "notPushed";
    return display.state === "rejected" ? "rejected" : "approved";
  }
  if (display.state === "open") return null;
  if (display.closedReason === "agent_emergency_stopped") return "stopped";
  if (display.closedReason === "workspace_emergency_stopped") {
    return "workspaceStopped";
  }
  if (display.closedReason === "expired") return "expired";
  if (display.closedReason === "wait_ended") return "waitEnded";
  if (display.closedReason === "beside_denied") return "besideDenied";
  if (display.state === "closed") return "closed";
  if (display.kind === "question") return "answered";
  if (display.decision !== "allow") return "denied";
  return display.remember === "session" ? "allowedSession" : "allowed";
}
