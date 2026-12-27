import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  AUTHORIZATION_ACTION_VALUES,
  type AuthorizationAction,
  effectivePermissionsSchema,
  INSTALLATION_CONFIG,
  type PermissionPolicy,
} from "../packages/contracts/src/index.ts";
import { judgedAction } from "../packages/platform/src/access-control/action-rules.ts";
import {
  ASSIGNABLE_ACTIONS,
  emptyPermissionPolicy,
  permissionSources,
} from "../packages/platform/src/access-control/permission-policy.ts";
import { createPermissionService } from "../packages/platform/src/access-control/permission-service.ts";
import {
  callerFor,
  createAuthorizationPolicy,
} from "../packages/platform/src/access-control/policy.ts";
import {
  PEOPLE,
  type Person,
  roleOf,
  WORKSPACE,
} from "../packages/platform/src/testing/decision-world.ts";
import { personCell } from "../scripts/permission-matrix.ts";

// What the console says of one person ("permissions by member") against what
// the policy answers them, and every action against the code that asks for it.

const persons = Object.keys(PEOPLE) as Person[];
const no = async () => {
  throw new Error("unexpected call");
};

/** The console's results for a person, under one saved policy. */
async function resultsOf(person: Person, policy: PermissionPolicy) {
  const service = createPermissionService({
    authorization: createAuthorizationPolicy(),
    store: {
      directory: async () => ({
        revision: 1,
        policy,
        previous: null,
        users: persons.map((each) => ({
          id: PEOPLE[each],
          name: each,
          role: roleOf(each),
          ...(each === "primary" ? { primary_owner: true as const } : {}),
        })),
        teams: [],
      }),
      teamIds: async () => new Set<string>(),
      sources: no,
      replace: no,
    },
  });
  const manager = callerFor(
    {
      kind: "user",
      id: PEOPLE.admin,
      workspace_id: WORKSPACE,
      role: "owner",
      scopes: [],
    },
    { kind: "web" },
    "request",
  );
  const { permissions } = effectivePermissionsSchema.parse(
    await service.effective(manager, PEOPLE[person]),
  );
  return new Map(permissions.map((row) => [row.action, row.result]));
}

/**
 * The console knows a person's role and rules, not which agent or session is
 * asked about. So "allow" holds for everyone of that role wherever they
 * stand, a plain refusal for no one of it, and anything between depends on
 * the target.
 */
async function disagreements(assigned: PermissionPolicy["assignments"]) {
  const policy = { ...emptyPermissionPolicy(WORKSPACE), assignments: assigned };
  const found: string[] = [];
  for (const group of [
    ["primary"],
    ["admin"],
    ["agent_admin", "team_member", "team", "outside"],
  ] as const satisfies readonly (readonly Person[])[]) {
    const results = await Promise.all(
      group.map((person) => resultsOf(person, policy)),
    );
    for (const action of AUTHORIZATION_ACTION_VALUES) {
      const cells = await Promise.all(
        group.map((person) =>
          personCell(
            person,
            action,
            permissionSources(
              policy,
              PEOPLE[person],
              new Set(),
              person === "primary",
            ),
          ),
        ),
      );
      group.forEach((person, i) => {
        const result = results[i]?.get(action);
        const agrees =
          result === "allow"
            ? cells.every((cell) => cell === "yes")
            : result === "conditional"
              ? cells.some((cell) => cell !== "no")
              : cells.every((cell) => cell === "no");
        if (!agrees) found.push(`${person} ${action}: ${result} / ${cells}`);
      });
    }
  }
  return found;
}

test("a person's results say what the policy answers, for every action", async () => {
  expect(await disagreements([])).toEqual([]);
});

test("so do they under every grant and denial that can be assigned", async () => {
  for (const action of ASSIGNABLE_ACTIONS) {
    for (const effect of ["allow", "deny"] as const) {
      const found = await disagreements(
        persons.map((person) => ({
          target: { kind: "user" as const, id: PEOPLE[person] },
          permissions: [{ action, effect }],
          groups: [],
          roles: [],
        })),
      );
      expect({ action, effect, found }).toEqual({ action, effect, found: [] });
    }
  }
});

// Where an action's name is listed or described rather than asked for.
const LISTS =
  /\.test\.ts$|\/testing\/|\/(action-rules|permission-policy|openapi|schema-shared)\.ts$/;

test("the server asks for every action, or the action is one nothing uses yet", async () => {
  const uncalled = new Set<AuthorizationAction>(AUTHORIZATION_ACTION_VALUES);
  // A settings save and an import ask for the action each definition names.
  for (const { change } of Object.values(INSTALLATION_CONFIG))
    uncalled.delete(change as AuthorizationAction);
  for (const root of [
    "apps/control-host/src",
    "packages/platform/src",
    "packages/db/src",
  ]) {
    const cwd = join(import.meta.dir, "..", root);
    for await (const file of new Bun.Glob("**/*.ts").scan({ cwd })) {
      if (LISTS.test(`/${file}`)) continue;
      const source = await Bun.file(join(cwd, file)).text();
      for (const action of uncalled)
        if (source.includes(`"${action}"`)) uncalled.delete(action);
    }
  }
  // Its page lists these under "not used yet", and the policy refuses them.
  expect([...uncalled]).toEqual(
    AUTHORIZATION_ACTION_VALUES.filter((action) => !judgedAction(action)),
  );
});
