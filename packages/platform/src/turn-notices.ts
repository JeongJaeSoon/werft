import {
  isCutOffTurnReason,
  type SlackStandingName,
  type TurnNotice,
  type TurnSummary,
} from "@werft-ai/contracts";
import { noticeStandingOf, type StandingFact } from "./standing-notices.ts";

/** The notice of `STANDING_RULES` each one a turn is read with goes by. */
const RULE_OF = {
  cut_off: "ownershipLost",
  reconnect_account: "tool.reconnect_own",
  connect_account: "tool.connect_own",
} as const satisfies Record<TurnNotice["name"], SlackStandingName>;

/**
 * What stands of a turn for whoever reads it in the console, by the rule its
 * notices elsewhere come down by. A person's own is gone once it is over, as
 * nobody has to be told what became of it.
 */
export function turnNotices(
  turn: Pick<TurnSummary, "status" | "terminal_reason" | "mcp_refusals">,
  holds: (fact: StandingFact) => boolean,
): TurnNotice[] {
  const stand = (
    name: TurnNotice["name"],
  ): Pick<TurnNotice, "standing" | "came_to"> => {
    const standing = noticeStandingOf(RULE_OF[name], holds);
    if (standing === "finished" || standing === "broke_off") {
      return { standing: "went_on", came_to: standing };
    }
    return {
      standing: standing === "went_on" || standing === "up" ? standing : "over",
    };
  };
  const notices: TurnNotice[] = [];
  if (turn.status === "failed" && isCutOffTurnReason(turn.terminal_reason)) {
    notices.push({ name: "cut_off", ...stand("cut_off") });
  }
  for (const refusal of turn.mcp_refusals ?? []) {
    const name =
      refusal.reason === "not_connected"
        ? "connect_account"
        : refusal.reason === "reconnect" && refusal.account === "own"
          ? "reconnect_account"
          : null;
    if (name === null || stand(name).standing !== "up") continue;
    notices.push({
      name,
      standing: "up",
      server: refusal.server,
      only_you: true,
    });
  }
  return notices;
}
