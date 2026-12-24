import * as ts from "typescript";
import { dbFolder, type Table } from "./table-owners.ts";

/**
 * M6 (tests/module-map.test.ts): where product code writes a table from
 * outside its owner folder. It reads syntax, one file at a time:
 *
 *   ORM  .insert(t), .update(t), .delete(t), `t` followed to an import, a
 *        const, or a parameter typed `typeof t`
 *   SQL  INSERT INTO, UPDATE … SET, DELETE FROM, MERGE INTO and TRUNCATE in
 *        any string or template, the table written out or put in with ${t}
 *
 * A write whose table it cannot read is not dropped: it comes back under
 * `unread`. Not seen at all: what a trigger or a SQL function writes, row
 * locks, reads, a verb and its table split over separate variables, and a
 * bare .delete(t) of an unread `t` with nothing chained on it (a Map's looks
 * the same).
 */
export type TableWrites = {
  /** "<file> -> <table>" for each write outside the owner folder. */
  outside: Record<string, number>;
  /** "<file>" for each write whose table the scan cannot read. */
  unread: Record<string, number>;
};

/** Product TypeScript: what runs in an installation, not what tests it. */
export function isProductSource(file: string): boolean {
  return (
    /^(apps|packages)\/.*\.tsx?$/.test(file) &&
    !/\.(test|spec)\.tsx?$/.test(file) &&
    !/(^|\/)(testing|tests|testkit|test-support|fixtures)\//.test(file)
  );
}

