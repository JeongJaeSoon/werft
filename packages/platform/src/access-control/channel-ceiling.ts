import {
  type AuthorizationAction,
  type AuthorizationSubject,
  type AuthorizationSurface,
  type SessionScope,
  SLACK_SURFACE_ACTION_VALUES,
} from "@werft-ai/contracts";
import { ACTION_SCOPES } from "./action-rules.ts";

// Beyond a channel's choices: no channel sets resume apart from the start it leads to.
const SLACK_ACTIONS: ReadonlySet<AuthorizationAction> = new Set([
  ...SLACK_SURFACE_ACTION_VALUES,
  "routine.resume",
]);
// What a Slack action judged by role passes the installation and the channel
// as: a routine turned on again runs in that channel.
const SLACK_ROLE_ACTION_SCOPES: Partial<
  Record<AuthorizationAction, SessionScope>
> = { "routine.resume": "sessions:write" };

// Web and api add no ceiling of their own. On Slack the person acts through
// the installation and the channel: the smallest of the three.
export function channelCeilingScopes(
  subject: AuthorizationSubject,
  surface: AuthorizationSurface,
  scopes: readonly SessionScope[],
): SessionScope[] {
  const installation = new Set<SessionScope>(
    subject.principal?.kind === "installation" ? subject.principal.scopes : [],
  );
  const channel = new Set(
    (surface.ceiling?.actions ?? []).map((allowed) => ACTION_SCOPES[allowed]),
  );
  return scopes.filter((held) => installation.has(held) && channel.has(held));
}

export function channelCeilingAdmits(
  action: AuthorizationAction,
  scope: SessionScope | undefined,
  ceiling: readonly SessionScope[],
): boolean {
  const passesAs = scope ?? SLACK_ROLE_ACTION_SCOPES[action];
  return (
    SLACK_ACTIONS.has(action) &&
    passesAs !== undefined &&
    ceiling.includes(passesAs)
  );
}
