import type { UserLocale } from "../access-control/auth.ts";
import type { OwnAccountUnused } from "../api/turn.ts";
import type { SlackNoticeName } from "./slack-notice-kinds.ts";
import { SLACK_NOTICE_MESSAGES } from "./slack-notices.ts";

const SIGN_IN = {
  agent: "ownAccountSignInAgent",
  workspace: "ownAccountSignInWorkspace",
  none: "ownAccountSignIn",
} as const satisfies Record<OwnAccountUnused["used"], SlackNoticeName>;

export type OwnAccountsUnusedLine = {
  /** Null where the person has none connected: nothing for them to see to. */
  tells: (typeof SIGN_IN)[OwnAccountUnused["used"]] | null;
  text: string;
  /** The servers as `text` names them. */
  servers: string;
};

/**
 * The lines under a turn's answer for the MCP servers it called on another
 * account than the person's own, or had no account for, one for each reason
 * and account. `accountUrl` is where they sign in; without one the page is
 * named alone.
 */
export function ownAccountsUnusedLines(
  locale: UserLocale,
  unused: readonly OwnAccountUnused[],
  accountUrl?: string,
): OwnAccountsUnusedLine[] {
  const copy = SLACK_NOTICE_MESSAGES[locale];
  const account =
    accountUrl === undefined
      ? copy.ownAccountPage
      : `[${copy.ownAccountPage}](${accountUrl})`;
  const lines = new Map<OwnAccountsUnusedLine["tells"], string[]>();
  for (const { server, reason, used } of unused) {
    const tells = reason === "not_connected" ? null : SIGN_IN[used];
    lines.set(tells, [...(lines.get(tells) ?? []), `\`${server}\``]);
  }
  return [...lines].map(([tells, names]) => {
    const servers = names.join(", ");
    return {
      tells,
      servers,
      text: copy[tells ?? "ownAccountNone"]
        .replace("{account}", () => account)
        .replace("{servers}", () => servers),
    };
  });
}
