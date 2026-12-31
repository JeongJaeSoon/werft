import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { UNFINISHED_TURN_STATUSES } from "@werft-ai/contracts";
import ts from "typescript";

/**
 * Every write that ends a turn writes its ended_at with it. The execution
 * queue's wait reads the turns a worker took in the last hour through the
 * ended_at and unsettled-status indexes (usage/execution-queue.ts): a
 * settled turn without ended_at would drop out of it unseen. So any write of
 * a turn's status other than one still to run must set ended_at in the same
 * object; a write whose object this scan cannot read is named below. One that
 * cancels a turn takes its reason through cancelledFor, so that each reason
 * says whether it stops the session (sessions/turn-stops.ts).
 */

const ROOT = join(import.meta.dir, "..");
const SCANNED = ["packages", "apps", "scripts"];
const SKIPPED = new Set([
  "node_modules",
  "dist",
  "migrations",
  "testing",
  "testkit",
]);

// Writes to turns with an object the scan cannot read, and why they set no
// status.
const OPAQUE: Record<string, string> = {
  "packages/db/src/sessions/cut-off-input.ts#firstCutOffRecord":
    "CutOffRecord: the turn an earlier one was to be told of, no status",
  "packages/db/src/sessions/cut-off-input.ts#recordCutOff":
    "CutOffRecord: the cut-off turn put before this one, no status",
};

const STILL_TO_RUN = new Set<string>(UNFINISHED_TURN_STATUSES);
const RAW_STATUS_WRITE =
  /\bupdate\s+(?:"?public"?\.)?(?:"?turns"?|\$\{\s*turns\s*\})(?:\s+(?:as\s+)?\w+)?\s+set\b[^;]*\bstatus\s*=/i;

function sources(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (SKIPPED.has(entry.name) || entry.name.startsWith(".")) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...sources(path));
    else if (
      /\.tsx?$/.test(entry.name) &&
      !/\.(test|e2e|conformance)\.tsx?$/.test(entry.name)
    ) {
      found.push(path);
    }
  }
  return found;
}

/** The nearest function with a name of its own, or the name it is bound to. */
function enclosingName(node: ts.Node): string {
  for (let at = node.parent; at !== undefined; at = at.parent) {
    if (
      (ts.isFunctionDeclaration(at) ||
        ts.isMethodDeclaration(at) ||
        ts.isVariableDeclaration(at) ||
        ts.isPropertyAssignment(at)) &&
      at.name !== undefined &&
      ts.isIdentifier(at.name)
    ) {
      return at.name.text;
    }
  }
  return "(module)";
}

