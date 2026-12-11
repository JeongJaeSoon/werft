import { posix } from "node:path";
import * as ts from "typescript";

/**
 * M5 (tests/module-map.test.ts): every table in packages/db/src/schema.ts has
 * one owner folder in docs/architecture/table-owners.md. Which folders write
 * or read a table is left to review.
 */

export const ownersFile = "docs/architecture/table-owners.md";
export const schemaFile = "packages/db/src/schema.ts";
const dbSource = "packages/db/src/";

/** schema.ts and every file it passes on with `export *`, as drizzle-kit reads them. */
export function schemaSource(read: (file: string) => string): string {
  const barrel = read(schemaFile);
  const file = ts.createSourceFile(schemaFile, barrel, ts.ScriptTarget.Latest);
  const sources = [barrel];
  for (const statement of file.statements)
    if (
      ts.isExportDeclaration(statement) &&
      !statement.exportClause &&
      statement.moduleSpecifier &&
      ts.isStringLiteral(statement.moduleSpecifier)
    )
      sources.push(
        read(
          posix.join(posix.dirname(schemaFile), statement.moduleSpecifier.text),
        ),
      );
  return sources.join("\n");
}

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
function tableOwners(markdown: string): Array<[string, string]> {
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
    if (owner === "testing")
      gaps.push(
        `${table}: its owner testing holds test helpers; give it a domain folder`,
      );
    else if (!folders.has(owner))
      gaps.push(`${table}: its owner ${owner} is no folder of ${dbSource}`);
  }
  for (const table of tables)
    if (!seen.has(table))
      gaps.push(
        `${table}: a table of ${schemaFile} ${ownersFile} does not list`,
      );
  return gaps.sort();
}
