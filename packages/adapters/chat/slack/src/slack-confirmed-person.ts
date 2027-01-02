import {
  type SlackUserKind,
  scopesForRole,
  slackUserKindOf,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  type Caller,
  callerFor,
  type LinkedAccountStore,
} from "@werft-ai/platform";
import type { SlackBotApi } from "./slack-config-api.ts";

/**
 * Who is behind a Slack account now. Only `confirmed` is shown, or lets
 * them act on, what is theirs. `unlinked` and `stale` are the team's own
 * members, who may be asked to link. `outsider` is known to be no member here:
 * a guest, a bot, a person of another organization or linked to another
 * workspace, or one who left Slack. `unconfirmed` is one Slack could not tell
 * of now, or whose account here is turned off.
 */
export type SlackPerson =
  | { kind: "confirmed"; userId: string; role: WorkspaceRole }
  | { kind: "unlinked" | "stale" | "outsider" | "unconfirmed" };

export type SlackPersonDeps = {
  slack: Pick<SlackBotApi, "userInfo">;
  links: Pick<LinkedAccountStore, "resolveLinkedSubject">;
  logger: { warn(message: string, fields?: Record<string, unknown>): void };
};

/**
 * Asks Slack who the person is to the team and the store whose account theirs
 * is, both at the time of the call: the Home tab asks before each drawing, and
 * again on each press there.
 */
export async function confirmSlackPerson(
  deps: SlackPersonDeps,
  asked: {
    workspaceId: string;
    teamId: string;
    slackUserId: string;
    botToken: string;
  },
): Promise<SlackPerson> {
  let kind: SlackUserKind;
  try {
    const user = await deps.slack.userInfo(asked.botToken, asked.slackUserId);
    if (user.id !== asked.slackUserId) return { kind: "unconfirmed" };
    if (user.is_bot === true || user.deleted === true) {
      return { kind: "outsider" };
    }
    kind = slackUserKindOf(user, asked.teamId);
  } catch (error) {
    deps.logger.warn("Slack person not confirmed", {
      workspace_id: asked.workspaceId,
      error,
    });
    return { kind: "unconfirmed" };
  }
  if (kind !== "member") return { kind: "outsider" };
  const linked = await deps.links.resolveLinkedSubject({
    provider: "slack",
    externalTenant: asked.teamId,
    externalUserId: asked.slackUserId,
  });
  if (linked.status === "unlinked") return { kind: "unlinked" };
  // Linked to a person of another workspace: nothing of theirs is here.
  if (linked.workspaceId !== asked.workspaceId) return { kind: "outsider" };
  if (linked.status === "stale") return { kind: "stale" };
  return linked.status === "linked"
    ? { kind: "confirmed", userId: linked.userId, role: linked.role }
    : { kind: "unconfirmed" };
}

/**
 * A confirmed person as the console's own signed-in caller, so what they are
 * shown and may do is what the console shows and lets them do. The policy
 * reads their role again on every decision.
 */
export function consoleCallerOf(
  person: Extract<SlackPerson, { kind: "confirmed" }>,
  workspaceId: string,
  requestId: string = crypto.randomUUID(),
): Caller {
  return callerFor(
    {
      kind: "user",
      id: person.userId,
      workspace_id: workspaceId,
      role: person.role,
      scopes: [...scopesForRole(person.role)],
    },
    { kind: "web" },
    requestId,
  );
}
