/**
 * The names the API took before the roles became owner, member, team manager,
 * team member and agent manager, and before two archive settings became one. A
 * request that still uses one is refused with the name it has now: read as an
 * unknown field it could be left out in silence, and the caller would believe
 * it was saved.
 */
export const RENAMED = { reason_code: "renamed" } as const;

/** Where a body or a query holds the old name, and what stands there now. */
const FIELDS: Readonly<Record<string, string>> = {
  emergency_admin_user_id:
    "`emergency_admin_user_id` is gone: only the primary owner signs in with a password while password login is off",
  "keep.admin_team_ids":
    "`keep.admin_team_ids` is now `keep.additional_team_ids`",
  "keep.admin_user_ids": "`keep.admin_user_ids` is now `keep.manager_user_ids`",
  ownerless: "`ownerless` is now `without_manager`",
  session_archive_after_days:
    "`session_archive_after_days` is now `after_days` of `session_archiving`",
  session_archive_dry_run:
    "`session_archive_dry_run` is now `mode` of `session_archiving`: `count` only counts, `move` moves",
};

const VALUES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  relation: { administered: "assigned" },
  role: { admin: "owner", lead: "manager" },
};

/** The first match wins, so a longer path stands before the one it starts with. */
const PATHS: readonly (readonly [RegExp, string])[] = [
  [
    /^\/v1\/agents\/[^/]+\/admins\/users\/[^/]+$/,
    "/v1/agents/{id}/managers/{user_id}",
  ],
  [
    /^\/v1\/agents\/[^/]+\/admins\/teams\/[^/]+$/,
    "/v1/agents/{id}/additional-teams/{team_id}",
  ],
  [
    /^\/v1\/agents\/[^/]+\/admins$/,
    "/v1/agents/{id}/managers for people and /v1/agents/{id}/additional-teams for teams",
  ],
  [/^\/v1\/administered-agents$/, "/v1/assigned-agents"],
  [
    /^\/v1\/ownerless-agents\/[^/]+\/admins$/,
    "/v1/agents-without-manager/{id}/assignment",
  ],
  [/^\/v1\/ownerless-agents$/, "/v1/agents-without-manager"],
  [
    /^\/v1\/admin\/.+$/,
    "under /v1/workspace/ in place of /v1/admin/, the rest unchanged",
  ],
];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What a body or a query says under an old name, or null. */
export function renamedIn(input: unknown): string | null {
  if (!isRecord(input)) return null;
  for (const [path, said] of Object.entries(FIELDS)) {
    const [name = "", inner] = path.split(".");
    if (!Object.hasOwn(input, name)) continue;
    const held = input[name];
    if (inner === undefined || (isRecord(held) && Object.hasOwn(held, inner)))
      return said;
  }
  for (const [name, values] of Object.entries(VALUES)) {
    const held = Object.hasOwn(input, name) ? input[name] : undefined;
    if (typeof held !== "string" || !Object.hasOwn(values, held)) continue;
    return `\`${name}\` \`${held}\` is now \`${values[held]}\``;
  }
  return null;
}

/** Where an old path is now, or null. */
export const renamedPath = (path: string): string | null => {
  const to = PATHS.find(([old]) => old.test(path))?.[1];
  return to === undefined ? null : `This path is now ${to}`;
};
