import type { StructuredLogger } from "@werft-ai/observability";
import {
  type IdentityStore,
  type LoginSettingsStore,
  messageOf,
  passwordClosedTo,
  type ResolvedWebSession,
} from "@werft-ai/platform";

/** The deletions of the workspace that are booked, and when the first begins. */
export type BookedDeletionsRead = (
  workspaceId: string,
) => Promise<{ count: number; firstAt: Date } | null>;

/** How long the console tells a person what was done to their account. */
const PERSONAL_NOTICE_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * What the console's notices tell this person. They are for the notices
 * alone: a read that fails is logged and leaves its notice out.
 */
export async function readPersonalNotices(
  deps: {
    identity: Pick<
      IdentityStore,
      | "primaryOwnerNamedAt"
      | "keysRevokedByAdmin"
      | "primaryOwnerGivenBy"
      | "noticesEndedByOthers"
    >;
    bookedDeletions?: BookedDeletionsRead | undefined;
    loginSettings?: Pick<LoginSettingsStore, "read"> | undefined;
    logger?: Pick<StructuredLogger, "warn"> | undefined;
  },
  { workspaceId, userId }: Pick<ResolvedWebSession, "workspaceId" | "userId">,
  primaryOwner: boolean,
) {
  const { identity } = deps;
  const of = [
    workspaceId,
    userId,
    new Date(Date.now() - PERSONAL_NOTICE_MS),
  ] as const;
  const read = <T, E>(name: string, work: () => Promise<T>, none: E) =>
    work().catch((error: unknown) => {
      deps.logger?.warn(`${name} notice not read`, { error: messageOf(error) });
      return none;
    });
  const [namedAt, revokedKeys, given, slackEnded] = await Promise.all([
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
  ]);
  return {
    namedAt,
    deletions:
      namedAt &&
      (await read(
        "Booked deletion",
        async () => (await deps.bookedDeletions?.(workspaceId)) ?? null,
        null,
      )),
    revokedKeys,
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
    slackEnded,
  };
}
