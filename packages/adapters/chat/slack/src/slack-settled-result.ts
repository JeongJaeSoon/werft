import type { SurfacePromptCard } from "@werft-ai/platform";
import type { SlackPromptResult } from "./slack-prompts.ts";

/** How a request ended, or null while a person can still settle it. */
export function slackSettledResult(
  display: SurfacePromptCard["display"],
): SlackPromptResult | null {
  if (display.kind === "push") {
    if (display.state === "requested") return null;
    return display.state === "rejected" ? "rejected" : "approved";
  }
  if (display.state === "open") return null;
  if (display.closedReason === "agent_emergency_stopped") return "stopped";
  if (display.closedReason === "expired") return "expired";
  if (display.state === "closed") return "closed";
  if (display.kind === "question") return "answered";
  if (display.decision !== "allow") return "denied";
  return display.remember === "session" ? "allowedSession" : "allowed";
}
