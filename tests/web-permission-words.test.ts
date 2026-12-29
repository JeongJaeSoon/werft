import { expect, test } from "bun:test";
import { WHO_MAY } from "../apps/web/src/auth/guard.tsx";
import {
  MATRIX_ROLES,
  type MatrixRole,
  matrixCell,
} from "../apps/web/src/routes/permissions/matrix-cells.ts";
import {
  type AuthorizationAction,
  actionAppliesTo,
} from "../packages/contracts/src/index.ts";
import { permissionMatrix } from "../packages/platform/src/access-control/permission-policy.ts";
import {
  on,
  onAgent,
  onSession,
  onWorkspace,
  type Person,
  reason,
  type World,
} from "../packages/platform/src/testing/decision-world.ts";

// The console's own words of who may do what, held to the server's decisions.

const TARGETS = [
  onWorkspace,
  onAgent,
  onSession,
  on("team"),
  on("conversation"),
  on("surface_binding"),
  on("user"),
];

/** Who stands for each role: that role somewhere, and a member elsewhere. */
const STANDS: Record<MatrixRole, [Person, World]> = {
  owner: ["admin", {}],
  member: ["outside", {}],
  teamManager: ["agent_admin", {}],
  teamMember: ["team_member", {}],
  // Named on the agent alone: in none of its teams.
  agentManager: [
    "agent_admin",
    { agents: { relationToTeam: async () => null } },
  ],
};

async function mayAnywhere(
  person: Person,
  action: AuthorizationAction,
  world: World = {},
) {
  const answers = await Promise.all(
    TARGETS.filter(({ kind }) => actionAppliesTo(action, kind)).map((target) =>
      reason(person, action, target, {
        ...world,
        // Frozen, or a frozen session's own action has no one to let in.
        sessions: { frozen: async () => true },
      }),
    ),
  );
  return answers.includes("ok");
}

test("each cell of the matrix says what the server lets that role do", async () => {
  const wrong: string[] = [];
  for (const row of permissionMatrix) {
    for (const [role] of MATRIX_ROLES) {
      const cell = matrixCell({ ...row, roles: [...row.roles] }, role);
      const [person, world] = STANDS[role];
      const may = await mayAnywhere(person, row.action, world);
      const right =
        cell === "permissions.noAccess"
          ? !may
          : cell === "permissions.reason"
            ? !may && (await mayAnywhere("primary", row.action))
            : // What is judged by the thing itself is promised to no one.
              may || row.check !== "role";
      if (!right) wrong.push(`${row.action} ${role}: ${cell}`);
    }
  }
  expect(wrong).toEqual([]);
});

test("the reason a control is withheld names those the server lets do it", async () => {
  const said: Record<string, MatrixRole[]> = {
    primaryOwner: [],
    owner: ["owner"],
    agentManager: ["owner", "agentManager", "teamManager"],
    agentTeam: ["owner", "agentManager", "teamManager", "teamMember"],
    teamManager: ["owner", "teamManager"],
    team: ["owner", "teamManager", "teamMember"],
    member: MATRIX_ROLES.map(([role]) => role),
  };
  for (const [action, who] of Object.entries(WHO_MAY)) {
    const may: MatrixRole[] = [];
    for (const [role] of MATRIX_ROLES) {
      const [person, world] = STANDS[role];
      if (await mayAnywhere(person, action as AuthorizationAction, world))
        may.push(role);
    }
    expect([action, may.sort()]).toEqual([
      action,
      [...(said[who] ?? [])].sort(),
    ]);
    expect(await mayAnywhere("primary", action as AuthorizationAction)).toBe(
      true,
    );
  }
});
