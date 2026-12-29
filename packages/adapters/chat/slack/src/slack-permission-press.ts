import {
  SLACK_INTERACTION_ACTIONS,
  type SlackInteractionValue,
} from "@werft-ai/contracts";

/** What a button gives a permission request. */
export type SlackPermissionAnswer = {
  kind: "permission";
  decision: "allow" | "deny";
  remember?: "session";
  choice?: string;
};

// Several of one kind share a block, where Slack wants each id once.
const NUMBERED = [
  SLACK_INTERACTION_ACTIONS.questionOption,
  SLACK_INTERACTION_ACTIONS.permissionAllowChoice,
] as const;

/** The kind of a card's button, without the number told apart by. */
export const cardActionKind = (actionId: string): string =>
  NUMBERED.find((kind) => actionId.startsWith(`${kind}:`)) ?? actionId;

/**
 * The answer of a permission card's button, null for any other's. The option
 * of an MCP server's own rides in the value: the server judges it again.
 */
export function permissionAnswerOf(
  actionId: string,
  value: Pick<SlackInteractionValue, "o">,
): SlackPermissionAnswer | null {
  const choice = value.o === undefined ? {} : { choice: value.o };
  switch (cardActionKind(actionId)) {
    case SLACK_INTERACTION_ACTIONS.permissionAllow:
    case SLACK_INTERACTION_ACTIONS.permissionAllowChoice:
      return { kind: "permission", decision: "allow", ...choice };
    case SLACK_INTERACTION_ACTIONS.threadPostAllow:
      return { kind: "permission", decision: "allow" };
    case SLACK_INTERACTION_ACTIONS.permissionAllowSession:
      return { kind: "permission", decision: "allow", remember: "session" };
    case SLACK_INTERACTION_ACTIONS.permissionDeny:
    case SLACK_INTERACTION_ACTIONS.threadPostDeny:
      return { kind: "permission", decision: "deny" };
    default:
      return null;
  }
}

/** How the request then ended. */
export const permissionResultOf = ({
  decision,
  remember,
}: SlackPermissionAnswer) =>
  decision === "deny"
    ? "denied"
    : remember === "session"
      ? "allowedSession"
      : "allowed";
