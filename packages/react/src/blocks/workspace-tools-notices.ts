import {
  type TurnSummary,
  type UserLocale,
  WORKSPACE_TOOLS_NOTICES,
} from "@werft-ai/contracts";
import type { ChatItem } from "./session-chat.tsx";

/**
 * Under each ended turn that left the workspace's tools unused, the line Slack
 * puts there. A reason only a newer API knows has no words, so no line.
 */
export function workspaceToolsNotices(
  turns: readonly TurnSummary[] | undefined,
  locale: UserLocale,
): Extract<ChatItem, { kind: "notice" }>[] {
  return (turns ?? []).flatMap((turn) => {
    const reason = turn.workspace_tools_skipped;
    const text =
      reason === undefined || !Object.hasOwn(WORKSPACE_TOOLS_NOTICES.en, reason)
        ? undefined
        : WORKSPACE_TOOLS_NOTICES[locale][reason];
    return text === undefined || turn.ended_at === null
      ? []
      : [
          {
            kind: "notice" as const,
            id: `workspace-tools:${turn.turn_id}`,
            at: turn.ended_at,
            text,
          },
        ];
  });
}
