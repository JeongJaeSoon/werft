import { posix } from "node:path";
import * as ts from "typescript";

/**
 * Who owns a table, for M5 and M6 (tests/module-map.test.ts): the first folder
 * under packages/db/src of the file that declares it. The rows of
 * docs/architecture/table-owners.md say the same owners in words.
 */

export const ownersFile = "docs/architecture/table-owners.md";
export const schemaFile = "packages/db/src/schema.ts";
export const dbSource = "packages/db/src/";

export type Table = {
  /** The name drizzle code uses. */
  id: string;
  /** The name SQL uses. */
  name: string;
  /** The file that declares it. */
  file: string;
};

/** Every pgTable of schema.ts and the files it passes on with `export *`, as drizzle-kit reads them. */
export function schemaTables(read: (file: string) => string): Table[] {
  const parse = (file: string) =>
    ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest);
  const barrel = parse(schemaFile);
  const files = [barrel];
  for (const statement of barrel.statements)
    if (
      ts.isExportDeclaration(statement) &&
      !statement.exportClause &&
      statement.moduleSpecifier &&
      ts.isStringLiteral(statement.moduleSpecifier)
    )
      files.push(
        parse(
          posix.join(posix.dirname(schemaFile), statement.moduleSpecifier.text),
        ),
      );
  const tables: Table[] = [];
  for (const file of files)
    for (const statement of file.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const { name, initializer } of statement.declarationList
        .declarations)
        if (
          ts.isIdentifier(name) &&
          initializer &&
          ts.isCallExpression(initializer) &&
          ts.isIdentifier(initializer.expression) &&
          initializer.expression.text === "pgTable" &&
          initializer.arguments[0] &&
          ts.isStringLiteral(initializer.arguments[0])
        )
          tables.push({
            id: name.text,
            name: initializer.arguments[0].text,
            file: file.fileName,
          });
    }
  return tables;
}

/** The domain folder of a file in packages/db/src; none for a file at its root or outside it. */
export function dbFolder(file: string): string | undefined {
  if (!file.startsWith(dbSource)) return undefined;
  const [folder, rest] = file.slice(dbSource.length).split("/");
  return rest === undefined ? undefined : folder;
}

/** Each table's owner folder, as the rows of table-owners.md give it. */
function writtenOwners(markdown: string): Array<[string, string]> {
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

/** What is wrong with the owners: a table declared outside a domain folder, or a row that says another owner. */
export function tableOwnerGaps(
  markdown: string,
  tables: readonly Table[],
): string[] {
  const gaps: string[] = [];
  const owners = new Map<string, string>();
  for (const { name, file } of tables) {
    const folder = dbFolder(file);
    if (!folder || folder === "testing")
      gaps.push(`${name}: declared in ${file}, which is no domain folder`);
    owners.set(name, folder ?? "");
  }
  const seen = new Set<string>();
  for (const [table, written] of writtenOwners(markdown)) {
    if (seen.has(table)) gaps.push(`${table}: ${ownersFile} has it twice`);
    seen.add(table);
    const owner = owners.get(table);
    if (owner === undefined)
      gaps.push(`${table}: in ${ownersFile}, not a table of ${schemaFile}`);
    else if (owner !== written)
      gaps.push(
        `${table}: ${ownersFile} says ${written}, its declaration is in ${owner}`,
      );
  }
  return gaps.sort();
}
