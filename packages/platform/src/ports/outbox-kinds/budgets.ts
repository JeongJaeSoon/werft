import type { SurfaceOutboxKindRows } from "./kind.ts";

export const budgetKinds = {
  /**
   * Werft's own line that the agent reached a line of its monthly budget, once
   * per agent, month and line, at the top of its home channel (`threadTs` ""),
   * with no session. It goes only while the agent still stands at that line and
   * no other organization shares the channel.
   */
  budget_notice: {
    send: "direct",
    aiLabelled: false,
    look: "notice",
    underStop: "ends",
  },
} as const satisfies SurfaceOutboxKindRows;
