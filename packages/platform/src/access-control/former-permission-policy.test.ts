import { describe, expect, test } from "bun:test";
import type { PermissionPolicy } from "@werft-ai/contracts";
import {
  type FormerAction,
  type FormerPermissionPolicy,
  type FormerPerson,
  judgeFormerPolicy,
  readFormerPolicy,
} from "@werft-ai/testkit/former-permission-policy";
import { storedPermissionPolicy } from "./former-permission-policy.ts";
import {
  emptyPermissionPolicy,
  exportPermissionPolicy,
  permissionEffect,
  permissionSources,
  previewPermissionPolicy,
  validatePermissionPolicy,
} from "./permission-policy.ts";
import { SessionServiceError } from "./service-errors.ts";

const ACTIONS: FormerAction[] = [
  "audit_log.read",
  "agent.create",
  "session.submit",
  "session.control",
];
const workspace = crypto.randomUUID();
const teams = [crypto.randomUUID(), crypto.randomUUID()];
const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
/** Each person, in every mix of teams, as a member, an owner and the primary one. */
const PEOPLE: FormerPerson[] = ids.flatMap((id) =>
  [[], [teams[0]], [teams[1]], teams].flatMap((inTeams) =>
    (["member", "owner", "primary"] as const).map((as) => ({
      id,
      teams: inTeams as string[],
      role: as === "member" ? ("member" as const) : ("owner" as const),
      primaryOwner: as === "primary",
    })),
  ),
);

const judge = (policy: PermissionPolicy, person: FormerPerson) => {
  const sources = permissionSources(
    policy,
    person.id,
    new Set(person.teams),
    person.primaryOwner,
  );
  return Object.fromEntries(
    ACTIONS.map((action) => {
      const effect = permissionEffect(action, sources);
      const base = person.role === "owner" || action !== "audit_log.read";
      return [action, effect === null ? base : effect === "allow"];
    }),
  );
};

/** Both servers' answers for everyone, on what the former one saved or exported. */
function sameForEveryone(former: FormerPermissionPolicy) {
  const policy = validatePermissionPolicy(former, workspace);
  const stored = storedPermissionPolicy(policy);
  for (const person of PEOPLE) {
    const before = judgeFormerPolicy(former, person);
    expect(judge(policy, person)).toEqual(before);
    // Saved by this server, the former one reads it, and says the same.
    expect(judgeFormerPolicy(stored, person)).toEqual(before);
  }
  // Read, saved and read again it does not move.
  expect(validatePermissionPolicy(stored, workspace)).toEqual(policy);
  return policy;
}

const allow = (action: FormerAction) => ({ action, effect: "allow" as const });
const deny = (action: FormerAction) => ({ action, effect: "deny" as const });
const group = (
  name: string,
  ...permissions: FormerPermissionPolicy["groups"][number]["permissions"]
) => ({ id: crypto.randomUUID(), name, permissions });
const former = (
  parts: Partial<FormerPermissionPolicy>,
): FormerPermissionPolicy => ({
  version: 1,
  workspace_id: workspace,
  groups: [],
  roles: [],
  assignments: [],
  ...parts,
});
const to = (
  kind: "user" | "team",
  id: string | undefined,
  parts: Partial<FormerPermissionPolicy["assignments"][number]>,
) => ({
  target: { kind, id: id ?? "" },
  roles: [],
  groups: [],
  permissions: [],
  ...parts,
});

const audits = group("Audit", allow("audit_log.read"), deny("session.submit"));
const direct = group("Reviewer", deny("agent.create"));
const unused = group("Later", allow("agent.create"));
const reviewer = {
  ...group("Reviewer", deny("audit_log.read"), allow("session.submit")),
  groups: [audits.id],
};
const MIXED = former({
  groups: [audits, direct, unused],
  roles: [reviewer],
  assignments: [
    to("team", teams[0], { roles: [reviewer.id], groups: [direct.id] }),
    to("user", ids[0], {
      groups: [audits.id, direct.id],
      permissions: [allow("agent.create")],
    }),
    to("user", ids[1], { permissions: [deny("session.control")] }),
  ],
});

