import { posix } from "node:path";
import * as ts from "typescript";

/**
 * M5 (tests/module-map.test.ts): every table in packages/db/src/schema.ts has
 * one owner folder in docs/architecture/table-owners.md, and only that folder
 * writes or reads it; another folder calls the owner's index.ts.
 */

export const ownersFile = "docs/architecture/table-owners.md";
export const schemaFile = "packages/db/src/schema.ts";
const dbSource = "packages/db/src/";

/** The id and SQL name of every pgTable schema.ts exports. */
function schemaTables(source: string): Map<string, string> {
  const file = ts.createSourceFile(schemaFile, source, ts.ScriptTarget.Latest);
  const tables = new Map<string, string>();
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const { name, initializer } of statement.declarationList.declarations)
      if (
        ts.isIdentifier(name) &&
        initializer &&
        ts.isCallExpression(initializer) &&
        ts.isIdentifier(initializer.expression) &&
        initializer.expression.text === "pgTable" &&
        initializer.arguments[0] &&
        ts.isStringLiteral(initializer.arguments[0])
      )
        tables.set(name.text, initializer.arguments[0].text);
  }
  return tables;
}

/** Each table's owner folder, as the rows of table-owners.md give it. */
export function tableOwners(markdown: string): Array<[string, string]> {
  const table =
    /<!-- table-owners:begin -->\n([\s\S]*?)<!-- table-owners:end -->/.exec(
      markdown.replace(/\r\n?/g, "\n"),
    )?.[1] ?? "";
  return table
    .split("\n")
    .map((line) => /^\| `([^`]+)` \| `([^`]+)` \|/.exec(line))
    .filter((row) => row !== null)
    .map((row) => [row[1] ?? "", row[2] ?? ""]);
}

export function tableOwnerGaps(
  markdown: string,
  schema: string,
  files: readonly string[],
): string[] {
  const tables = new Set(schemaTables(schema).values());
  const folders = new Set(
    files
      .filter((file) => file.startsWith(dbSource))
      .map((file) => file.slice(dbSource.length).split("/"))
      .filter((parts) => parts.length > 1)
      .map((parts) => parts[0]),
  );
  const gaps: string[] = [];
  const seen = new Set<string>();
  for (const [table, owner] of tableOwners(markdown)) {
    if (seen.has(table)) gaps.push(`${table}: ${ownersFile} has it twice`);
    seen.add(table);
    if (!tables.has(table))
      gaps.push(`${table}: in ${ownersFile}, not a table of ${schemaFile}`);
    if (!folders.has(owner))
      gaps.push(`${table}: its owner ${owner} is no folder of ${dbSource}`);
  }
  for (const table of tables)
    if (!seen.has(table))
      gaps.push(
        `${table}: a table of ${schemaFile} ${ownersFile} does not list`,
      );
  return gaps.sort();
}

export function isDbProductFile(file: string): boolean {
  return (
    file.startsWith(dbSource) &&
    /\.tsx?$/.test(file) &&
    !/\.test\.tsx?$/.test(file) &&
    !file.startsWith(`${dbSource}testing/`) &&
    !file.includes("/__fixtures__/") &&
    file !== schemaFile
  );
}

const lockModes = new Set(["update", "no key update"]);
const lockedSources = new Set([
  "from",
  "innerJoin",
  "leftJoin",
  "rightJoin",
  "fullJoin",
  "crossJoin",
  "join",
]);
const sqlText =
  /\b(select\s[\s\S]*\sfrom|insert\s+into|update\s+\S+\s+set|delete\s+from)\b/i;
// Words that can follow a FROM or JOIN table where an alias would stand.
const sqlWord =
  /^(?:where|join|inner|left|right|full|cross|natural|on|using|for|group|order|limit|offset|union|except|intersect|window|having|returning|set|and|or|tablesample)$/i;
const sqlName = String.raw`(?:only\s+)?(?:"?public"?\.)?"?(\w+)"?`;

/**
 * The tables one file touches, true for a write: insert, update or delete
 * of a table, and a FOR UPDATE or FOR NO KEY UPDATE lock on the tables its
 * query reads (or the ones `of` names). Tables come from schema.ts imports,
 * named or namespace, and the consts and alias() calls made of them. SQL text,
 * in a sql template or a string that reads as SQL, writes the table after
 * INSERT INTO, UPDATE or DELETE FROM and the ones it locks; every other table
 * name in it, and every other use of a table, is a read.
 */
