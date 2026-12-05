import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";

/**
 * Rows of receipts and idempotency_keys are inserted only by
 * packages/db/src/sessions/receipt-writes.ts. Read: product .ts files under
 * apps/ and packages/ (not tests, fixtures or testing helpers). An insert is a
 * drizzle `.insert(receipts)` / `.insert(idempotencyKeys)` or SQL text that
 * says INSERT INTO either table.
 *
 * `pending` lists the files that still insert on their own until they move to
 * it. The list only shrinks: a file not on it fails, and so does a listed file
 * that no longer inserts.
 */
const owner = "packages/db/src/sessions/receipt-writes.ts";

const pending = [
  "packages/db/src/access-control/agent-identities.ts",
  "packages/db/src/access-control/api-keys.ts",
  "packages/db/src/access-control/credential-bindings.ts",
  "packages/db/src/access-control/env-variables.ts",
  "packages/db/src/access-control/identity.ts",
  "packages/db/src/access-control/invites.ts",
  "packages/db/src/access-control/linked-accounts.ts",
  "packages/db/src/access-control/login-settings.ts",
  "packages/db/src/access-control/member-teams.ts",
  "packages/db/src/access-control/members.ts",
  "packages/db/src/access-control/session-shares.ts",
  "packages/db/src/access-control/slack-settings.ts",
  "packages/db/src/access-control/surface-bindings.ts",
  "packages/db/src/action/pull-requests.ts",
  "packages/db/src/action/push-requests.ts",
  "packages/db/src/agents/agents.ts",
  "packages/db/src/github/agent-github.ts",
  "packages/db/src/github/catalog-repositories.ts",
  "packages/db/src/github/github-apps.ts",
  "packages/db/src/github/github-oauth.ts",
  "packages/db/src/github/github-packages.ts",
  "packages/db/src/github/github-pins.ts",
  "packages/db/src/github/github-settings.ts",
  "packages/db/src/github/github-webhook-settings.ts",
  "packages/db/src/github/mcp-egress.ts",
  "packages/db/src/limits/budget-unknown.ts",
  "packages/db/src/secrets/secret-values.ts",
  "packages/db/src/succeeded-receipt.ts",
  "packages/db/src/surface/conversation-records.ts",
  "packages/db/src/surface/conversation-rollout.ts",
  "packages/db/src/surface/slack-apps.ts",
  "packages/db/src/surface/slack-config-tokens.ts",
];

const root = join(import.meta.dir, "..");
const tables = new Set(["receipts", "idempotencyKeys"]);
const sqlInsert = /\binsert\s+into\s+"?(receipts|idempotency_keys)"?(?![\w])/i;

function isProductFile(path: string): boolean {
  return (
    /^(apps|packages)\/[^/]+\/src\//.test(path) &&
    /\.tsx?$/.test(path) &&
    !/\.(test|integration\.test|e2e|conformance|fixtures?|gen|d)\.tsx?$/.test(
      path,
    ) &&
    !/(^|\/)(node_modules|dist|__tests__|__fixtures__|testing|test-support|testkit)\//.test(
      path,
    )
  );
}

/** Whether the source inserts a receipts or idempotency_keys row itself. */
export function insertsReceiptRows(path: string, source: string): boolean {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "insert"
    ) {
      const [table] = node.arguments;
      const name =
        table && ts.isIdentifier(table)
          ? table.text
          : table && ts.isPropertyAccessExpression(table)
            ? table.name.text
            : undefined;
      if (name !== undefined && tables.has(name)) found = true;
    }
    if (
      (ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)) &&
      sqlInsert.test(node.text)
    )
      found = true;
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function insertingFiles(): string[] {
  const listed = Bun.spawnSync(["git", "ls-files", "apps", "packages"], {
    cwd: root,
  })
    .stdout.toString()
    .split("\n")
    .filter(isProductFile);
  return listed.filter((path) => {
    const source = readFileSync(join(root, path), "utf8");
    return (
      /receipts|idempotency/i.test(source) && insertsReceiptRows(path, source)
    );
  });
}

describe("receipt writes", () => {
  test("only receipt-writes.ts and the pending files insert receipts or idempotency keys", () => {
    const found = insertingFiles().filter((path) => path !== owner);
    expect(found.filter((path) => !pending.includes(path))).toEqual([]);
    expect(pending.filter((path) => !found.includes(path))).toEqual([]);
  }, 60_000);

  test("the reader sees each form of insert", () => {
    const reads = (source: string) => insertsReceiptRows("x.ts", source);
    expect(reads("tx.insert(receipts).values(row);")).toBe(true);
    expect(reads("db.insert(schema.idempotencyKeys).values(row);")).toBe(true);
    const withValue = [
      'sql`INSERT INTO "receipts" (id) VALUES (',
      "$",
      "{id})`;",
    ];
    expect(reads(withValue.join(""))).toBe(true);
    expect(reads('const q = "insert into idempotency_keys values (1)";')).toBe(
      true,
    );
    expect(reads("insertReceipt(tx, systemReceipt(row));")).toBe(false);
    expect(reads("tx.update(receipts).set(row);")).toBe(false);
    expect(reads("sql`INSERT INTO receipts_archive VALUES (1)`;")).toBe(false);
  });
});
