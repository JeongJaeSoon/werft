import type { StructuredLogger } from "@werft-ai/observability";
import {
  type IdentityStore,
  type LoginMethodStore,
  type LoginSettingsStore,
  messageOf,
  passwordClosedTo,
  type ResolvedWebSession,
} from "@werft-ai/platform";

/** The deletions of the workspace that are booked, and when the first begins. */
export type BookedDeletionsRead = (
  workspaceId: string,
) => Promise<{ count: number; firstAt: Date } | null>;

/** Those let go since, not booked again, and when the last one was. */
export type ReleasedDeletionsRead = (
  workspaceId: string,
  since: Date,
) => Promise<{ count: number; at: Date } | null>;

/** How long the console tells a person what was done to their account. */
const PERSONAL_NOTICE_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * What the console's notices tell this person, as `/v1/auth/me` answers it but
 * for `given`. They are for the notices alone: a read that fails is logged and
 * leaves its notice out.
 */
export async function readPersonalNotices(
  deps: {
    identity: Pick<
      IdentityStore,
      | "primaryOwnerNamedAt"
      | "teamManagersMadeAt"
      | "keysRevokedByAdmin"
      | "primaryOwnerGivenBy"
      | "noticesEndedByOthers"
      | "newAdminsToldTo"
    >;
    bookedDeletions?: BookedDeletionsRead | undefined;
    releasedDeletions?: ReleasedDeletionsRead | undefined;
    loginMethods?: Pick<LoginMethodStore, "changes"> | undefined;
    loginSettings?: Pick<LoginSettingsStore, "read"> | undefined;
    logger?: Pick<StructuredLogger, "warn"> | undefined;
  },
  { workspaceId, userId }: Pick<ResolvedWebSession, "workspaceId" | "userId">,
  { primaryOwner, teams }: { primaryOwner: boolean; teams: boolean },
) {
  const { identity, releasedDeletions } = deps;
  const since = new Date(Date.now() - PERSONAL_NOTICE_MS);
  const of = [workspaceId, userId, since] as const;
  const read = <T, E>(name: string, work: () => Promise<T>, none: E) =>
    work().catch((error: unknown) => {
      deps.logger?.warn(`${name} notice not read`, { error: messageOf(error) });
      return none;
    });
  const { loginMethods } = deps;
  const [
    namedAt,
    revokedKeys,
    given,
    slackEnded,
    changes,
    released,
    admins,
    managersMadeAt,
  ] = await Promise.all([
    primaryOwner
      ? read("Primary owner", () => identity.primaryOwnerNamedAt(...of), null)
      : null,
    read("Revoked key", () => identity.keysRevokedByAdmin(...of), []),
    read(
      "Primary owner transfer",
      () => identity.primaryOwnerGivenBy(...of),
      null,
    ),
    primaryOwner
      ? read("Slack app", () => identity.noticesEndedByOthers(...of), null)
      : null,
    loginMethods
      ? read("Login method", () => loginMethods.changes(...of), [])
      : [],
    primaryOwner && releasedDeletions
      ? read(
          "Released deletion",
          () => releasedDeletions(workspaceId, since),
          null,
        )
      : null,
    read("New admin", () => identity.newAdminsToldTo(...of), []),
    teams
      ? read(
          "Team manager",
          () => identity.teamManagersMadeAt(workspaceId, since),
          null,
        )
      : null,
  ]);
  const deletions =
    namedAt &&
    (await read(
      "Booked deletion",
      async () => (await deps.bookedDeletions?.(workspaceId)) ?? null,
      null,
    ));
  return {
    ...(namedAt && { primary_owner_since: namedAt.toISOString() }),
    ...(managersMadeAt && {
      team_managers_made_at: managersMadeAt.toISOString(),
    }),
    ...(deletions && {
      booked_deletions: {
        count: deletions.count,
        first_at: deletions.firstAt.toISOString(),
      },
    }),
    ...(released && {
      deletions_released: {
        count: released.count,
        at: released.at.toISOString(),
      },
    }),
    ...(revokedKeys.length > 0 && {
      api_keys_revoked: revokedKeys.map((key) => ({
        name: key.name,
        revoked_at: key.revokedAt.toISOString(),
      })),
    }),
    ...(slackEnded && {
      slack_notices_ended: {
        at: slackEnded.at.toISOString(),
        by_name: slackEnded.byName,
      },
    }),
    ...(changes.length > 0 && {
      login_methods_changed: changes.map(({ at, change, method }) => ({
        at: at.toISOString(),
        change,
        method,
      })),
    }),
    ...(admins.length > 0 && {
      owners_added: admins.map(({ at, ...added }) => ({
        ...added,
        at: at.toISOString(),
      })),
    }),
    given: given && {
      ...given,
      // Unread, the password is as good as open: they are told to change it.
      password:
        given.hasPassword &&
        !(await read(
          "Password sign-in",
          () => passwordClosedTo(deps.loginSettings, userId, (work) => work()),
          false,
        )),
    },
  };
}
