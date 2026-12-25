import type { UserLocale } from "../access-control/auth.ts";
import type { OwnAccountUnused } from "../api/turn.ts";
import { SLACK_NOTICE_MESSAGES } from "./slack-notices.ts";

/**
 * The lines under a turn's answer for the MCP servers it called on another
 * account than the person's own, or had no account for, one for each reason
 * and account. `accountUrl` is where they sign in; without one the page is
 * named alone.
 */
export function ownAccountsUnusedText(
  locale: UserLocale,
  unused: readonly OwnAccountUnused[],
  accountUrl?: string,
): string {
  const copy = SLACK_NOTICE_MESSAGES[locale];
  const signIn = {
    agent: copy.ownAccountSignInAgent,
    workspace: copy.ownAccountSignInWorkspace,
    none: copy.ownAccountSignIn.replace("{account}", () =>
      accountUrl === undefined
        ? copy.ownAccountPage
        : `[${copy.ownAccountPage}](${accountUrl})`,
    ),
  };
  const servers = new Map<string, string[]>();
  for (const { server, reason, used } of unused) {
    const line =
      reason === "not_connected" ? copy.ownAccountNone : signIn[used];
    servers.set(line, [...(servers.get(line) ?? []), `\`${server}\``]);
  }
  return [...servers]
    .map(([line, names]) => line.replace("{servers}", () => names.join(", ")))
    .join("\n");
}
