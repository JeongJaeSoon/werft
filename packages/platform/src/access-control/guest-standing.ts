import {
  type AuthorizationAction,
  type AuthorizationReason,
  type AuthorizationSurface,
  relationHolds,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import type {
  LinkedSurfaceKind,
  LinkedSurfaceKindCheckable,
  LinkedSurfaceStanding,
} from "../surface/ports/linked-surface-people.ts";
import { membersOnlyOf } from "./action-rules.ts";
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

/**
 * Whether someone their linked accounts say is `kind` is held to the guest
 * setting: a guest whatever their role, and one of another organization or
 * one that cannot be told save an owner, who may be the one to put the
 * connection right. Null when they are not. `role` is null for one who is no
 * member now.
 */
export const heldKindOf = (
  kind: LinkedSurfaceKind,
  role: WorkspaceRole | null,
): HeldKind | null =>
  kind === "member" ||
  (kind !== "guest" && relationHolds("workspace", role, "owner"))
    ? null
    : kind;

/** Someone who is no member, by what is told of them; empty for anyone else. */
export type OutsiderStanding = {
  /** Set while the guest setting holds them. */
  guest?: GuestStanding;
  /** The user of another organization's person who is no guest. */
  externalUserId?: string;
  /** What they are cannot be told now, an owner the setting lets by too. */
  untold?: true;
};

/**
 * Whether someone may not give an approval the work waits on. It runs what it
 * allows with the rights of the turn's own people, so someone held to the
 * guest setting or of another organization, an owner too, gives one only where
 * all of the work was asked for by guests, and never past the one call
 * (`lasting`). A store that cannot say is a member's work.
 */
export async function approvalForMembers(
  outsider: OutsiderStanding,
  work: {
    lasting: boolean;
    guestsAlone: () => Promise<boolean> | undefined;
  },
): Promise<boolean> {
  if (outsider.guest === undefined && outsider.externalUserId === undefined) {
    return false;
  }
  return work.lasting || (await work.guestsAlone()) !== true;
}

/** Whether `action` is members' alone, and who asks is known to be none. */
export async function closedToOutsiders(
  action: AuthorizationAction,
  role: WorkspaceRole,
  standing: () => Promise<OutsiderStanding>,
): Promise<boolean> {
  const closed = membersOnlyOf(action);
  if (
    closed === undefined ||
    (closed === "or_owner" && relationHolds("workspace", role, "owner"))
  ) {
    return false;
  }
  const { guest, externalUserId } = await standing();
  return guest?.reason === "guest_disabled" || externalUserId !== undefined;
}

export type OutsiderReads = {
  setting: SlackGuestSetting;
  /** Without it no one off Slack is known as a guest. */
  linked: LinkedSurfaceKindCheckable | undefined;
};

async function standingAs(
  setting: SlackGuestSetting,
  {
    workspaceId,
    userId,
    role,
  }: { workspaceId: string; userId: string; role: WorkspaceRole | null },
  told: LinkedSurfaceStanding,
): Promise<OutsiderStanding> {
  const kind = heldKindOf(told.kind, role);
  return {
    ...(kind === null
      ? {}
      : {
          guest: {
            userId,
            admitted: await setting.enabled(workspaceId),
            reason: REASONS[kind],
          },
        }),
    ...(told.external && told.kind !== "guest"
      ? { externalUserId: userId }
      : {}),
    ...(told.kind === "unconfirmed" || told.kind === "unreadable"
      ? { untold: true as const }
      : {}),
  };
}

/**
 * Whether someone the approver table names is known to be unable to approve
 * the work, as a press of theirs is judged. One whose account cannot be told
 * now may be a member, so they still can.
 */
export async function keptFromApproving(
  deps: OutsiderReads,
  person: { workspaceId: string; userId: string; role: WorkspaceRole },
  guestsAlone: () => Promise<boolean>,
): Promise<boolean> {
  const told = await deps.linked?.kindOf(person);
  if (told === undefined || (told.kind !== "guest" && !told.external)) {
    return false;
  }
  const outsider = await standingAs(deps.setting, person, told);
  return (
    outsider.guest?.admitted === false ||
    approvalForMembers(outsider, { lasting: false, guestsAlone })
  );
}

/**
 * What the person behind a caller is told to be, themselves or a personal
 * key's creator: one judgement for the console, the API and Slack. A Slack
 * event of now, in a channel or a direct message, alone says what the person
 * is; elsewhere their linked accounts do, and for a Slack press judged again
 * later (`judged_again`) both. Empty for a member, for anyone
 * with no linked account, and for a caller no person stands behind.
 */
export function createOutsiderStanding(deps: OutsiderReads) {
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
    return standingAs(
      deps.setting,
      { workspaceId, userId, role },
      { kind: told, external: linked?.external === true },
    );
  };
}