const keyOf = (property: ts.ObjectLiteralElementLike) =>
  (ts.isPropertyAssignment(property) ||
    ts.isShorthandPropertyAssignment(property)) &&
  (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
    ? property.name.text
    : undefined;

/**
 * What a written object lacks for a turn it may end; null when unreadable.
 * An object that names its status is read by it, its spreads taken as the
 * queue keys and requester fields they are today; one that names none but
 * spreads something might take its status from it.
 */
function lacks(object: ts.Expression): string[] | null {
  if (!ts.isObjectLiteralExpression(object)) return null;
  const status = object.properties.find(
    (property) => keyOf(property) === "status",
  );
  if (status === undefined) {
    return object.properties.some(ts.isSpreadAssignment) ? null : [];
  }
  const value = ts.isPropertyAssignment(status)
    ? status.initializer
    : undefined;
  if (
    value !== undefined &&
    ts.isStringLiteralLike(value) &&
    STILL_TO_RUN.has(value.text)
  ) {
    return [];
  }
  // `endedAt: null` names the key and still leaves the turn without an end.
  const ended = object.properties.some(
    (property) =>
      keyOf(property) === "endedAt" &&
      !(
        ts.isPropertyAssignment(property) &&
        property.initializer.kind === ts.SyntaxKind.NullKeyword
      ),
  );
  if (!ended) return [`${status.getText()} without endedAt`];
  const cancels =
    value !== undefined &&
    ts.isStringLiteralLike(value) &&
    value.text === "cancelled";
  return cancels && !object.properties.some(reasonDecided)
    ? [`${status.getText()} without cancelledFor(reason)`]
    : [];
}

/** `terminalReason: cancelledFor(…)`, which takes only a decided reason. */
const reasonDecided = (property: ts.ObjectLiteralElementLike) =>
  keyOf(property) === "terminalReason" &&
  ts.isPropertyAssignment(property) &&
  ts.isCallExpression(property.initializer) &&
  property.initializer.expression.getText() === "cancelledFor";

type Scan = {
  /** `<file>#<function>: <what it lacks>` of each write that ends a turn badly. */
  problems: string[];
  /** `<file>#<function>` of each write whose object the scan cannot read. */
  opaque: string[];
};

function scan(file: string, text: string): Scan {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const at = (node: ts.Node) =>
    `${relative(ROOT, file)}#${enclosingName(node)}`;
  // The names the turns table goes by here, aliases included.
  const tables = new Set<string>();
  for (const statement of source.statements) {
    const bindings = ts.isImportDeclaration(statement)
      ? statement.importClause?.namedBindings
      : undefined;
    if (bindings === undefined || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      if ((element.propertyName ?? element.name).text === "turns") {
        tables.add(element.name.text);
      }
    }
  }
  const isTurns = (table: ts.Expression | undefined) =>
    table !== undefined &&
    ((ts.isIdentifier(table) && tables.has(table.text)) ||
      // A namespace import: schema.turns.
      (ts.isPropertyAccessExpression(table) && table.name.text === "turns"));
  // `.update(turns).set(x)` or `.insert(turns).values(x)`: the call whose
  // argument is written, when `node` is one.
  const written = (node: ts.Node): ts.Expression[] | undefined => {
    if (
      !ts.isCallExpression(node) ||
      !ts.isPropertyAccessExpression(node.expression)
    ) {
      return undefined;
    }
    const method = node.expression.name.text;
    const target = node.expression.expression;
    if (
      (method !== "set" && method !== "values") ||
      !ts.isCallExpression(target) ||
      !ts.isPropertyAccessExpression(target.expression) ||
      target.expression.name.text !==
        (method === "set" ? "update" : "insert") ||
      !isTurns(target.arguments[0])
    ) {
      return undefined;
    }
    const [value] = node.arguments;
    if (value === undefined) return [];
    return ts.isArrayLiteralExpression(value) ? [...value.elements] : [value];
  };
  const found: Scan = { problems: [], opaque: [] };
  const visit = (node: ts.Node) => {
    for (const object of written(node) ?? []) {
      const missing = lacks(object);
      if (missing === null) found.opaque.push(at(node));
      else
        for (const problem of missing)
          found.problems.push(`${at(node)}: ${problem}`);
    }
    if (
      (ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateExpression(node)) &&
      RAW_STATUS_WRITE.test(node.getText(source))
    ) {
      found.problems.push(`${at(node)}: a status written in SQL text`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function scanAll(): Scan {
  const all: Scan = { problems: [], opaque: [] };
  for (const directory of SCANNED) {
    for (const file of sources(join(ROOT, directory))) {
      const text = readFileSync(file, "utf8");
      if (!/\bturns\b/i.test(text)) continue;
      const found = scan(file, text);
      all.problems.push(...found.problems);
      all.opaque.push(...found.opaque);
    }
  }
  return all;
}

describe("turn end sites and ended_at", () => {
  // Reads every source file of the repository: slower on a CI runner.
  const found = scanAll();

  test("every write that may end a turn sets its ended_at with its status", () => {
    expect(found.problems).toEqual([]);
  }, 60_000);

  test("every write the scan cannot read is named with why it ends no turn", () => {
    expect([...new Set(found.opaque)].sort()).toEqual(
      Object.keys(OPAQUE).sort(),
    );
  }, 60_000);
});

describe("the scan", () => {
  const scanned = (text: string) =>
    scan(join(ROOT, "packages/db/src/sample.ts"), text);

  test("passes an end written with ended_at and a turn still to run", () => {
    const { problems, opaque } = scanned(`
      import { turns } from "./schema.ts";
      async function ends(tx) { await tx.update(turns).set({ status: "cancelled", endedAt: now, terminalReason: cancelledFor("closed") }); }
      async function ending(tx) { await tx.update(turns).set({ status: input.terminal.status, endedAt: now }); }
      async function runs(tx) { await tx.update(turns).set({ status: "running", startedAt: now }); }
      async function queues(tx) { await tx.insert(turns).values({ status: "queued" }); }
      async function marks(tx) { await tx.update(turns).set({ firstReplyAt: now }); }
    `);
    expect(problems).toEqual([]);
    expect(opaque).toEqual([]);
  });

  test("finds an end without ended_at under an alias, through a namespace, in an insert and in SQL text", () => {
    const { problems } = scanned(`
      import { turns as t } from "./schema.ts";
      import * as schema from "./schema.ts";
      async function aliased(tx) { await tx.update(t).set({ status: "failed" }); }
      async function namespaced(tx) { await tx.update(schema.turns).set({ status: next }); }
      async function inserted(tx) { await tx.insert(t).values([{ status: "queued" }, { status: "cancelled" }]); }
      async function raw(tx) { await tx.execute(sql\`UPDATE turns SET status = 'completed' WHERE id = \${id}\`); }
      async function other(tx) { await tx.update(sessions).set({ status: "closed" }); }
      async function table(tx) { await tx.execute(sql\`UPDATE turns t SET status = 'cancelled'\`); }
      async function nulled(tx) { await tx.update(t).set({ status: "completed", endedAt: null }); }
    `);
    expect(problems.map((problem) => problem.split(":")[0]).sort()).toEqual([
      "packages/db/src/sample.ts#aliased",
      "packages/db/src/sample.ts#inserted",
      "packages/db/src/sample.ts#namespaced",
      "packages/db/src/sample.ts#nulled",
      "packages/db/src/sample.ts#raw",
      "packages/db/src/sample.ts#table",
    ]);
  });

  test("finds a cancel whose reason is not decided", () => {
    const { problems } = scanned(`
      import { turns } from "./schema.ts";
      async function words(tx) { await tx.update(turns).set({ status: "cancelled", endedAt: now, terminalReason: "new" }); }
      async function none(tx) { await tx.update(turns).set({ status: "cancelled", endedAt: now }); }
    `);
    expect(problems).toEqual([
      'packages/db/src/sample.ts#words: status: "cancelled" without cancelledFor(reason)',
      'packages/db/src/sample.ts#none: status: "cancelled" without cancelledFor(reason)',
    ]);
  });

  test("names a write whose object it cannot read", () => {
    const { opaque } = scanned(`
      import { turns } from "./schema.ts";
      async function variable(tx) { await tx.update(turns).set(record); }
      async function spread(tx) { await tx.update(turns).set({ ...record, endedAt: now }); }
      async function named(tx) { await tx.insert(turns).values({ status: "queued", ...keys }); }
    `);
    expect(opaque.sort()).toEqual([
      "packages/db/src/sample.ts#spread",
      "packages/db/src/sample.ts#variable",
    ]);
  });
});
