import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { AUTHORIZATION_ACTION_VALUES } from "../packages/contracts/src/index.ts";
import { typescriptFiles } from "./typescript-files.ts";

// Who may do what is judged from the relations of
// packages/contracts/src/access-control/relations.ts, in the policy and in the
// queries of packages/db/src/access-control/relations.ts
// (docs/architecture/permissions.md). Code elsewhere that compares a role or
// reads who is on a team would be a second judgement, so each place that does
// is listed here with what it is instead of one. A count that falls is lowered.

const root = join(import.meta.dir, "..");
const ACCESS = "packages/db/src/access-control";
const POLICY = "packages/platform/src/access-control/permission-policy.ts";

const ROLE_WORDS = new Set([
  "admin",
  "agent_manager",
  "lead",
  "manager",
  "member",
  "owner",
  "primary_owner",
  "team_member",
]);

/** Places that compare a role with a name, and what each is for. */
const ROLES: Record<string, [count: number, what: string]> = {
  "apps/control-host/src/api/routes/access-control/auth.ts": [
    1,
    "the signed-in answer names the primary owner to owners",
  ],
  "apps/control-host/src/cli/demo-accounts.ts": [1, "finds the demo's owner"],
  // The console draws what a person may do from the server's `actions`; these
  // say or set the role of the person a row is about.
  "apps/web/src/routes/invites.tsx": [1, "the role an invite is for"],
  "apps/web/src/routes/members.tsx": [3, "the role a row has and may be given"],
  "apps/web/src/routes/permissions/matrix-cells.ts": [
    2,
    "which column of the matrix a cell is in",
  ],
  "apps/web/src/routes/team-directory.tsx": [
    1,
    "lists a team's managers first, with their badge",
  ],
  "apps/web/src/routes/team-members.tsx": [
    4,
    "the role a row has and may be given, and who is left to manage",
  ],
  "apps/web/src/routes/workspace-danger.tsx": [
    1,
    "whom the ownership may be handed to",
  ],
  "packages/adapters/chat/slack/src/slack-outbox-enqueue.ts": [
    1,
    "words of a budget line for the one who sets it",
  ],
  "packages/contracts/src/access-control/authorization.ts": [
    1,
    "the scopes a workspace role signs in with",
  ],
  "packages/contracts/src/domain/slack-budget-notices.ts": [
    1,
    "words of a budget line for the one who sets it",
  ],
  [`${ACCESS}/access-ends.ts`]: [1, "keeps a workspace's last live owner"],
  [`${ACCESS}/identity.ts`]: [1, "counts live owners"],
  [`${ACCESS}/invites.ts`]: [1, "locks the owners a role change counts"],
  [`${ACCESS}/member-teams.ts`]: [
    4,
    "keeps a team's last manager, and names managers and owners",
  ],
  [`${ACCESS}/members.ts`]: [1, "locks the owners a disable counts"],
  [`${ACCESS}/new-admins.ts`]: [2, "whom a new owner is told to"],
  [`${ACCESS}/primary-owner.ts`]: [1, "who may be handed the ownership"],
  [`${ACCESS}/workspace-admins.ts`]: [2, "names the owners to ask"],
  "packages/db/src/surface/channel-owners.ts": [
    1,
    "the owners looked for in a private channel",
  ],
  "packages/db/src/surface/hiding-notices.ts": [
    1,
    "whom a deletion is told to",
  ],
  "packages/db/src/surface/member-access-notices.ts": [
    1,
    "the owners told what Slack did to a member's access",
  ],
  "packages/db/src/surface/mention-turn-retries.ts": [
    1,
    "words of a budget line for the one who sets it",
  ],
};

