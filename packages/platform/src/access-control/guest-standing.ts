import {
  type AuthorizationReason,
  type AuthorizationSurface,
  WORKSPACE_MANAGER_ROLES,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import type {
  LinkedSurfaceKind,
  LinkedSurfaceKindCheckable,
} from "../surface/ports/linked-surface-people.ts";
import type { IdentityReading, SlackGuestSetting } from "./policy.ts";

/** A person held to the workspace's guest setting now. */
export type GuestStanding = {
  userId: string;
  /** The setting is on: the channels they are in are open to them. */
  admitted: boolean;
  /** What a refusal names. Only `guest_disabled` says they are a guest. */
  reason: Extract<
    AuthorizationReason,
    "guest_disabled" | "slack_account_unconfirmed" | "slack_account_unreadable"
  >;
};

const REASONS = {
  guest: "guest_disabled",
  unconfirmed: "slack_account_unconfirmed",
  unreadable: "slack_account_unreadable",
} as const satisfies Record<
  Exclude<LinkedSurfaceKind, "member">,
  GuestStanding["reason"]
>;

const MANAGERS: readonly WorkspaceRole[] = WORKSPACE_MANAGER_ROLES;

/**
 * Whether the guest setting holds the person behind a caller, themselves or
 * a personal key's creator: one judgement for the console, the API and Slack.
 * Slack's own events say what the person is; elsewhere their linked accounts
 * do. One that cannot be told is held to it too, save an admin, who may be
 * the one to put the connection right. Null for a member, for anyone with no
 * linked account, and for a caller no person stands behind.
 */
export function createGuestStanding(deps: {
  setting: SlackGuestSetting;
  /** Without it no one off Slack is known as a guest. */
  linked: LinkedSurfaceKindCheckable | undefined;
}) {
  return async (
    reading: Extract<IdentityReading, { status: "ok" }>,
    surface: AuthorizationSurface,
  ): Promise<GuestStanding | null> => {
    const { principal } = reading;
    const person =
      principal.kind === "user"
        ? { userId: principal.id, role: principal.role }
        : reading.keyCreator;
    const workspaceId = principal.workspace_id;
    if (person === undefined || workspaceId === null) return null;
    const { userId, role } = person;
    const kind =
      surface.kind === "slack"
        ? surface.slack_user_kind === "guest"
          ? "guest"
          : "member"
        : ((await deps.linked?.kindOf({ workspaceId, userId })) ?? "member");
    if (kind === "member") return null;
    if (kind !== "guest" && MANAGERS.includes(role)) return null;
    return {
      userId,
      admitted: await deps.setting.enabled(workspaceId),
      reason: REASONS[kind],
    };
  };
}
