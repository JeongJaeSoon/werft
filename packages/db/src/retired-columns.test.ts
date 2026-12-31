import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { getTableColumns, getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import ts from "typescript";
import { memberTeamColumns } from "./access-control/live-columns.ts";
import { createPostgresTeamStore } from "./access-control/member-teams.ts";
import { agentGitHubSettingsColumns } from "./github/live-columns.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  agentGitHubSettings,
  agentWaits,
  authzDecisions,
  executions,
  memberTeams,
  memoryDocuments,
} from "./schema.ts";

let client: PGlite;

beforeAll(async () => {
  client = await migratedPGlite();
});

afterAll(async () => {
  await client.close();
});

// Where a table has no set in `live-columns.ts`, its reads name the columns
// they need, and one of those stands here for them.
test.each([
  [agentGitHubSettings, agentGitHubSettingsColumns, ["start_repository_id"]],
  [memberTeams, memberTeamColumns, ["holds_unassigned"]],
  [
    authzDecisions,
    { id: authzDecisions.id },
    [
      "access_axis",
      "session_id",
      "via",
      "granted",
      "rule_mode",
      "access_policy_revision",
      "rule_id",
      "rule_position",
      "team_snapshot",
    ],
  ],
  [agentWaits, { id: agentWaits.id }, ["push_intent_id", "push_branch"]],
  [
    memoryDocuments,
    { id: memoryDocuments.id },
    [
      "session_id",
      "session_owner_id",
      "subject_user_id",
      "ancestor_ids",
      "personal_subjects",
      "expires_at",
    ],
  ],
  [executions, { id: executions.id }, ["expires_at"]],
] as const)(
  "%# writes and reads run with the retired columns gone, as a later release leaves the table",
  async (table, columns, retired) => {
    for (const column of retired) {
      await client.query(
        `ALTER TABLE ${getTableName(table)} DROP COLUMN ${column}`,
      );
    }
    const db = drizzle(client);
    expect(await db.select(columns).from(table)).toEqual([]);
    // Postgres looks the named columns up before it reads any row.
    const insert = db
      .insert(table)
      .values({} as never)
      .toSQL();
    await client.query(`PREPARE retired_insert AS ${insert.sql}`);
    await client.query("DEALLOCATE retired_insert");
  },
);

test("the team list runs with the retired columns gone", async () => {
  await client.query(
    "ALTER TABLE member_teams DROP COLUMN IF EXISTS holds_unassigned",
  );
  const db = drizzle(client, { schema }) as unknown as Database;
  const page = await createPostgresTeamStore(db).list(randomUUID(), {
    limit: 50,
  });
  expect(page.items).toEqual([]);
});

/** The export names of the tables `retireColumns` took a column out of. */
const retiredFrom = new Set(
  Object.entries(schema).flatMap(([name, table]) =>
    is(table, PgTable) &&
    Object.values(getTableColumns(table)).some((column) =>
      Object.hasOwn(column, "shouldDisableInsert"),
    )
      ? [name]
      : [],
  ),
);

const calledName = (call: ts.CallExpression) =>
  ts.isPropertyAccessExpression(call.expression)
    ? call.expression.name.text
    : ts.isIdentifier(call.expression)
      ? call.expression.text
      : "";

/**
 * Where a file takes every declared column of a retired table, retired ones
 * too: a bare `select()` or `returning()`, the whole table as a value in an
 * object, `getTableColumns` and a relational query.
 */
