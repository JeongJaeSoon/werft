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
  /**
   * What a refusal names. Only `guest_disabled` says they are a guest, or of
   * another organization: one word for both.
   */
  reason: Extract<
    AuthorizationReason,
    "guest_disabled" | "slack_account_unconfirmed" | "slack_account_unreadable"
  >;
};

/** What holds a person to the guest setting. */
export type HeldKind = Exclude<LinkedSurfaceKind, "member">;

const REASONS = {
  guest: "guest_disabled",
  external: "guest_disabled",
  unconfirmed: "slack_account_unconfirmed",
  unreadable: "slack_account_unreadable",
} as const satisfies Record<HeldKind, GuestStanding["reason"]>;

const MANAGERS: readonly WorkspaceRole[] = WORKSPACE_MANAGER_ROLES;

/**
 * Whether someone their linked accounts say is `kind` is held to the guest
 * setting: a guest whatever their role, and one of another organization or
 * one that cannot be told save an admin, who may be the one to put the
 * connection right. Null when they are not. `role` is null for one who is no
 * member now.
 */
export const heldKindOf = (
  kind: LinkedSurfaceKind,
  role: WorkspaceRole | null,
): HeldKind | null =>
  kind === "member" ||
  (kind !== "guest" && role !== null && MANAGERS.includes(role))
    ? null
    : kind;

/** Someone who is no member, by what is told of them; empty for anyone else. */
export type OutsiderStanding = {
  /** Set while the guest setting holds them. */
  guest?: GuestStanding;
  /** The user of another organization's person who is no guest. */
  externalUserId?: string;
  /** What they are cannot be told now, an admin the setting lets by too. */
  untold?: true;
};

/**
 * What the person behind a caller is told to be, themselves or a personal
 * key's creator: one judgement for the console, the API and Slack. A Slack
 * event of now, in a channel or a direct message, alone says what the person
 * is; elsewhere their linked accounts do, and for a Slack press judged again
 * later (`judged_again`) both. Empty for a member, for anyone
 * with no linked account, and for a caller no person stands behind.
 */
export function createOutsiderStanding(deps: {
  setting: SlackGuestSetting;
  /** Without it no one off Slack is known as a guest. */
  linked: LinkedSurfaceKindCheckable | undefined;
}) {
  return async (
    reading: Extract<IdentityReading, { status: "ok" }>,
    surface: AuthorizationSurface,
  ): Promise<OutsiderStanding> => {
    const { principal } = reading;
    const person =
      principal.kind === "user"
        ? { userId: principal.id, role: principal.role }
        : reading.keyCreator;
    const workspaceId = principal.workspace_id;
    if (person === undefined || workspaceId === null) return {};
    const { userId, role } = person;
    const slack = surface.kind === "slack";
    const event: LinkedSurfaceKind =
      slack && surface.slack_user_kind === "guest" ? "guest" : "member";
    const linked =
      slack && surface.judged_again !== true
        ? undefined
        : await deps.linked?.kindOf({ workspaceId, userId });
    const told =
      linked === undefined || (slack && linked.kind !== "guest")
        ? event
        : linked.kind;
    const kind = heldKindOf(told, role);
    return {
      ...(kind === null
        ? {}
        : {
            guest: {
              userId,
              admitted: await deps.setting.enabled(workspaceId),
              reason: REASONS[kind],
            },
          }),
      ...(linked?.external === true && told !== "guest"
        ? { externalUserId: userId }
        : {}),
      ...(told === "unconfirmed" || told === "unreadable"
        ? { untold: true as const }
        : {}),
    };
  };
}
