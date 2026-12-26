/**
 * Every relation a person may have to a resource, and what each holds besides
 * itself. A role is one of these: it is a person's to one workspace, team or
 * agent, never the person's alone, and one person may have several. A new
 * relation is a new name here; nothing ranks them, so one that stands beside
 * the others is written the same way.
 *
 * `team_viewer` is no role anyone is given: it is who the members of the team
 * that keeps the agents no team was named for are to those agents.
 */
export const RELATIONS = {
  workspace: { primary_owner: ["admin"], admin: ["member"], member: [] },
  team: { manager: ["member"], member: [] },
  agent: {
    manager: ["team_member"],
    team_member: ["team_viewer"],
    team_viewer: ["member"],
    member: [],
  },
} as const satisfies Record<string, Record<string, readonly string[]>>;

/** Each kind's relations, from the one that holds the others down. */
export const RELATION_VALUES = {
  workspace: ["primary_owner", "admin", "member"],
  team: ["manager", "member"],
  agent: ["manager", "team_member", "team_viewer", "member"],
} as const satisfies { [K in RelationKind]: readonly RelationTo<K>[] };

/** The kinds of resource a person has relations to. */
export type RelationKind = keyof typeof RELATIONS;
export type RelationTo<K extends RelationKind> = keyof (typeof RELATIONS)[K] &
  string;

/**
 * Whether one of `held` is `needed` or holds it. A name that is no relation
 * to such a resource, an earlier one's say, holds nothing.
 */
export function relationHolds<K extends RelationKind>(
  kind: K,
  held: string | null | undefined | readonly string[],
  needed: RelationTo<K>,
): boolean {
  if (held == null) return false;
  if (typeof held !== "string") {
    return held.some((one) => relationHolds(kind, one, needed));
  }
  const relations: Record<string, readonly string[]> = RELATIONS[kind];
  if (!Object.hasOwn(relations, held)) return false;
  return held === needed || relationHolds(kind, relations[held], needed);
}