function wholeTableReads(path: string, text: string): string[] {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const tables = new Set(retiredFrom);
  const found: string[] = [];
  const isTable = (node: ts.Node | undefined) =>
    node !== undefined &&
    ((ts.isIdentifier(node) && tables.has(node.text)) ||
      (ts.isPropertyAccessExpression(node) && tables.has(node.name.text)));
  const add = (node: ts.Node) => {
    const code = node.getText(file).replace(/\s+/g, " ").slice(0, 80);
    found.push(`${path}: ${code}`);
  };
  /** The calls after this one in its chain. */
  const after = (call: ts.CallExpression): ts.CallExpression[] => {
    const next = call.parent.parent;
    return ts.isPropertyAccessExpression(call.parent) &&
      call.parent.expression === call &&
      ts.isCallExpression(next)
      ? [next, ...after(next)]
      : [];
  };
  /** The calls before this one in its chain. */
  const before = (call: ts.CallExpression): ts.CallExpression[] => {
    const last = ts.isPropertyAccessExpression(call.expression)
      ? call.expression.expression
      : undefined;
    return last && ts.isCallExpression(last) ? [last, ...before(last)] : [];
  };
  const aliases = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isCallExpression(node.initializer) &&
      calledName(node.initializer) === "alias" &&
      isTable(node.initializer.arguments[0])
    ) {
      tables.add(node.name.text);
    }
    ts.forEachChild(node, aliases);
  };
  const visit = (node: ts.Node) => {
    if (
      // `of` names the table a read locks, `table` the one an audit export
      // reads as rows (`to_jsonb`): neither names a column.
      (ts.isPropertyAssignment(node) &&
        isTable(node.initializer) &&
        !/^(of|table)$/.test(node.name.getText(file))) ||
      (ts.isShorthandPropertyAssignment(node) && isTable(node.name)) ||
      (ts.isPropertyAccessExpression(node) &&
        isTable(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "query")
    ) {
      add(node);
    }
    if (ts.isCallExpression(node)) {
      const name = calledName(node);
      const reads = /^(select|selectDistinct|selectDistinctOn|returning)$/;
      const bare = node.arguments.length === (name.endsWith("On") ? 1 : 0);
      const chain = name === "returning" ? before(node) : after(node);
      if (
        (name === "getTableColumns" && isTable(node.arguments[0])) ||
        (reads.test(name) &&
          (node.arguments.some(isTable) ||
            (bare &&
              chain.some(
                (call) =>
                  /^(from|\w*[jJ]oin\w*|insert|update|delete)$/.test(
                    calledName(call),
                  ) && isTable(call.arguments[0]),
              ))))
      ) {
        add(node);
      }
    }
    ts.forEachChild(node, visit);
  };
  aliases(file);
  visit(file);
  return found;
}

test("the scan finds each way to take a whole table", () => {
  for (const text of [
    "db.select().from(memberTeams)",
    "db.select().from(users).leftJoin(memberTeams, on)",
    "db.select({ team: memberTeams, lead: users.id }).from(memberTeams)",
    "db.select({ memberTeams }).from(memberTeams)",
    "const t = alias(memberTeams, 't'); db.select({ team: t }).from(t)",
    "db.selectDistinctOn([a]).from(schema.memberTeams)",
    "db.insert(memberTeams).values(row).onConflictDoNothing().returning()",
    "db.update(memberTeams).set(row).where(it).returning()",
    "db.query.memberTeams.findFirst()",
    "getTableColumns(memberTeams)",
  ]) {
    expect({ text, found: wholeTableReads("a.ts", text).length }).toEqual({
      text,
      found: 1,
    });
  }
  for (const text of [
    "db.select(memberTeamColumns).from(memberTeams)",
    "db.select({ team: memberTeamColumns }).from(memberTeams)",
    "db.select({ id: memberTeams.id }).from(memberTeams)",
    "db.select().from(users)",
    "db.insert(memberTeams).values(row).returning({ id: memberTeams.id })",
    "db.select({ id }).from(teams).for('share', { of: memberTeams })",
  ]) {
    expect(wholeTableReads("a.ts", text)).toEqual([]);
  }
});

test("no product code takes every column of a table that has retired ones", async () => {
  const root = join(import.meta.dir, "../../..");
  const mentioned = new RegExp(`\\b(${[...retiredFrom].join("|")})\\b`);
  const found: string[] = [];
  let read = 0;
  for (const path of new Bun.Glob(
    "{packages,apps}/*/src/**/*.{ts,tsx}",
  ).scanSync(root)) {
    if (/\.test\.tsx?$|\/testing\//.test(path)) continue;
    const text = await Bun.file(join(root, path)).text();
    if (!mentioned.test(text)) continue;
    read++;
    found.push(...wholeTableReads(path, text));
  }
  expect(read).toBeGreaterThan(20);
  // The two sets reads select, and the names of the columns a decision has.
  expect(found.sort()).toEqual([
    "packages/db/src/access-control/authz-decisions.ts: getTableColumns(authzDecisions)",
    "packages/db/src/access-control/live-columns.ts: getTableColumns(memberTeams)",
    "packages/db/src/github/live-columns.ts: getTableColumns(agentGitHubSettings)",
  ]);
}, 60_000);
