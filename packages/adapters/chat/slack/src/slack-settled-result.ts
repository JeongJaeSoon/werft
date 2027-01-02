import type { SlackNoticeName } from "@werft-ai/contracts";
import type { SurfacePromptCard } from "@werft-ai/platform";

const UNDECIDED = [
  "expired",
  "waitEnded",
  "besideDenied",
  "closed",
  "paused",
  "stopped",
  "workspaceStopped",
  "teamChanged",
] as const;

/** How a request ended, as its card says once it is settled. */
export type SlackPromptResult =
  | "allowed"
  | "allowedSession"
  | "denied"
  | "answered"
  | (typeof UNDECIDED)[number];

/** What the line of a settled request is, by how it was settled. */
export const SLACK_SETTLED_TELLS = {
  allowed: "request.granted",
  allowedSession: "request.granted",
  answered: "request.granted",
  denied: "request.refused",
  expired: "request.over",
  waitEnded: "request.over",
  besideDenied: "request.over",
  closed: "request.over",
  paused: "request.over",
  stopped: "request.over",
  workspaceStopped: "request.over",
  teamChanged: "requestsCancelledTeamChanged",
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
  if (display.state === "open") return null;
  if (display.closedReason === "agent_emergency_stopped") return "stopped";
  if (display.closedReason === "workspace_emergency_stopped") {
    return "workspaceStopped";
  }
  if (display.closedReason === "managing_team_changed") return "teamChanged";
  if (display.closedReason === "expired") return "expired";
  if (display.closedReason === "session_paused") return "paused";
  if (display.closedReason === "wait_ended") return "waitEnded";
  if (display.closedReason === "beside_denied") return "besideDenied";
  if (display.state === "closed") return "closed";
  if (display.kind === "question") return "answered";
  if (display.decision !== "allow") return "denied";
  return display.remember === "session" ? "allowedSession" : "allowed";
}