describe("a policy with groups, as the release before saved it", () => {
  test("reads as roles alone: merged where a role held it, a role of its own where it was given, kept where nothing used it", () => {
    expect(sameForEveryone(MIXED)).toEqual({
      version: 1,
      workspace_id: workspace,
      roles: [
        {
          id: reviewer.id,
          name: "Reviewer",
          // Allowed and denied at once, it was denied.
          permissions: [deny("audit_log.read"), deny("session.submit")],
        },
        audits,
        { ...direct, name: "Reviewer 2" },
        unused,
      ],
      assignments: [
        {
          target: { kind: "team", id: teams[0] ?? "" },
          roles: [reviewer.id, direct.id],
          permissions: [],
        },
        {
          target: { kind: "user", id: ids[0] ?? "" },
          roles: [audits.id, direct.id],
          permissions: [allow("agent.create")],
        },
        {
          target: { kind: "user", id: ids[1] ?? "" },
          roles: [],
          permissions: [deny("session.control")],
        },
      ],
    });
  });

  test("a group only roles held is in them, and no role of its own", () => {
    const policy = sameForEveryone({
      ...MIXED,
      assignments: [to("team", teams[0], { roles: [reviewer.id] })],
      groups: [audits],
    });
    expect(policy.roles.map(({ id }) => id)).toEqual([reviewer.id]);
  });

  test("a name taken gets the next free number within its length, and an id taken another that stays", () => {
    const long = "가".repeat(97) + "👍";
    const role = (name: string, id: string = crypto.randomUUID()) => ({
      ...group(name),
      id,
      groups: [],
    });
    const policy = sameForEveryone(
      former({
        groups: [
          { ...direct, name: "ＡＢＣ" },
          { ...unused, name: long },
          // The name the first of these is about to be given.
          { ...audits, name: "abc 3" },
        ],
        roles: [role("abc", direct.id), role("ABC 2"), role(long)],
        assignments: [to("user", ids[0], { groups: [direct.id] })],
      }),
    );
    const [first, second, third] = policy.roles.slice(3);
    expect(first?.name).toBe("ＡＢＣ 3");
    expect(second?.name).toBe(`${"가".repeat(97)} 2`);
    expect(third?.name).toBe("abc 3 2");
    expect(first?.id).not.toBe(direct.id);
    expect(policy.assignments[0]?.roles).toEqual([first?.id ?? ""]);
  });

  test("any mix of roles, groups and exceptions judges everyone as before", () => {
    // A small generator of its own, so a failure is the same one again.
    let seed = 4026;
    const upTo = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    const some = <T>(values: readonly T[]) =>
      values.filter(() => upTo(2) === 0);
    const rules = () =>
      some(ACTIONS).map((action) => (upTo(2) ? allow(action) : deny(action)));
    const all = [
      ...teams.map((id) => ["team", id] as const),
      ...ids.map((id) => ["user", id] as const),
    ];
    for (let round = 0; round < 150; round += 1) {
      const groups = [0, 1, 2].map((n) => group(`Name ${n}`, ...rules()));
      const roles = [1, 2, 3].map((n) => ({
        ...group(`Name ${n}`, ...rules()),
        groups: some(groups).map(({ id }) => id),
      }));
      sameForEveryone(
        former({
          groups,
          roles,
          assignments: some(all).map(([kind, id]) =>
            to(kind, id, {
              roles: some(roles).map((role) => role.id),
              groups: some(groups).map((one) => one.id),
              permissions: rules(),
            }),
          ),
        }),
      );
    }
  });
});