const ormVerbs = new Set(["insert", "update", "delete"]);
const ormChained = new Set(["values", "set", "where", "select", "returning"]);
/** Quick look before parsing: most files write nothing. */
const mayWrite =
  /\.(insert|update|delete)\(|\b(insert|merge)\s+into\b|\bdelete\s+from\b|\btruncate\b|\bupdate\b[^;]*\bset\b/i;

/** Stands for `${…}` in a flattened template when it is not a table. */
const hole = "\u0000";
const table = `(?:only\\s+)?(?:"?public"?\\.)?"?([a-z_][a-z0-9_]*|${hole})"?`;
const sqlWrite = new RegExp(
  [
    `\\b(?:insert\\s+into|delete\\s+from|merge\\s+into|truncate(?:\\s+table)?)\\s+${table}`,
    `\\bupdate\\s+${table}(?:\\s+(?:as\\s+)?[a-z_][a-z0-9_]*)?\\s+set\\b`,
    // The table is concatenated on: "DELETE FROM " + name.
    "\\b(?:insert\\s+into|delete\\s+from|merge\\s+into)(\\s*)$",
  ].join("|"),
  "gi",
);

export function tableWrites(
  sources: Iterable<readonly [file: string, text: string]>,
  tables: readonly Table[],
): TableWrites {
  const byId = new Map(tables.map(({ id, name }) => [id, name]));
  const owners = new Map(
    tables.map(({ name, file }) => [name, dbFolder(file)]),
  );
  const found: TableWrites = { outside: {}, unread: {} };
  for (const [path, text] of sources) {
    if (!mayWrite.test(text)) continue;
    const add = (name: string | undefined) => {
      if (name === undefined)
        found.unread[path] = (found.unread[path] ?? 0) + 1;
      else if (owners.has(name) && owners.get(name) !== dbFolder(path)) {
        const key = `${path} -> ${name}`;
        found.outside[key] = (found.outside[key] ?? 0) + 1;
      }
    };
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    const tablesOf = tableReader(file, byId, owners);
    const visit = (node: ts.Node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        ormVerbs.has(node.expression.name.text) &&
        node.arguments[0]
      ) {
        const written = tablesOf(node.arguments[0]);
        if (written.length > 0) written.forEach(add);
        else if (
          ts.isPropertyAccessExpression(node.parent) &&
          ormChained.has(node.parent.name.text)
        )
          add(undefined);
      }
      if (
        ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateExpression(node)
      )
        for (const match of flatten(node, tablesOf).matchAll(sqlWrite)) {
          const name = match[1] ?? match[2];
          add(name === hole ? undefined : name?.toLowerCase());
        }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return found;
}

/** A string or template as one text, SQL comments dropped, each `${table}` as the table's name. */
function flatten(
  node: ts.StringLiteralLike | ts.TemplateExpression,
  tablesOf: (expression: ts.Expression) => string[],
): string {
  const text = ts.isTemplateExpression(node)
    ? node.head.text +
      node.templateSpans
        .map(({ expression, literal }) => {
          const [only, more] = tablesOf(expression);
          return (only && !more ? only : hole) + literal.text;
        })
        .join("")
    : node.text;
  return text.replace(/--[^\n]*/g, "");
}

/** Reads which tables an expression of `file` names; none when it cannot tell. */
function tableReader(
  file: ts.SourceFile,
  byId: ReadonlyMap<string, string>,
  names: ReadonlyMap<string, unknown>,
): (expression: ts.Expression) => string[] {
  type Binding = { scope: ts.Node; tables: () => string[] };
  const bindings = new Map<string, Binding[]>();
  const bind = (name: string, scope: ts.Node, tables: () => string[]) => {
    bindings.set(name, [...(bindings.get(name) ?? []), { scope, tables }]);
  };
  const ofId = (id: string) => {
    const name = byId.get(id);
    return name ? [name] : [];
  };
  const ofText = (text: string) => (names.has(text) ? [text] : []);

  const ofType = (type: ts.TypeNode | undefined): string[] => {
    if (!type) return [];
    if (ts.isUnionTypeNode(type)) return type.types.flatMap(ofType);
    if (ts.isTypeQueryNode(type) && ts.isIdentifier(type.exprName))
      return ofName(type.exprName);
    if (ts.isLiteralTypeNode(type) && ts.isStringLiteral(type.literal))
      return ofText(type.literal.text);
    return [];
  };
  const ofName = (name: ts.Identifier): string[] => {
    // The innermost declaration around the use wins.
    const [nearest] = (bindings.get(name.text) ?? [])
      .filter(({ scope }) => scope.pos <= name.pos && name.end <= scope.end)
      .sort((a, b) => b.scope.pos - a.scope.pos);
    return nearest?.tables() ?? [];
  };
  const of = (expression: ts.Expression): string[] => {
    if (ts.isIdentifier(expression)) return ofName(expression);
    if (ts.isStringLiteralLike(expression)) return ofText(expression.text);
    if (ts.isPropertyAccessExpression(expression))
      return ofId(expression.name.text);
    if (ts.isConditionalExpression(expression))
      return [...of(expression.whenTrue), ...of(expression.whenFalse)];
    // sql.identifier("t"), sql.raw(t)
    if (
      ts.isCallExpression(expression) &&
      ts.isPropertyAccessExpression(expression.expression) &&
      ["identifier", "raw"].includes(expression.expression.name.text) &&
      expression.arguments[0]
    )
      return of(expression.arguments[0]);
    if (
      ts.isParenthesizedExpression(expression) ||
      ts.isAsExpression(expression)
    )
      return of(expression.expression);
    return [];
  };

  const collect = (node: ts.Node) => {
    if (ts.isImportSpecifier(node)) {
      const id = (node.propertyName ?? node.name).text;
      bind(node.name.text, file, () => ofId(id));
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const { initializer } = node;
      const id = node.name.text;
      const declares =
        initializer &&
        ts.isCallExpression(initializer) &&
        initializer.expression.getText(file) === "pgTable";
      // Declaration, list, statement, then the block the name lives in.
      bind(id, node.parent.parent.parent, () =>
        declares ? ofId(id) : initializer ? of(initializer) : [],
      );
    } else if (ts.isParameter(node) && ts.isIdentifier(node.name)) {
      const { type } = node;
      bind(node.name.text, node.parent, () => ofType(type));
    }
    ts.forEachChild(node, collect);
  };
  collect(file);
  return of;
}
