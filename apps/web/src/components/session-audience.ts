import type { Agent, NewSessionShareScope } from "@werft-ai/contracts";
import type { Locale, Translate } from "../i18n/i18n.tsx";

/** What says whom a session of the agent opened to its team reaches. */
export type SessionAudience = Pick<
  Agent,
  "audience_limited" | "audience_teams"
>;

/**
 * Who will see a new session, for the scope sent. The managing team's name
 * alone would leave out the teams added to the agent, so each is named; a
 * server older than the names has the words without them.
 */
export function audienceLine(
  t: Translate,
  locale: Locale,
  scope: NewSessionShareScope,
  agent: SessionAudience | undefined,
): string {
  if (scope === "private") return t("agent.newSession.share.privateHint");
  if (!agent?.audience_limited)
    return t("agent.newSession.share.workspaceHint");
  return agent.audience_teams
    ? t("agent.newSession.share.teamsHint", {
        teams: new Intl.ListFormat(locale).format(agent.audience_teams),
      })
    : t("agent.newSession.share.teamHint");
}