function fileTableTouches(
  file: string,
  text: string,
  tables: Map<string, string>,
): Map<string, boolean> {
  const names = new Set(tables.values());
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const bound = new Map<string, string>();
  const spaces = new Set<string>();
  const consts = new Map<string, ts.Expression>();
  const touched = new Map<string, boolean>();
  const touch = (table: string, write: boolean) =>
    touched.set(table, write || touched.get(table) === true);
  for (const statement of source.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      !statement.moduleSpecifier.text.startsWith(".")
    )
      continue;
    const target = posix.join(
      posix.dirname(file),
      statement.moduleSpecifier.text,
    );
    if (target !== schemaFile && target !== `${dbSource}index.ts`) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings))
      spaces.add(bindings.name.text);
    if (bindings && ts.isNamedImports(bindings))
      for (const element of bindings.elements) {
        const table = tables.get((element.propertyName ?? element.name).text);
        if (table) bound.set(element.name.text, table);
      }
  }
  const collect = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer
    )
      consts.set(node.name.text, node.initializer);
    ts.forEachChild(node, collect);
  };
  collect(source);
  const tableOf = (
    node: ts.Expression | undefined,
    depth = 0,
  ): string | undefined => {
    if (!node || depth > 8) return undefined;
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node) ||
      ts.isNonNullExpression(node)
    )
      return tableOf(node.expression, depth + 1);
    if (ts.isIdentifier(node))
      return bound.get(node.text) ?? tableOf(consts.get(node.text), depth + 1);
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      spaces.has(node.expression.text)
    )
      return tables.get(node.name.text);
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "alias"
    )
      return tableOf(node.arguments[0], depth + 1);
    return undefined;
  };
  const queried = (node: ts.Expression, into: string[], depth = 0) => {
    if (depth > 40) return;
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isAwaitExpression(node) ||
      ts.isAsExpression(node)
    )
      queried(node.expression, into, depth + 1);
    else if (ts.isIdentifier(node)) {
      const initializer = consts.get(node.text);
      if (initializer) queried(initializer, into, depth + 1);
    } else if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression)
    ) {
      if (lockedSources.has(node.expression.name.text)) {
        const table = tableOf(node.arguments[0]);
        if (table) into.push(table);
      }
      queried(node.expression.expression, into, depth + 1);
    }
  };
  const readSql = (text: string) => {
    // A comment or a quoted literal is not SQL.
    const sql = text.replace(/--[^\n]*/g, "").replace(/'(?:[^']|'')*'/g, "''");
    const writes = new Set<string>();
    for (const match of sql.matchAll(
      new RegExp(
        `\\b(?:insert\\s+into|update|delete\\s+from)\\s+${sqlName}`,
        "gi",
      ),
    ))
      writes.add(match[1] ?? "");
    for (const lock of sql.matchAll(
      /\bfor\s+(?:no\s+key\s+)?update\b(?:\s+of\s+([\w\s,."]+))?/gi,
    )) {
      // The tables the query the lock ends names directly in FROM or JOIN,
      // and the aliases they go by. OF names one of them, by alias when it
      // has one; a subquery's tables are not followed, so a lock OF a
      // subquery's alias reads as no write.
      const sources = [
        ...lockedQuery(sql, lock.index).matchAll(
          new RegExp(
            `\\b(?:from|join)\\s+${sqlName}(?:\\s+(?:as\\s+)?(\\w+))?`,
            "gi",
          ),
        ),
      ].map((match) => {
        const alias = match[2] ?? "";
        return [match[1] ?? "", sqlWord.test(alias) ? "" : alias] as const;
      });
      const locked =
        lock[1]
          ?.split(",")
          .map((part) => part.trim().replace(/"/g, "").split(/\s/)[0] ?? "")
          .map(
            (name) =>
              sources.find(
                ([table, alias]) =>
                  alias === name || (!alias && table === name),
              )?.[0] ?? "",
          ) ?? sources.map(([table]) => table);
      for (const table of locked) writes.add(table);
    }
    for (const [word] of sql.matchAll(/\w+/g))
      if (names.has(word)) touch(word, writes.has(word));
  };
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression)
    ) {
      const verb = node.expression.name.text;
      const [first, options] = node.arguments;
      if (verb === "insert" || verb === "update" || verb === "delete") {
        const table = tableOf(first);
        if (table) touch(table, true);
      }
      if (
        verb === "for" &&
        first &&
        ts.isStringLiteral(first) &&
        lockModes.has(first.text)
      ) {
        const of =
          options && ts.isObjectLiteralExpression(options)
            ? options.properties.find(
                (property) =>
                  ts.isPropertyAssignment(property) &&
                  property.name.getText(source) === "of",
              )
            : undefined;
        const locked: string[] = [];
        if (of && ts.isPropertyAssignment(of)) {
          const value = of.initializer;
          for (const element of ts.isArrayLiteralExpression(value)
            ? value.elements
            : [value]) {
            const table = tableOf(element);
            if (table) locked.push(table);
          }
        } else queried(node.expression.expression, locked);
        for (const table of locked) touch(table, true);
      }
    }
    if (
      ts.isTaggedTemplateExpression(node) &&
      node.tag.getText(source) === "sql"
    ) {
      const template = node.template;
      readSql(
        ts.isNoSubstitutionTemplateLiteral(template)
          ? template.text
          : template.head.text +
              template.templateSpans
                .map(
                  (span) =>
                    ` ${tableOf(span.expression) ?? "?"} ${span.literal.text}`,
                )
                .join(""),
      );
    } else if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      sqlText.test(node.text)
    )
      readSql(node.text);
    if (ts.isIdentifier(node)) {
      const table = bound.get(node.text);
      const parent = node.parent;
      const named =
        ts.isImportSpecifier(parent) ||
        ((ts.isPropertyAccessExpression(parent) ||
          ts.isPropertyAssignment(parent)) &&
          parent.name === node);
      if (table && !named) touch(table, false);
    }
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      spaces.has(node.expression.text)
    ) {
      const table = tables.get(node.name.text);
      if (table) touch(table, false);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return touched;
}