/** Places that read who is on a team or named on an agent. */
const PEOPLE: Record<string, string> = {
  [`${ACCESS}/agent-admins.ts`]: "names and takes off an agent's managers",
  [`${ACCESS}/agent-caller-limits.ts`]: "whose limit a person's calls count on",
  [`${ACCESS}/approval-wait-recipients.ts`]: "whom a waiting approval is told",
  [`${ACCESS}/invites.ts`]: "a member's teams and agents, as the list shows",
  [`${ACCESS}/locked-relations.ts`]: "the relations, read under lock",
  [`${ACCESS}/managing-team-change.ts`]: "moves an agent to another team",
  [`${ACCESS}/managing-team-keep-one.ts`]: "keeps a managing team's manager",
  [`${ACCESS}/member-teams.ts`]: "the teams and their people",
  [`${ACCESS}/memory-folder-readers.ts`]:
    "the people a team's memory folder is for, whatever their role in it",
  [`${ACCESS}/permission-store.ts`]: "the assignments of a person's teams",
  [`${ACCESS}/relations.ts`]: "the relations themselves",
  [`${ACCESS}/schema.ts`]: "the tables",
  [`${ACCESS}/session-shares.ts`]: "the teams a session is shared with",
  [`${ACCESS}/share-view-only.ts`]:
    "the teams a session is shared with to view, and nothing more",
  [`${ACCESS}/session-team.ts`]:
    "the team a session was shared with, over time",
  "packages/db/src/agents/agent-row.ts": "names the teams added to an agent",
  "packages/db/src/agents/agent-summaries.ts": "names an agent's managers",
  "packages/db/src/agents/agents.ts": "the creator, written as a manager",
  "packages/db/src/migration-safety.ts": "a table's size, for its migrations",
  "packages/db/src/access-control/person-columns.ts":
    "what becomes of each column that names a person",
};
const PEOPLE_TABLES =
  /\b(agentAdmins|agentAdminTeams|memberTeamMembers|agent_admins|agent_admin_teams|member_team_members)\b/;

/** Where every action is written down whether or not the server asks for it. */
const ACTION_LISTS = [
  "apps/web/",
  "packages/contracts/src/access-control/authorization.ts",
  "packages/contracts/src/access-control/authorization-requests.ts",
  "packages/platform/src/access-control/action-rules.ts",
  "packages/platform/src/access-control/permission-policy.ts",
  "apps/control-host/src/api/definitions/",
];

const wordOf = (node: ts.Node): string | null =>
  ts.isStringLiteralLike(node) && ROLE_WORDS.has(node.text) ? node.text : null;

/** Whether an expression reads a role or a relation, by the name it ends in. */
function namesRole(node: ts.Node): boolean {
  const name = ts.isPropertyAccessExpression(node)
    ? node.name.text
    : ts.isIdentifier(node)
      ? node.text
      : "";
  return /(role|relation)$/i.test(name);
}

const EQUALS = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);
const SQL_ROLE =
  /\brole\b"?\s*(?:=|<>|!=|IN|NOT IN)\s*\(?\s*'(?:owner|member|manager|admin|lead)'/gi;

/** How often a source compares a role with one of its names. */
export function roleComparisons(source: string, path = "one.ts"): number {
  let found = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isBinaryExpression(node) && EQUALS.has(node.operatorToken.kind)) {
      const { left, right } = node;
      if (
        (wordOf(right) !== null && namesRole(left)) ||
        (wordOf(left) !== null && namesRole(right))
      )
        found += 1;
    } else if (ts.isSwitchStatement(node) && namesRole(node.expression)) {
      found += node.caseBlock.clauses.filter(
        (clause) => ts.isCaseClause(clause) && wordOf(clause.expression),
      ).length;
    } else if (ts.isCallExpression(node)) {
      const [first, second] = node.arguments;
      const callee = node.expression;
      // eq(memberships.role, "owner"), and ["owner"].includes(role).
      if (first && second && namesRole(first) && wordOf(second) !== null)
        found += 1;
      if (
        first &&
        namesRole(first) &&
        ts.isPropertyAccessExpression(callee) &&
        ts.isArrayLiteralExpression(callee.expression) &&
        callee.expression.elements.some((one) => wordOf(one) !== null)
      )
        found += 1;
    } else if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddleOrTemplateTail(node)
    ) {
      found += node.text.match(SQL_ROLE)?.length ?? 0;
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true));
  return found;
}

