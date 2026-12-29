import { z } from "zod";

// How a server up to v0.7.0 reads and judges a workspace's permission policy,
// copied from it. A policy this server saves is given to it, and a policy it
// saved is judged by both: the answers may not differ. Not to be changed with
// the product.

const ACTIONS = [
  "audit_log.read",
  "agent.create",
  "session.submit",
  "session.control",
] as const;
export type FormerAction = (typeof ACTIONS)[number];
type Rule = { action: FormerAction; effect: "allow" | "deny" };

const rule = z.strictObject({
  action: z.enum(ACTIONS),
  effect: z.enum(["allow", "deny"]),
});
const group = z.strictObject({
  id: z.uuid().toLowerCase(),
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[^\p{Cc}\p{Cf}]+$/u),
  permissions: z.array(rule),
});
const role = group.extend({ groups: z.array(group.shape.id) });
const schema = z.strictObject({
  version: z.literal(1),
  workspace_id: z.uuid().toLowerCase(),
  groups: z.array(group),
  roles: z.array(role),
  assignments: z.array(
    z.strictObject({
      target: z.discriminatedUnion("kind", [
        z.strictObject({ kind: z.literal("user"), id: z.uuid() }),
        z.strictObject({ kind: z.literal("team"), id: z.uuid() }),
      ]),
      roles: z.array(role.shape.id),
      groups: z.array(group.shape.id),
      permissions: z.array(rule),
    }),
  ),
});
export type FormerPermissionPolicy = z.infer<typeof schema>;

function unique(values: string[]) {
  const set = new Set(values);
  if (set.size !== values.length) throw new Error("duplicate_entry");
  return set;
}

export function readFormerPolicy(input: unknown): FormerPermissionPolicy {
  const policy = schema.parse(input);
  const groups = unique(policy.groups.map((one) => one.id));
  const roles = unique(policy.roles.map((one) => one.id));
  unique(
    policy.assignments.map((one) => `${one.target.kind}:${one.target.id}`),
  );
  for (const list of [policy.roles, policy.groups])
    unique(list.map((one) => one.name.normalize("NFKC").toLowerCase()));
  for (const entry of [
    ...policy.groups,
    ...policy.roles,
    ...policy.assignments,
  ]) {
    unique(entry.permissions.map((one) => one.action));
    if ("groups" in entry)
      for (const id of unique(entry.groups))
        if (!groups.has(id)) throw new Error("unknown_group");
    if ("roles" in entry)
      for (const id of unique(entry.roles))
        if (!roles.has(id)) throw new Error("unknown_role");
  }
  return policy;
}

export type FormerPerson = {
  id: string;
  teams: readonly string[];
  role: "owner" | "member";
  primaryOwner: boolean;
};

/** Whether each action was theirs, before what each asks of its target. */
export function judgeFormerPolicy(input: unknown, person: FormerPerson) {
  const policy = readFormerPolicy(input);
  const rulesOf = (ids: readonly string[]) =>
    policy.groups.filter(({ id }) => ids.includes(id)).flatMap(rules);
  const rules = (entry: { permissions: Rule[] }) => entry.permissions;
  const reaching = policy.assignments
    .filter(({ target }) =>
      target.kind === "user"
        ? target.id === person.id
        : person.teams.includes(target.id),
    )
    .flatMap((entry) => [
      ...entry.permissions,
      ...rulesOf(entry.groups),
      ...policy.roles
        .filter(({ id }) => entry.roles.includes(id))
        .flatMap((one) => [...one.permissions, ...rulesOf(one.groups)]),
    ])
    .filter(({ effect }) => !person.primaryOwner || effect !== "deny");
  return Object.fromEntries(
    ACTIONS.map((action) => {
      const effects = reaching
        .filter((one) => one.action === action)
        .map(({ effect }) => effect);
      const base = person.role === "owner" || action !== "audit_log.read";
      return [
        action,
        effects.includes("deny") ? false : effects.includes("allow") || base,
      ];
    }),
  ) as Record<FormerAction, boolean>;
}