/**
 * The query a lock at `at` belongs to: the parenthesised level around it,
 * with the subqueries inside that level emptied.
 */
function lockedQuery(sql: string, at: number): string {
  let start = 0;
  for (let i = at - 1, depth = 0; i >= 0; i--) {
    if (sql[i] === ")") depth++;
    else if (sql[i] === "(") {
      if (depth === 0) {
        start = i + 1;
        break;
      }
      depth--;
    }
  }
  let end = sql.length;
  for (let i = at, depth = 0; i < sql.length; i++) {
    if (sql[i] === "(") depth++;
    else if (sql[i] === ")") {
      if (depth === 0) {
        end = i;
        break;
      }
      depth--;
    }
  }
  let query = sql.slice(start, end);
  for (let flat = query.replace(/\([^()]*\)/g, "()"); flat !== query; )
    [query, flat] = [flat, flat.replace(/\([^()]*\)/g, "()")];
  return query;
}

export type TableTouches = {
  writes: readonly string[];
  reads: readonly string[];
};

/**
 * "<file> -> <table>" for every table a file outside its owner folder
 * touches: `writes` the ones it writes, `reads` all of them, writes
 * included, so a write that becomes a read leaves `reads` as it was.
 * A file directly under packages/db/src owns nothing.
 */
export function nonOwnerTouches(
  files: Record<string, string>,
  schema: string,
  markdown: string,
): TableTouches {
  const tables = schemaTables(schema);
  const owners = new Map(tableOwners(markdown));
  const writes: string[] = [];
  const reads: string[] = [];
  for (const [file, text] of Object.entries(files)) {
    if (!isDbProductFile(file)) continue;
    const parts = file.slice(dbSource.length).split("/");
    const folder = parts.length > 1 ? parts[0] : undefined;
    for (const [table, write] of fileTableTouches(file, text, tables)) {
      if (owners.get(table) === folder) continue;
      reads.push(`${file} -> ${table}`);
      if (write) writes.push(`${file} -> ${table}`);
    }
  }
  return { writes: writes.sort(), reads: reads.sort() };
}

export function tableTouchProblems(
  found: TableTouches,
  listed: TableTouches,
  markdown: string,
): string[] {
  const owners = new Map(tableOwners(markdown));
  const problems: string[] = [];
  for (const kind of ["writes", "reads"] as const) {
    const now = new Set(found[kind]);
    const before = new Set(listed[kind]);
    for (const pair of now) {
      if (before.has(pair)) continue;
      const owner = owners.get(pair.split(" -> ")[1] ?? "");
      problems.push(
        `${pair}: ${kind === "writes" ? "writes" : "reads"} a table outside its owner folder; call an entrance function in ${dbSource}${owner}/index.ts (add one if there is none)${kind === "writes" ? " or move the write there" : ""}`,
      );
    }
    for (const pair of before)
      if (!now.has(pair))
        problems.push(
          `${pair}: tests/table-owners.baseline.ts lists it under ${kind}, the code no longer does it; drop the line`,
        );
  }
  return problems.sort();
}