const withoutComments = (text: string) =>
  text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const sources = async () => {
  const roots = ["apps", "packages", "packages/adapters"].flatMap((group) =>
    readdirSync(join(root, group)).map((name) => join(root, group, name)),
  );
  const found = await Promise.all(
    [
      ...roots,
      ...["chat", "execution", "forge", "runtimes"].flatMap((kind) =>
        readdirSync(join(root, "packages/adapters", kind)).map((name) =>
          join(root, "packages/adapters", kind, name),
        ),
      ),
    ].map((directory) =>
      typescriptFiles(directory, (name) => !/\.test\.tsx?$/.test(name)).catch(
        () => [],
      ),
    ),
  );
  return [...new Set(found.flat())]
    .map((file) => file.slice(root.length + 1))
    .filter(
      (path) =>
        path.includes("/src/") &&
        !/\/(testing|testkit|test-support)\//.test(path) &&
        !path.endsWith(".gen.ts"),
    )
    .map((path) => ({ path, text: readFileSync(join(root, path), "utf8") }));
};

describe("who may do what is judged in one place", () => {
  test("a role is compared with a name only where it is listed, as often as listed", async () => {
    const found = Object.fromEntries(
      (await sources())
        .map(({ path, text }) => [path, roleComparisons(text, path)] as const)
        .filter(([, count]) => count > 0),
    );
    expect(found).toEqual(
      Object.fromEntries(
        Object.entries(ROLES).map(([path, [count]]) => [path, count]),
      ),
    );
  });

  test("who is on a team or named on an agent is read only where it is listed", async () => {
    const found = (await sources())
      .filter(
        ({ path, text }) =>
          path.startsWith("packages/db/") &&
          PEOPLE_TABLES.test(withoutComments(text)),
      )
      .map(({ path }) => path);
    expect(found.sort()).toEqual(Object.keys(PEOPLE).sort());
  });

  test("whom an assignment reaches and what reaches a person are each read in one place", async () => {
    const found = (await sources()).map(({ path, text }) => ({
      path,
      code: withoutComments(text),
    }));
    const where = (pattern: RegExp) =>
      found.flatMap(({ path, code }) =>
        (code.match(pattern) ?? []).map(() => path),
      );
    // A new kind of target, or a role that holds for some agents only, is
    // added in these and nowhere else.
    expect(where(/\bfunction permissionSources\b/g)).toEqual([POLICY]);
    expect(where(/\bof policy\.assignments\b(?=[^;]*continue)/g)).toEqual([
      POLICY,
    ]);
    const store = `${ACCESS}/permission-store.ts`;
    expect(
      where(/\binnerJoin\(memberTeamMembers\b/g).filter((at) => at === store),
    ).toEqual([store]);
    // The rows are read and written by the one store.
    expect(
      [
        ...new Set(
          where(
            /\bworkspacePermissionPolicies\b|\bworkspace_permission_policies\b/g,
          ),
        ),
      ].sort(),
    ).toEqual([
      "packages/contracts/src/access-control/settings.ts",
      `${ACCESS}/permission-store.ts`,
      `${ACCESS}/person-columns.ts`,
      `${ACCESS}/schema-permissions.ts`,
      "packages/db/src/migration-safety.ts",
    ]);
  });

  test("every action is asked for somewhere", async () => {
    const asking = (await sources())
      .filter(({ path }) => !ACTION_LISTS.some((list) => path.startsWith(list)))
      .map(({ text }) => withoutComments(text))
      .join("\n");
    expect(
      AUTHORIZATION_ACTION_VALUES.filter(
        (action) => !asking.includes(`"${action}"`),
      ),
    ).toEqual([]);
  });

  test("each way to write the comparison is seen, and a role passed on is not one", () => {
    for (const seen of [
      'if (caller.role === "owner") allow();',
      'if ("manager" !== teamRole) refuse();',
      'const may = member?.role == "admin";',
      'switch (relation) { case "manager": allow(); }',
      'const may = ["owner", "manager"].includes(principal.role);',
      'where(eq(memberships.role, "owner"));',
      "const rows = sql`SELECT 1 FROM memberships m WHERE m.role = 'owner'`;",
      "const rows = sql`${a} AND role IN ('manager') AND ${b}`;",
    ]) {
      expect([seen, roleComparisons(seen)]).toEqual([seen, 1]);
    }
    for (const passed of [
      'relationHolds("agent", relation, "manager");',
      'if (kind === "member") show();',
      "if (current.role === input.role) return;",
      'const row = { role: "owner" };',
      "sql`SELECT 1 FROM session_links WHERE role = 'primary'`;",
    ]) {
      expect([passed, roleComparisons(passed)]).toEqual([passed, 0]);
    }
  });
});