describe("a file exported before, and an undo", () => {
  const live = {
    user: new Set(ids),
    team: new Set(teams),
    primaryOwner: null,
    previous: null,
  };

  test("a former file is reviewed as roles, and is no change to the policy it was exported from", () => {
    const policy = validatePermissionPolicy(MIXED, workspace);
    for (const file of [
      JSON.stringify(MIXED),
      exportPermissionPolicy(MIXED as unknown as PermissionPolicy, "yaml"),
    ]) {
      expect(previewPermissionPolicy(policy, file, live)).toEqual({
        policy,
        changes: [],
      });
      const over = previewPermissionPolicy(
        emptyPermissionPolicy(workspace),
        file,
        live,
      );
      expect(over.policy).toEqual(policy);
      expect(over.changes.map(({ section }) => section)).toEqual([
        "roles",
        "roles",
        "roles",
        "roles",
        "assignments",
        "assignments",
        "assignments",
      ]);
    }
  });

  test("what is exported now names no group", () => {
    const policy = validatePermissionPolicy(MIXED, workspace);
    for (const format of ["json", "yaml"] as const) {
      const file = exportPermissionPolicy(policy, format);
      expect(file).not.toContain("group");
      expect(validatePermissionPolicy(file, workspace)).toEqual(policy);
    }
  });

  test("a rule on an action nothing is judged by any more is left out, wherever it stands", () => {
    const retired = {
      action: "conversation.hide_request",
      effect: "deny",
    } as never;
    const withRetired = <T extends { permissions: unknown[] }>(entry: T) => ({
      ...entry,
      permissions: [retired, ...entry.permissions],
    });
    const saved = {
      ...MIXED,
      groups: MIXED.groups.map(withRetired),
      roles: MIXED.roles.map(withRetired),
      assignments: MIXED.assignments.map(withRetired),
    };
    const policy = validatePermissionPolicy(MIXED, workspace);
    expect(validatePermissionPolicy(saved, workspace)).toEqual(policy);
    const rolesAlone = {
      ...policy,
      roles: policy.roles.map(withRetired),
      assignments: policy.assignments.map(withRetired),
    };
    expect(validatePermissionPolicy(rolesAlone, workspace)).toEqual(policy);
  });

  test("one the release before would have refused is refused, and so is one of both shapes", () => {
    const { groups: _, ...without } = MIXED;
    const [first] = MIXED.assignments;
    if (!first) throw new Error("no fixture assignment");
    for (const [input, reason] of [
      [without, "invalid_schema"],
      [
        { ...emptyPermissionPolicy(workspace), roles: [audits], groups: [] },
        "invalid_schema",
      ],
      [{ ...MIXED, extra: true }, "invalid_schema"],
      [{ ...MIXED, assignments: [{ ...first, where: {} }] }, "invalid_schema"],
      [{ ...MIXED, groups: [audits, direct] }, null],
      [{ ...MIXED, groups: [audits, unused] }, "unknown_group"],
      [
        { ...MIXED, groups: [direct, unused], assignments: [] },
        "unknown_group",
      ],
      [
        {
          ...MIXED,
          groups: [audits, { ...audits, name: "Twice" }],
          assignments: [],
        },
        "duplicate_entry",
      ],
      [
        {
          ...MIXED,
          groups: [
            {
              ...audits,
              permissions: [allow("agent.create"), deny("agent.create")],
            },
          ],
          assignments: [],
        },
        "duplicate_entry",
      ],
      [
        { ...MIXED, groups: [...MIXED.groups, group("LATER ")] },
        "duplicate_entry",
      ],
      [
        {
          ...MIXED,
          groups: [
            audits,
            direct,
            group("Both", allow("agent.create"), deny("agent.create")),
          ],
        },
        "duplicate_entry",
      ],
      [
        {
          ...MIXED,
          roles: [
            {
              ...reviewer,
              permissions: [allow("agent.create"), deny("agent.create")],
            },
          ],
        },
        "duplicate_entry",
      ],
      [
        { ...MIXED, roles: [{ ...reviewer, groups: [audits.id, audits.id] }] },
        "duplicate_entry",
      ],
      [
        {
          ...MIXED,
          assignments: [{ ...first, groups: [direct.id, direct.id] }],
        },
        "duplicate_entry",
      ],
      [
        {
          ...MIXED,
          groups: [
            audits,
            direct,
            {
              ...group("Managers"),
              permissions: [{ action: "member.manage", effect: "allow" }],
            },
          ],
        },
        "not_assignable",
      ],
    ] as const) {
      const read = () => validatePermissionPolicy(input, workspace);
      if (reason === null) {
        expect(read).not.toThrow();
        expect(() => readFormerPolicy(input)).not.toThrow();
        continue;
      }
      expect(() => readFormerPolicy(input)).toThrow();
      expect(read).toThrow(SessionServiceError);
      expect(read).toThrow(
        expect.objectContaining({ details: { reason_code: reason } }),
      );
    }
  });
});
