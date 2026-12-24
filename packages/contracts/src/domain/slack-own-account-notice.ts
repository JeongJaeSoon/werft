import type { UserLocale } from "../access-control/auth.ts";
import type { OwnAccountUnused } from "../api/turn.ts";
import { SLACK_NOTICE_MESSAGES } from "./slack-notices.ts";

/**
 * The lines under a turn's answer for the MCP servers it called on another
 * account than the person's own, one for each reason and account.
 */
export function ownAccountsUnusedText(
  locale: UserLocale,
  unused: readonly OwnAccountUnused[],
): string {
  const copy = SLACK_NOTICE_MESSAGES[locale];
  const servers = new Map<string, string[]>();
  for (const { server, reason, used } of unused) {
    const line =
      reason === "not_connected"
        ? copy.ownAccountNone
        : used === "agent"
          ? copy.ownAccountSignInAgent
          : copy.ownAccountSignInWorkspace;
    servers.set(line, [...(servers.get(line) ?? []), `\`${server}\``]);
  }
  return [...servers]
    .map(([line, names]) => line.replace("{servers}", () => names.join(", ")))
    .join("\n");
}
