import { type SQL, sql } from "drizzle-orm";
import {
  memberTeamMembers,
  memberTeams,
  sessionShareTargets,
} from "../schema.ts";
import { uuidIn, uuidOrNull } from "./conversation-visibility.ts";

/** Whom a share names, and which of them only view the session. */
export type Named = {
  userIds: string[];
  teamIds: string[];
  viewOnlyUserIds: string[];
  viewOnlyTeamIds: string[];
};

/** Whom the rows of `session_share_targets` name. */
export function namedBy(
  targets: readonly {
    userId: string | null;
    teamId: string | null;
    viewOnly: boolean;
  }[],
): Named {
  const views = targets.filter((target) => target.viewOnly);
  return {
    userIds: targets.flatMap(({ userId }) => userId ?? []),
    teamIds: targets.flatMap(({ teamId }) => teamId ?? []),
    viewOnlyUserIds: views.flatMap(({ userId }) => userId ?? []),
    viewOnlyTeamIds: views.flatMap(({ teamId }) => teamId ?? []),
  };
}

/** Those a change names, with what each may do when it does not say. */
export function namedAnew(
  { userIds, teamIds }: Pick<Named, "userIds" | "teamIds">,
  asked: {
    viewOnlyUserIds?: readonly string[];
    viewOnlyTeamIds?: readonly string[];
  },
  current: Named,
): Named {
  const among = (ids: string[], chosen: readonly string[]) => {
    const views = new Set(chosen.map((id) => id.toLowerCase()));
    return ids.filter((id) => views.has(id));
  };
  return {
    userIds,
    teamIds,
    viewOnlyUserIds: among(
      userIds,
      asked.viewOnlyUserIds ?? current.viewOnlyUserIds,
    ),
    viewOnlyTeamIds: among(
      teamIds,
      asked.viewOnlyTeamIds ?? current.viewOnlyTeamIds,
    ),
  };
}

export const sameNamed = (a: Named, b: Named): boolean =>
  (["userIds", "teamIds", "viewOnlyUserIds", "viewOnlyTeamIds"] as const).every(
    (key) =>
      a[key].length === b[key].length &&
      a[key].every((id) => b[key].includes(id)),
  );

/** What the change's receipt keeps of it. */
export const viewOnlyKept = (named: Named) => ({
  ...(named.userIds.length > 0 && {
    view_only_user_ids: named.viewOnlyUserIds,
  }),
  ...(named.teamIds.length > 0 && {
    view_only_team_ids: named.viewOnlyTeamIds,
  }),
});

/** `namedBy`, the other way. */
export const targetsOf = (named: Named) => [
  ...named.userIds.map((userId) => ({
    userId,
    teamId: null,
    viewOnly: named.viewOnlyUserIds.includes(userId),
  })),
  ...named.teamIds.map((teamId) => ({
    userId: null,
    teamId,
    viewOnly: named.viewOnlyTeamIds.includes(teamId),
  })),
];

/**
 * A query of the `id`s, of `sessionIds`, whose share keeps the person to
 * reading: every way it names them, by themselves or through a team they are
 * in now, was chosen to be view-only, and one that was not lets them go on.
 * Work handed on is as the session that handed it is. Whoever holds the
 * session is not limited by its share, and no share names a service key.
 * Null where there is nothing to ask.
 */
export function sharedToView(
  sessionIds: readonly string[],
  viewer: { userId: string | SQL | null; apiKeyId: string | null },
): SQL | null {
  const person =
    typeof viewer.userId === "string"
      ? uuidOrNull(viewer.userId)
      : viewer.userId;
  if (person === null) return null;
  return sql`SELECT vs.id FROM sessions vs
    JOIN sessions named ON named.id = ANY (ARRAY[vs.id, vs.handed_from_session_id])
    WHERE ${uuidIn(sql`vs.id`, sessionIds)}
      AND named.created_by_user_id IS DISTINCT FROM ${person}::uuid
      AND (named.created_by_user_id IS NOT NULL
        OR named.created_by_api_key_id IS DISTINCT FROM ${uuidOrNull(viewer.apiKeyId)}::uuid)
      AND (SELECT bool_and(vt.view_only) FROM ${sessionShareTargets} vt
        WHERE vt.session_id = named.id AND (vt.user_id = ${person}::uuid
          OR EXISTS (SELECT 1 FROM ${memberTeams} vm
            JOIN ${memberTeamMembers} vmm ON vmm.team_id = vm.id AND vmm.removed_at IS NULL
            WHERE vm.id = vt.team_id AND vm.archived_at IS NULL
              AND vmm.user_id = ${person}::uuid)))`;
}
