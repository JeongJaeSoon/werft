import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";

/**
 * Rows of receipts and idempotency_keys are inserted only by
 * packages/db/src/sessions/receipt-writes.ts, and only it makes a receipt
 * brand. Read: product .ts files under apps/ and packages/, adapters
 * included (not tests, fixtures or testing helpers).
 *
 * Seen: `.insert(t)`, `insert(t)` and `["insert"](t)` where t names a table
 * directly, through `schema.t` or `schema["t"]`, an import alias, a
 * variable or a destructured binding; SQL text saying INSERT INTO either
 * table, schema-qualified or not, and a template that says INSERT INTO
 * before `${t}` or `${sql.identifier("receipts")}`; `as` casts to a
 * receipt brand.
 *
 * Not seen: a table or insert reached through a parameter, an object field
 * or a re-export under another name; SQL text built at run time
 * (concatenation, sql.raw over computed text, sql.join); a brand reached
 * through `any`, `never` or a generic; files outside those src folders.
 */
const owner = "packages/db/src/sessions/receipt-writes.ts";

const root = join(import.meta.dir, "..");
const tableNames = ["receipts", "idempotencyKeys"];
const sqlTables = new Set(["receipts", "idempotency_keys"]);
const brands = new Set([
  "AnyReceipt",
  "RequestReceipt",
  "UnlinkedReceipt",
  "SystemReceipt",
]);
const target = String.raw`(?:"?\w+"?\s*\.\s*)?"?`;
const sqlInsert = new RegExp(
  String.raw`\binsert\s+into\s+${target}(receipts|idempotency_keys)"?(?![\w])`,
  "i",
);
const sqlInsertBefore = /\binsert\s+into\s+(?:"?\w+"?\s*\.\s*)?$/i;

function isProductFile(path: string): boolean {
  return (
    /^(apps|packages)\/(?:[^/]+\/)+src\//.test(path) &&
    /\.tsx?$/.test(path) &&
    !/\.(test|integration\.test|e2e|conformance|fixtures?|gen|d)\.tsx?$/.test(
      path,
    ) &&
    !/(^|\/)(node_modules|dist|__tests__|__fixtures__|testing|test-support|testkit)\//.test(
      path,
    )
  );
}

function nameOf(node: ts.Node | undefined): string | undefined {
  if (node === undefined) return undefined;
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (
    ts.isElementAccessExpression(node) &&
    ts.isStringLiteralLike(node.argumentExpression)
  ) {
    return node.argumentExpression.text;
  }
  return undefined;
}

function isText(
  node: ts.Node,
): node is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
}

/** Whether the source inserts a receipts or idempotency_keys row itself. */
export function insertsReceiptRows(path: string, source: string): boolean {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const tables = new Set(tableNames);
  const isTable = (node: ts.Node | undefined) => tables.has(nameOf(node) ?? "");
  const bind = (node: ts.Node): void => {
    if (ts.isImportSpecifier(node) && isTable(node.propertyName ?? node.name))
      tables.add(node.name.text);
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      isTable(node.initializer)
    )
      tables.add(node.name.text);
    if (
      ts.isBindingElement(node) &&
      ts.isIdentifier(node.name) &&
      isTable(node.propertyName ?? node.name)
    )
      tables.add(node.name.text);
    ts.forEachChild(node, bind);
  };
  bind(file);
  const isSqlTable = (node: ts.Expression) =>
    isTable(node) ||
    (ts.isCallExpression(node) &&
      nameOf(node.expression) === "identifier" &&
      node.arguments.some((arg) => isText(arg) && sqlTables.has(arg.text)));
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (
      ts.isCallExpression(node) &&
      nameOf(node.expression) === "insert" &&
      isTable(node.arguments[0])
    )
      found = true;
    if (
      (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) &&
      ts.isTypeReferenceNode(node.type) &&
      brands.has(node.type.typeName.getText(file))
    )
      found = true;
    if (isText(node) && sqlInsert.test(node.text)) found = true;
    if (ts.isTemplateExpression(node)) {
      let before = node.head.text;
      for (const span of node.templateSpans) {
        if (sqlInsert.test(before)) found = true;
        if (sqlInsertBefore.test(before) && isSqlTable(span.expression))
          found = true;
        before = span.literal.text;
      }
      if (sqlInsert.test(before)) found = true;
    }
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
      /receipt|idempotency/i.test(source) && insertsReceiptRows(path, source)
    );
  });
}

describe("receipt writes", () => {
  test("only receipt-writes.ts inserts receipts or idempotency keys", () => {
    expect(insertingFiles().filter((path) => path !== owner)).toEqual([]);
  }, 60_000);

  test("the reader sees each form of insert", () => {
    const reads = (source: string) => insertsReceiptRows("x.ts", source);
    const value = (...parts: string[]) => parts.join("$");
    expect(reads("tx.insert(receipts).values(row);")).toBe(true);
    expect(reads("db.insert(schema.idempotencyKeys).values(row);")).toBe(true);
    expect(reads('db.insert(schema["receipts"]).values(row);')).toBe(true);
    expect(reads('tx["insert"](receipts).values(row);')).toBe(true);
    expect(
      reads(
        'import { receipts as r } from "./schema.ts"; tx.insert(r).values(x);',
      ),
    ).toBe(true);
    expect(reads("const t = schema.receipts; tx.insert(t).values(x);")).toBe(
      true,
    );
    expect(
      reads("const { idempotencyKeys: k } = schema; tx.insert(k).values(x);"),
    ).toBe(true);
    expect(
      reads("const { insert } = tx; await insert(receipts).values(x);"),
    ).toBe(true);
    expect(
      reads(value('sql`INSERT INTO "receipts" (id) VALUES (', "{id})`;")),
    ).toBe(true);
    expect(reads('const q = "insert into idempotency_keys values (1)";')).toBe(
      true,
    );
    expect(reads('const q = "INSERT INTO public.receipts VALUES (1)";')).toBe(
      true,
    );
    expect(
      reads('const q = "insert into \\"public\\".\\"receipts\\" values (1)";'),
    ).toBe(true);
    expect(
      reads(value("sql`insert into ", "{receipts} (id) values (1)`;")),
    ).toBe(true);
    expect(
      reads(
        value(
          "sql`insert into ",
          '{sql.identifier("idempotency_keys")} values (1)`;',
        ),
      ),
    ).toBe(true);
    expect(reads("insertReceipt(tx, row as AnyReceipt);")).toBe(true);
    expect(reads("insertReceipt(tx, <SystemReceipt>row);")).toBe(true);

    expect(reads("insertReceipt(tx, systemReceipt(row));")).toBe(false);
    expect(reads("tx.update(receipts).set(row);")).toBe(false);
    expect(reads("sql`INSERT INTO receipts_archive VALUES (1)`;")).toBe(false);
    expect(
      reads(value("sql`select * from ", '{sql.identifier("receipts")}`;')),
    ).toBe(false);
    expect(reads("function f(receipt: AnyReceipt) { return receipt; }")).toBe(
      false,
    );
  });
});
