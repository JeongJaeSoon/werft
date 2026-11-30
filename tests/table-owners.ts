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
const dbIndex = `${dbSource}index.ts`;
const dbPackage = "@werft-ai/db";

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
// A template span right after one of these words stands where SQL names a
// table, unless the FROM is one of IS DISTINCT FROM or EXTRACT(field FROM).
const tablePosition =
  /\b(?:from|join|into|update|table|only)\s*(?:"?public"?\s*\.\s*)?$/i;
const valueFrom =
  /\b(?:distinct|epoch|century|decade|year|quarter|month|week|day|dow|doy|hour|minute|second|milliseconds|microseconds|isodow|isoyear)\s+from\s*$/i;

/**
 * The table M5 counts a file under when its SQL names a table M5 cannot
 * read: a template span where a table name stands that is no table and no
 * literal or const, or sql.raw or sql.identifier, outside a template or a
 * const, of a value M5 cannot read at all.
 */
export const unknownTable = "(unknown table)";
const unknownWord = "m5_unknown_table";
// Past this many spellings of one SQL text M5 stops expanding it.
const spellings = 64;

type Exports = {
  get(name: string): string | undefined;
  /** The table a handle the module exports stands for (handleIn). */
  handle?(name: string): string | undefined;
};

type Taken = {
  table: () => string | undefined;
  handle: () => string | undefined;
};

/** What one file's names stand for. */
type Scope = {
  source: ts.SourceFile;
  /** Imported names, each looked up (to a table's SQL name) when used. */
  bound: Map<string, () => string | undefined>;
  /** Local names of modules (namespace or dynamic import) with tables: the
   * file's, at its top. */
  spaces: Map<string, Exports>;
  /** The same, by the name's own node, in a function too. */
  spaceOf: Map<ts.Node, Exports>;
  /** Imported handles, each looked up (to its table's SQL name) when used. */
  handles: Map<string, () => string | undefined>;
  consts: Map<string, ts.Expression>;
  /** The same, by the name's own node. */
  constOf: Map<ts.Node, ts.Expression>;
  /** Names taken apart from an object (`const { a } = x`), by the name's
   * own node: x. */
  picked: Map<ts.Node, ts.Expression>;
  /** Names taken apart from a module, by the name's own node: the table and
   * the handle each is, looked up when used. */
  taken: Map<ts.Node, Taken>;
  /** for-of variables and the list they walk. */
  loops: Map<string, ts.Expression>;
  /** Local names of drizzle's sql tag. */
  sqlTags: Set<string>;
};

/** The db file an import specifier names, or undefined outside packages/db/src. */
function moduleFile(
  from: string,
  specifier: string,
  files: Record<string, string>,
): string | undefined {
  const base = specifier.startsWith(".")
    ? posix.join(posix.dirname(from), specifier)
    : specifier === dbPackage
      ? dbIndex
      : specifier.startsWith(`${dbPackage}/`)
        ? `${dbSource}${specifier.slice(dbPackage.length + 1)}`
        : undefined;
  if (base === undefined) return undefined;
  const stem = base.replace(/\.js$/, ".ts");
  return [stem, `${stem}.ts`, `${stem}/index.ts`].find(
    (file) => file === schemaFile || file === dbIndex || file in files,
  );
}

function unwrap(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAwaitExpression(node)
    ? unwrap(node.expression)
    : node;
}

/** The specifier of `import("x")`, awaited or not. */
function dynamicImport(node: ts.Expression): string | undefined {
  const call = unwrap(node);
  return ts.isCallExpression(call) &&
    call.expression.kind === ts.SyntaxKind.ImportKeyword &&
    call.arguments[0] &&
    ts.isStringLiteralLike(call.arguments[0])
    ? call.arguments[0].text
    : undefined;
}

function product(parts: ReadonlyArray<readonly string[]>): string[] {
  let texts = [""];
  for (const part of parts)
    texts = texts
      .flatMap((text) => part.map((next) => text + next))
      .slice(0, spellings);
  return texts;
}

/**
 * The scope of every file in `files`: its tables come from schema.ts,
 * from db/src/index.ts (both give every table), and from the files that
 * export or re-export one, imported by path, by the @werft-ai/db package
 * name or with a dynamic import. An imported name is looked up when it is
 * used, one (file, name) at a time, so a cycle of imports leaves out only
 * the lookup that comes back to itself.
 */
function fileScopes(
  files: Record<string, string>,
  tables: Map<string, string>,
): (file: string) => Scope {
  const scopes = new Map<string, Scope>();
  const found = new Map<string, string | undefined>();
  const asking = new Set<string>();
  let cuts = 0;
  const moduleTables = (
    from: string,
    specifier: string,
  ): Exports | undefined => {
    const target = moduleFile(from, specifier, files);
    if (target === schemaFile || target === dbIndex) return tables;
    return target === undefined
      ? undefined
      : {
          get: (name: string) => exportOf(target, name),
          handle: (name: string) => handleOf(target, name),
        };
  };
  const handlesFound = new Map<string, string | undefined>();
  const handlesAsking = new Set<string>();
  const handleOf = (file: string, name: string): string | undefined => {
    const key = `${file}\0${name}`;
    if (handlesFound.has(key)) return handlesFound.get(key);
    if (handlesAsking.has(key)) {
      cuts++;
      return undefined;
    }
    const before = cuts;
    handlesAsking.add(key);
    const table = handleIn(file, name);
    handlesAsking.delete(key);
    // A lookup a cycle cut short may find more when asked from elsewhere.
    if (cuts === before) handlesFound.set(key, table);
    return table;
  };
  /**
   * A handle: an exported const object whose values name a table of the
   * schema, which a file reads (or writes) by using any of its members.
   * One that names more than one table is an unknown one.
   */
  const handleIn = (file: string, name: string): string | undefined => {
    const scope = scopeOf(file);
    let starred: string | undefined;
    for (const statement of scope.source.statements) {
      if (ts.isExportDeclaration(statement)) {
        const specifier = statement.moduleSpecifier;
        const from =
          specifier && ts.isStringLiteral(specifier)
            ? moduleTables(file, specifier.text)
            : undefined;
        const clause = statement.exportClause;
        if (!clause) starred ??= from?.handle?.(name);
        else if (ts.isNamedExports(clause))
          for (const element of clause.elements)
            if (element.name.text === name) {
              const local = (element.propertyName ?? element.name).text;
              const named = element.propertyName ?? element.name;
              return specifier
                ? from?.handle?.(local)
                : ts.isIdentifier(named)
                  ? handleAt(scope, named)
                  : undefined;
            }
      } else if (
        ts.isVariableStatement(statement) &&
        statement.modifiers?.some(
          (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
        )
      ) {
        for (const declaration of statement.declarationList.declarations) {
          if (ts.isIdentifier(declaration.name)) {
            if (declaration.name.text === name)
              return (
                handleTables(scope, declaration.initializer) ??
                handleAt(scope, declaration.initializer)
              );
            continue;
          }
          // One taken apart from a module or from a handle.
          const element = declaration.name.elements.find(
            (element) =>
              ts.isBindingElement(element) &&
              ts.isIdentifier(element.name) &&
              element.name.text === name,
          );
          if (element && ts.isBindingElement(element))
            return (
              scope.taken.get(element.name)?.handle() ??
              handleAt(scope, scope.picked.get(element.name))
            );
        }
      }
    }
    return starred;
  };
  const exportOf = (file: string, name: string): string | undefined => {
    const key = `${file}\0${name}`;
    if (found.has(key)) return found.get(key);
    if (asking.has(key)) {
      cuts++;
      return undefined;
    }
    const before = cuts;
    asking.add(key);
    const table = exportIn(file, name);
    asking.delete(key);
    // A lookup a cycle cut short may find more when asked from elsewhere.
    if (cuts === before) found.set(key, table);
    return table;
  };
  const exportIn = (file: string, name: string): string | undefined => {
    const scope = scopeOf(file);
    let starred: string | undefined;
    for (const statement of scope.source.statements) {
      if (ts.isExportDeclaration(statement)) {
        const specifier = statement.moduleSpecifier;
        const from =
          specifier && ts.isStringLiteral(specifier)
            ? moduleTables(file, specifier.text)
            : undefined;
        const clause = statement.exportClause;
        // export * passes no default, and a name this file exports itself wins.
        if (!clause) {
          if (name !== "default") starred ??= from?.get(name);
        } else if (ts.isNamedExports(clause))
          for (const element of clause.elements)
            if (element.name.text === name) {
              const local = (element.propertyName ?? element.name).text;
              const named = element.propertyName ?? element.name;
              return specifier
                ? from?.get(local)
                : tableIn(scope, ts.isIdentifier(named) ? named : undefined);
            }
      } else if (
        ts.isVariableStatement(statement) &&
        statement.modifiers?.some(
          (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
        )
      ) {
        for (const declaration of statement.declarationList.declarations) {
          // One taken apart, at any depth, from a module, a handle or another
          // object: what its name is where it is bound.
          const bound = ts.isIdentifier(declaration.name)
            ? undefined
            : boundIn(declaration.name, name);
          if (bound) return tableIn(scope, bound);
          if (
            ts.isIdentifier(declaration.name) &&
            declaration.name.text === name
          )
            return tableIn(scope, declaration.initializer);
        }
      } else if (
        ts.isExportAssignment(statement) &&
        !statement.isExportEquals &&
        name === "default"
      )
        return tableIn(scope, statement.expression);
    }
    return starred;
  };
  const scopeOf = (file: string): Scope => {
    const known = scopes.get(file);
    if (known) return known;
    const scope: Scope = {
      source: ts.createSourceFile(
        file,
        files[file] ?? "",
        ts.ScriptTarget.Latest,
        true,
      ),
      bound: new Map(),
      spaces: new Map(),
      spaceOf: new Map(),
      handles: new Map(),
      consts: new Map(),
      constOf: new Map(),
      picked: new Map(),
      taken: new Map(),
      loops: new Map(),
      sqlTags: new Set(["sql"]),
    };
    scopes.set(file, scope);
    // A name bound in a function (a module, or a name taken apart from one)
    // is that binding's alone; one at the top is also the file's, as an
    // export reads it.
    const bind = (name: ts.BindingName, from: Exports, top = true) => {
      if (ts.isIdentifier(name)) {
        scope.spaceOf.set(name, from);
        if (top) scope.spaces.set(name.text, from);
      } else if (ts.isObjectBindingPattern(name))
        for (const element of name.elements) {
          const key = element.propertyName ?? element.name;
          if (
            ts.isIdentifier(element.name) &&
            (ts.isIdentifier(key) || ts.isStringLiteral(key))
          ) {
            const taken = {
              table: () => from.get(key.text),
              handle: () => from.handle?.(key.text),
            };
            scope.taken.set(element.name, taken);
            if (!top) continue;
            scope.bound.set(element.name.text, taken.table);
            scope.handles.set(element.name.text, taken.handle);
          } else if (
            ts.isObjectBindingPattern(element.name) &&
            (ts.isIdentifier(key) || ts.isStringLiteral(key))
          )
            // A member taken apart from a handle the module exports is its
            // table.
            for (const inner of element.name.elements) {
              if (!ts.isIdentifier(inner.name)) continue;
              const table = () => from.handle?.(key.text);
              scope.taken.set(inner.name, { table, handle: () => undefined });
            }
        }
    };
    for (const statement of scope.source.statements) {
      if (
        !ts.isImportDeclaration(statement) ||
        !ts.isStringLiteral(statement.moduleSpecifier)
      )
        continue;
      const clause = statement.importClause;
      const bindings = clause?.namedBindings;
      if (
        statement.moduleSpecifier.text.startsWith("drizzle-orm") &&
        bindings &&
        ts.isNamedImports(bindings)
      )
        for (const element of bindings.elements)
          if ((element.propertyName ?? element.name).text === "sql")
            scope.sqlTags.add(element.name.text);
      const from = moduleTables(file, statement.moduleSpecifier.text);
      if (!from || !clause) continue;
      if (clause.name)
        scope.bound.set(clause.name.text, () => from.get("default"));
      if (bindings && ts.isNamespaceImport(bindings)) bind(bindings.name, from);
      else if (bindings)
        for (const element of bindings.elements) {
          const imported = (element.propertyName ?? element.name).text;
          scope.bound.set(element.name.text, () => from.get(imported));
          scope.handles.set(element.name.text, () => from.handle?.(imported));
        }
    }
    const collect = (node: ts.Node) => {
      if (ts.isVariableDeclaration(node) && node.initializer) {
        const specifier = dynamicImport(node.initializer);
        const initializer = unwrap(node.initializer);
        // A dynamic import, or a name a module was already bound to.
        const from =
          specifier !== undefined
            ? moduleTables(file, specifier)
            : ts.isIdentifier(initializer)
              ? spaceAt(scope, initializer)
              : undefined;
        if (from)
          bind(node.name, from, ts.isSourceFile(node.parent.parent.parent));
        else if (ts.isIdentifier(node.name)) {
          scope.consts.set(node.name.text, node.initializer);
          scope.constOf.set(node.name, node.initializer);
        } else if (ts.isObjectBindingPattern(node.name))
          for (const element of node.name.elements)
            if (ts.isIdentifier(element.name) && !element.dotDotDotToken)
              scope.picked.set(element.name, node.initializer);
      }
      // A destructured name's default, as a const.
      if (
        ts.isBindingElement(node) &&
        node.initializer &&
        ts.isIdentifier(node.name) &&
        !scope.bound.has(node.name.text) &&
        !scope.taken.has(node.name)
      ) {
        scope.consts.set(node.name.text, node.initializer);
        scope.constOf.set(node.name, node.initializer);
      }
      if (
        ts.isForOfStatement(node) &&
        ts.isVariableDeclarationList(node.initializer)
      )
        for (const { name } of node.initializer.declarations)
          if (ts.isIdentifier(name))
            scope.loops.set(name.text, node.expression);
      ts.forEachChild(node, collect);
    };
    // Names bound to a module first, so a use above its binding (in a
    // function called later) reads it.
    const modules = (node: ts.Node) => {
      if (
        ts.isVariableDeclaration(node) &&
        node.initializer &&
        ts.isIdentifier(node.name)
      ) {
        const specifier = dynamicImport(node.initializer);
        const from =
          specifier === undefined ? undefined : moduleTables(file, specifier);
        if (from)
          bind(node.name, from, ts.isSourceFile(node.parent.parent.parent));
      }
      ts.forEachChild(node, modules);
    };
    modules(scope.source);
    collect(scope.source);
    return scope;
  };
  return scopeOf;
}

/** The name a binding pattern binds, at any depth, if it binds it. */
function boundIn(
  pattern: ts.BindingPattern,
  name: string,
): ts.Identifier | undefined {
  for (const element of pattern.elements) {
    if (ts.isOmittedExpression(element)) continue;
    const found = ts.isIdentifier(element.name)
      ? element.name.text === name
        ? element.name
        : undefined
      : boundIn(element.name, name);
    if (found) return found;
  }
  return undefined;
}

/** The node that binds a name where it is used: the nearest declaration. */
function bindingOf(use: ts.Identifier): ts.Identifier | undefined {
  const name = use.text;
  const within = (target: ts.BindingName): ts.Identifier | undefined => {
    if (ts.isIdentifier(target))
      return target.text === name ? target : undefined;
    for (const element of target.elements) {
      const found = ts.isOmittedExpression(element)
        ? undefined
        : within(element.name);
      if (found) return found;
    }
    return undefined;
  };
  for (let node = use.parent; node; node = node.parent) {
    const lists: ts.VariableDeclarationList[] = [];
    if (ts.isFunctionLike(node))
      for (const parameter of node.parameters) {
        const found = within(parameter.name);
        if (found) return found;
      }
    if (
      ts.isBlock(node) ||
      ts.isSourceFile(node) ||
      ts.isModuleBlock(node) ||
      ts.isCaseClause(node) ||
      ts.isDefaultClause(node)
    )
      for (const statement of node.statements) {
        if (ts.isVariableStatement(statement))
          lists.push(statement.declarationList);
        else if (
          (ts.isFunctionDeclaration(statement) ||
            ts.isClassDeclaration(statement)) &&
          statement.name?.text === name
        )
          return statement.name;
      }
    if (
      (ts.isForStatement(node) ||
        ts.isForOfStatement(node) ||
        ts.isForInStatement(node)) &&
      node.initializer !== undefined &&
      ts.isVariableDeclarationList(node.initializer)
    )
      lists.push(node.initializer);
    if (ts.isCatchClause(node) && node.variableDeclaration) {
      const found = within(node.variableDeclaration.name);
      if (found) return found;
    }
    for (const list of lists)
      for (const declaration of list.declarations) {
        const found = within(declaration.name);
        if (found) return found;
      }
  }
  return undefined;
}

/** What a name was taken apart from, if its binding where used is one. */
const pickedAt = (scope: Scope, use: ts.Identifier) => {
  const binding = bindingOf(use);
  return binding && scope.picked.get(binding);
};

/** The value a const name holds where used: its binding's, or by name. */
const constAt = (scope: Scope, use: ts.Identifier) => {
  const binding = bindingOf(use);
  return binding ? scope.constOf.get(binding) : scope.consts.get(use.text);
};

/** The module a name stands for where used: its binding's, or the file's import. */
const spaceAt = (scope: Scope, use: ts.Identifier) => {
  const binding = bindingOf(use);
  return binding ? scope.spaceOf.get(binding) : scope.spaces.get(use.text);
};

/** What a name taken apart from a module is, if its binding where used is one. */
const takenAt = (scope: Scope, use: ts.Identifier) => {
  const binding = bindingOf(use);
  return binding && scope.taken.get(binding);
};

/** The table of the handle an expression names, if one: a local const too. */
function handleAt(
  scope: Scope,
  node: ts.Expression | undefined,
  depth = 0,
): string | undefined {
  if (node === undefined || depth > 8) return undefined;
  if (node !== unwrap(node)) return handleAt(scope, unwrap(node), depth + 1);
  if (ts.isObjectLiteralExpression(node)) return handleTables(scope, node);
  // A handle chosen by a branch: the tables either side names.
  if (
    ts.isConditionalExpression(node) ||
    (ts.isBinaryExpression(node) &&
      [
        ts.SyntaxKind.QuestionQuestionToken,
        ts.SyntaxKind.BarBarToken,
        ts.SyntaxKind.AmpersandAmpersandToken,
      ].includes(node.operatorToken.kind))
  ) {
    const [one, other] = ts.isConditionalExpression(node)
      ? [node.whenTrue, node.whenFalse]
      : [node.left, node.right];
    const first = handleAt(scope, one, depth + 1);
    const second = handleAt(scope, other, depth + 1);
    return first && second && first !== second
      ? mixedTables(new Set([...tablesSpread(first), ...tablesSpread(second)]))
      : (first ?? second);
  }
  // A call of a function of this file: the handles it returns, each
  // function's a const or a condition may name.
  const called = ts.isCallExpression(node)
    ? functionsAt(scope, node.expression)
    : [];
  if (
    ts.isCallExpression(node) &&
    (called.length > 0 || ts.isIdentifier(node.expression))
  ) {
    const returned = returnsOf(called);
    if (returned.length === 0) return undefined;
    return handlesOf(
      returned.map((value) => handleAt(scope, value, depth + 1)),
    );
  }
  if (ts.isIdentifier(node)) {
    const taken = takenAt(scope, node);
    if (taken) return taken.handle();
    // A member taken apart from a handle is its table too; a name bound
    // nearest that way is no other name. One taken from an object of this
    // file is the handle its keys reach.
    const held = heldTaken(scope, node, depth);
    if (held) return held;
    const picked = handleAt(scope, pickedAt(scope, node), depth + 1);
    if (picked) return picked;
    // A parameter: its default and what the calls of this file hand it.
    const binding = bindingOf(node);
    if (binding && ts.isParameter(binding.parent))
      return throughParameter(scope, binding.parent, (value) =>
        handleAt(scope, value, depth + 1),
      );
    return (
      scope.handles.get(node.text)?.() ??
      handleAt(scope, constAt(scope, node), depth + 1)
    );
  }
  const member = memberName(node);
  const base =
    ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)
      ? node.expression
      : undefined;
  if (member === undefined || !base) return undefined;
  // A chain of members from a name of this file: the keys from its root.
  const keys = [member];
  let root: ts.Expression = unwrap(base);
  while (
    ts.isPropertyAccessExpression(root) ||
    ts.isElementAccessExpression(root)
  ) {
    const key = memberName(root);
    if (key === undefined) return undefined;
    keys.unshift(key);
    root = unwrap(root.expression);
  }
  if (!ts.isIdentifier(root)) return undefined;
  // A parameter's members: by the keys, in each value it holds.
  const rootBinding = bindingOf(root);
  if (rootBinding && ts.isParameter(rootBinding.parent))
    return throughParameter(scope, rootBinding.parent, (value) =>
      heldPath(scope, value, keys, depth),
    );
  return (
    heldPath(scope, constAt(scope, root), keys, depth) ??
    (keys.length === 1 ? spaceAt(scope, root)?.handle?.(member) : undefined)
  );
}

/** The object literal an expression is, by itself or by a const of this file. */
function literalOf(
  scope: Scope,
  node: ts.Expression,
  depth = 0,
): ts.ObjectLiteralExpression | undefined {
  const inner = unwrap(node);
  if (ts.isIdentifier(inner)) {
    // A const may name another: follow it to the object.
    const value = constAt(scope, inner);
    return value && depth < 8 ? literalOf(scope, value, depth + 1) : undefined;
  }
  return ts.isObjectLiteralExpression(inner) ? inner : undefined;
}

/** Whether an object of this file names a key, by a spread of one too. */
function namesKey(
  scope: Scope,
  object: ts.ObjectLiteralExpression,
  key: string,
  depth: number,
): boolean {
  if (depth > 8) return false;
  return object.properties.some((property) => {
    if (ts.isSpreadAssignment(property)) {
      const spread = literalOf(scope, property.expression);
      return spread !== undefined && namesKey(scope, spread, key, depth + 1);
    }
    return (
      property.name !== undefined &&
      (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
      property.name.text === key
    );
  });
}

/** The handle a member of an object of this file holds, by the keys that
 * reach it; past a handle, any member is its table. */
function heldPath(
  scope: Scope,
  holder: ts.Expression | undefined,
  keys: string[],
  depth: number,
): string | undefined {
  const object = holder && unwrap(holder);
  if (!object || depth > 8) return undefined;
  if (ts.isIdentifier(object)) {
    // A const of this file is walked by its keys; past a handle (one
    // imported, say) any member is its table.
    const value = constAt(scope, object);
    return value
      ? heldPath(scope, value, keys, depth + 1)
      : handleAt(scope, object, depth + 1);
  }
  if (!ts.isObjectLiteralExpression(object))
    return handleAt(scope, object, depth + 1);
  const [key, ...rest] = keys;
  if (key === undefined) return undefined;
  // The last that names the key wins, a spread of this file's object too.
  let property: ts.ObjectLiteralElementLike | undefined;
  for (const each of [...object.properties].reverse()) {
    if (ts.isSpreadAssignment(each)) {
      // An object of this file spread here decides the key if it names
      // it, a handle or not; anything else may be a handle of its own.
      const spread = literalOf(scope, each.expression);
      if (spread) {
        if (namesKey(scope, spread, key, depth + 1))
          return heldPath(scope, spread, keys, depth + 1);
        continue;
      }
      const held = heldPath(scope, each.expression, keys, depth + 1);
      if (held) return held;
      continue;
    }
    if (
      each.name !== undefined &&
      (ts.isIdentifier(each.name) || ts.isStringLiteral(each.name)) &&
      each.name.text === key
    ) {
      property = each;
      break;
    }
  }
  const value =
    property && ts.isPropertyAssignment(property)
      ? property.initializer
      : property && ts.isShorthandPropertyAssignment(property)
        ? property.name
        : undefined;
  if (value === undefined) return undefined;
  return (
    (rest.length > 0 ? heldPath(scope, value, rest, depth + 1) : undefined) ??
    handleAt(scope, value, depth + 1)
  );
}

/** The handle a name taken apart from an object of this file holds, by
 * the keys it is taken by, nested ones too. */
function heldTaken(
  scope: Scope,
  use: ts.Identifier,
  depth: number,
): string | undefined {
  let node: ts.Node | undefined = bindingOf(use)?.parent;
  const keys: string[] = [];
  while (node && ts.isBindingElement(node)) {
    if (!ts.isObjectBindingPattern(node.parent)) return undefined;
    const key = node.propertyName ?? node.name;
    if (!ts.isIdentifier(key) && !ts.isStringLiteral(key)) return undefined;
    keys.unshift(key.text);
    node = node.parent.parent;
  }
  if (!node || keys.length === 0) return undefined;
  // Taken apart from a parameter: its default and what the calls hand it.
  if (ts.isParameter(node))
    return throughParameter(scope, node, (value) =>
      heldPath(scope, value, keys, depth),
    );
  return ts.isVariableDeclaration(node) && node.initializer
    ? heldPath(scope, node.initializer, keys, depth)
    : undefined;
}

/** What the functions return: each return of a body, or an expression body. */
function returnsOf(callees: Callable[]): ts.Expression[] {
  const returned: ts.Expression[] = [];
  const find = (child: ts.Node) => {
    if (ts.isReturnStatement(child) && child.expression)
      returned.push(child.expression);
    else if (!ts.isFunctionLike(child)) ts.forEachChild(child, find);
  };
  for (const callee of callees) {
    if (!callee.body) continue;
    if (ts.isBlock(callee.body)) find(callee.body);
    else returned.push(callee.body);
  }
  return returned;
}

/** The calls of each file by the function of it each one reaches. */
const callsTo = new WeakMap<ts.SourceFile, Map<ts.Node, ts.CallExpression[]>>();

const fallbackTokens = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.BarBarToken,
]);

type Callable =
  | ts.ArrowFunction
  | ts.FunctionExpression
  | ts.FunctionDeclaration
  | ts.MethodDeclaration;

/** The object literals of this file an expression can be: through consts,
 * either branch of a condition, either side of a default and the right of
 * an `&&` (whose left, when falsy, is no object) and what a function of this
 * file returns; undefined for a value that is no such literal (undefined
 * itself, say). */
function literalsOf(
  scope: Scope,
  node: ts.Expression,
  depth: number,
): (ts.ObjectLiteralExpression | undefined)[] {
  const inner = unwrap(node);
  if (depth > 8) return [undefined];
  if (ts.isObjectLiteralExpression(inner)) return [inner];
  if (ts.isConditionalExpression(inner))
    return [
      ...literalsOf(scope, inner.whenTrue, depth + 1),
      ...literalsOf(scope, inner.whenFalse, depth + 1),
    ];
  if (
    ts.isBinaryExpression(inner) &&
    fallbackTokens.has(inner.operatorToken.kind)
  )
    return [
      ...literalsOf(scope, inner.left, depth + 1),
      ...literalsOf(scope, inner.right, depth + 1),
    ];
  if (
    ts.isBinaryExpression(inner) &&
    inner.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
  )
    return [undefined, ...literalsOf(scope, inner.right, depth + 1)];
  if (ts.isCallExpression(inner)) {
    const returned = returnsOf(functionsAt(scope, inner.expression, depth + 1));
    return returned.length > 0
      ? returned.flatMap((value) => literalsOf(scope, value, depth + 1))
      : [undefined];
  }
  const value = ts.isIdentifier(inner) ? constAt(scope, inner) : undefined;
  return value ? literalsOf(scope, value, depth + 1) : [undefined];
}

/** The functions a member of an object of this file holds: the last
 * property of its key, or what spreads after it bring (each object a
 * condition or a default may be), and whether every way through has the key
 * (then the properties before it are never read). */
function memberLookup(
  scope: Scope,
  object: ts.ObjectLiteralExpression,
  key: string,
  depth: number,
): { found: Callable[]; always: boolean } {
  const found: Callable[] = [];
  if (depth > 8) return { found, always: false };
  for (const each of [...object.properties].reverse()) {
    if (ts.isSpreadAssignment(each)) {
      const spreads = literalsOf(scope, each.expression, depth + 1);
      let always = spreads.length > 0;
      for (const spread of spreads) {
        const inner = spread
          ? memberLookup(scope, spread, key, depth + 1)
          : { found: [], always: false };
        found.push(...inner.found);
        always &&= inner.always;
      }
      if (always) return { found, always };
      continue;
    }
    // A name known only at run time may be the key: read, and go on.
    const names = each.name && namesOf(scope, each.name);
    if (names === undefined || (names !== null && !names.includes(key)))
      continue;
    if (ts.isMethodDeclaration(each)) found.push(each);
    else if (ts.isPropertyAssignment(each))
      found.push(...functionsAt(scope, each.initializer, depth + 1));
    else if (ts.isShorthandPropertyAssignment(each))
      found.push(...functionsAt(scope, each.name, depth + 1));
    if (names !== null && names.length === 1) return { found, always: true };
  }
  return { found, always: false };
}

/** Each string a key can be where it is used: a literal, a const bound
 * there, either branch of a condition; undefined when one is unknown. */
function keysAt(
  scope: Scope,
  node: ts.Expression,
  depth = 0,
): string[] | undefined {
  const inner = unwrap(node);
  if (depth > 8) return undefined;
  if (ts.isStringLiteralLike(inner)) return [inner.text];
  if (ts.isConditionalExpression(inner)) {
    const yes = keysAt(scope, inner.whenTrue, depth + 1);
    const no = keysAt(scope, inner.whenFalse, depth + 1);
    return yes && no ? [...yes, ...no] : undefined;
  }
  if (!ts.isIdentifier(inner)) return undefined;
  // Only a const bound where it is used holds one value: a let, an import
  // or a name of no binding here is not known.
  const binding = bindingOf(inner);
  const declaration = binding?.parent;
  return declaration &&
    ts.isVariableDeclaration(declaration) &&
    declaration.name === binding &&
    declaration.initializer &&
    ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const
    ? keysAt(scope, declaration.initializer, depth + 1)
    : undefined;
}

/** The names a property name can be: one written out, or each a computed
 * one's key can be; null when that is known only at run time. */
function namesOf(
  scope: Scope,
  name: ts.PropertyName,
): string[] | null | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return [name.text];
  if (ts.isComputedPropertyName(name))
    return keysAt(scope, name.expression) ?? null;
  return undefined;
}

/** The functions every member of an object of this file holds, by its
 * spreads too, whatever its name. */
function membersOf(
  scope: Scope,
  object: ts.ObjectLiteralExpression,
  depth: number,
): Callable[] {
  if (depth > 8) return [];
  return object.properties.flatMap((property): Callable[] => {
    if (ts.isSpreadAssignment(property))
      return literalsOf(scope, property.expression, depth + 1).flatMap(
        (spread) => (spread ? membersOf(scope, spread, depth + 1) : []),
      );
    if (ts.isMethodDeclaration(property)) return [property];
    if (ts.isPropertyAssignment(property))
      return functionsAt(scope, property.initializer, depth + 1);
    if (ts.isShorthandPropertyAssignment(property))
      return functionsAt(scope, property.name, depth + 1);
    return [];
  });
}

const memberFunctions = (
  scope: Scope,
  holder: ts.Expression,
  key: string,
  depth: number,
): Callable[] => {
  // Each object the holder may be (a condition may choose between them).
  return literalsOf(scope, holder, depth).flatMap((object) =>
    object ? memberLookup(scope, object, key, depth).found : [],
  );
};

/** The functions of this file an expression names: a function's own name,
 * through consts and either branch of a condition. */
function functionsAt(
  scope: Scope,
  expression: ts.Expression,
  depth = 0,
): Callable[] {
  const inner = unwrap(expression);
  if (depth > 8) return [];
  if (ts.isArrowFunction(inner) || ts.isFunctionExpression(inner))
    return [inner];
  if (ts.isConditionalExpression(inner))
    return [
      ...functionsAt(scope, inner.whenTrue, depth + 1),
      ...functionsAt(scope, inner.whenFalse, depth + 1),
    ];
  // A default for a function that may be missing: either one.
  if (
    ts.isBinaryExpression(inner) &&
    fallbackTokens.has(inner.operatorToken.kind)
  )
    return [
      ...functionsAt(scope, inner.left, depth + 1),
      ...functionsAt(scope, inner.right, depth + 1),
    ];
  if (ts.isPropertyAccessExpression(inner))
    return memberFunctions(scope, inner.expression, inner.name.text, depth);
  // A member chosen by a key: each string the key can be, or else any
  // member the objects hold.
  if (ts.isElementAccessExpression(inner)) {
    const keys = keysAt(scope, inner.argumentExpression);
    if (keys)
      return [...new Set(keys)].flatMap((key) =>
        memberFunctions(scope, inner.expression, key, depth),
      );
    return literalsOf(scope, inner.expression, depth).flatMap((object) =>
      object ? membersOf(scope, object, depth) : [],
    );
  }
  if (!ts.isIdentifier(inner)) return [];
  // A function declared where the name is used, at the top or nearer.
  const binding = bindingOf(inner);
  if (binding && ts.isFunctionDeclaration(binding.parent))
    return [binding.parent];
  // A parameter: each function its default or a call hands it.
  if (
    binding &&
    ts.isParameter(binding.parent) &&
    binding.parent.name === binding
  ) {
    const parameter = binding.parent;
    if (resolvingParameters.has(parameter)) return [];
    resolvingParameters.add(parameter);
    try {
      return parameterValues(scope, parameter).flatMap((value) =>
        functionsAt(scope, value, depth + 1),
      );
    } finally {
      resolvingParameters.delete(parameter);
    }
  }
  // A member taken apart from an object of this file, by its key, and the
  // default it is given where the member may be missing.
  const from = binding && scope.picked.get(binding);
  if (from && binding && ts.isBindingElement(binding.parent)) {
    const element = binding.parent;
    const key = element.propertyName ?? element.name;
    return [
      ...(ts.isIdentifier(key) || ts.isStringLiteral(key)
        ? memberFunctions(scope, from, key.text, depth)
        : []),
      ...(element.initializer
        ? functionsAt(scope, element.initializer, depth + 1)
        : []),
    ];
  }
  const value = constAt(scope, inner);
  return value ? functionsAt(scope, value, depth + 1) : [];
}
const handedCache = new WeakMap<ts.ParameterDeclaration, ts.Expression[]>();

/** Parameters whose functions are being read, so a cycle stops. */
const resolvingParameters = new Set<ts.ParameterDeclaration>();

/** The call index of a file while it is built: none in the first pass, in
 * which a parameter is only its default; then each pass reads parameters
 * through the one before, until a pass files the same calls under the same
 * functions (or 8 passes). */
const partialCalls = new WeakMap<
  ts.SourceFile,
  Map<ts.Node, ts.CallExpression[]> | null
>();

function callIndex(
  scope: Scope,
): Map<ts.Node, ts.CallExpression[]> | undefined {
  const done = callsTo.get(scope.source);
  if (done) return done;
  if (partialCalls.has(scope.source))
    return partialCalls.get(scope.source) ?? undefined;
  const gather = () => {
    const found = new Map<ts.Node, ts.CallExpression[]>();
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node))
        for (const fn of functionsAt(scope, node.expression))
          found.set(fn, [...(found.get(fn) ?? []), node]);
      ts.forEachChild(node, visit);
    };
    visit(scope.source);
    return found;
  };
  // A later pass can file a call under other functions, not only more.
  const same = (
    one: Map<ts.Node, ts.CallExpression[]>,
    other: Map<ts.Node, ts.CallExpression[]>,
  ) =>
    one.size === other.size &&
    [...one].every(
      ([fn, calls]) =>
        other.get(fn)?.length === calls.length &&
        calls.every((call) => other.get(fn)?.includes(call)),
    );
  // A parameter being read where the index was first asked for is read
  // afresh in it, or a call through it would be left out.
  const held = [...resolvingParameters];
  resolvingParameters.clear();
  try {
    partialCalls.set(scope.source, null);
    let calls = gather();
    for (let pass = 0; pass < 8; pass++) {
      partialCalls.set(scope.source, calls);
      const next = gather();
      if (same(next, calls)) break;
      calls = next;
    }
    callsTo.set(scope.source, calls);
    return calls;
  } finally {
    partialCalls.delete(scope.source);
    for (const parameter of held) resolvingParameters.add(parameter);
  }
}

/** What the calls of this file hand a parameter of a function of it: each
 * call is filed under every function its callee names (see functionsAt), by
 * whatever name, condition or member it is called. */
function handedTo(
  scope: Scope,
  parameter: ts.ParameterDeclaration,
): ts.Expression[] {
  const known = handedCache.get(parameter);
  if (known) return known;
  const calls = callIndex(scope);
  if (!calls) return [];
  const index = parameter.parent.parameters.indexOf(parameter);
  const handed = (calls.get(parameter.parent) ?? []).flatMap((call) => {
    const argument = call.arguments[index];
    return argument ? [argument] : [];
  });
  // Only the finished index is kept: a partial one may miss a call.
  if (callsTo.has(scope.source)) handedCache.set(parameter, handed);
  return handed;
}

/** Parameters being read, so a function that hands one on to itself stops. */
const readingParameters = new Set<ts.ParameterDeclaration>();

/** What `read` gives for each value a parameter holds, as one handle. */
function throughParameter(
  scope: Scope,
  parameter: ts.ParameterDeclaration,
  read: (value: ts.Expression) => string | undefined,
): string | undefined {
  if (readingParameters.has(parameter)) return undefined;
  readingParameters.add(parameter);
  try {
    // One value is kept as it is (a mixed handle too); several, one per
    // call, are any one of their tables, a mixed one's unknown member too.
    const handles = [
      ...new Set(
        parameterValues(scope, parameter)
          .map(read)
          .filter((handle) => handle !== undefined),
      ),
    ];
    if (handles.length <= 1) return handles[0];
    const tables = new Set<string>();
    for (const handle of handles) {
      for (const table of tablesSpread(handle)) tables.add(table);
      if (handle.startsWith(`${unknownTable}\0`)) tables.add(unknownTable);
    }
    return anyTables(tables);
  } finally {
    readingParameters.delete(parameter);
  }
}

/** What a parameter holds: its default and what the calls hand it. */
const parameterValues = (scope: Scope, parameter: ts.ParameterDeclaration) => [
  ...(parameter.initializer ? [parameter.initializer] : []),
  ...handedTo(scope, parameter),
];

/** The tables of several handles, as one. */
function handlesOf(handles: (string | undefined)[]): string | undefined {
  const tables = new Set<string>();
  for (const handle of handles)
    for (const table of tablesSpread(handle)) tables.add(table);
  if (tables.size <= 1) return [...tables][0];
  tables.delete(unknownTable);
  return mixedTables(tables);
}

/**
 * A handle that names several tables: an unknown table where one member is
 * used (it may be any of them), each of them where it is spread whole.
 */
const mixedTables = (tables: Set<string>) =>
  [unknownTable, ...[...tables].sort()].join("\0");
/**
 * Handles a parameter is handed, one per call: any one of their tables
 * where a member is used, so each is counted, and each where spread.
 */
const anyOf = "(any of)";
const anyTables = (tables: Set<string>) =>
  [anyOf, ...[...tables].sort()].join("\0");
const isAnyOf = (table: string) => table.startsWith(`${anyOf}\0`);
const tablesSpread = (table: string | undefined): string[] =>
  table === undefined
    ? []
    : table.startsWith(`${unknownTable}\0`) || isAnyOf(table)
      ? table.split("\0").slice(1)
      : [table];
const plainTable = (table: string) =>
  table.startsWith(`${unknownTable}\0`) ? unknownTable : table;

/** The object literals being read, so one whose values name it stops. */
const handling = new Set<ts.Node>();

/** The table an object literal's values name, if it is a handle's. */
function handleTables(
  scope: Scope,
  node: ts.Expression | undefined,
): string | undefined {
  const object = node && unwrap(node);
  if (!object || !ts.isObjectLiteralExpression(object) || handling.has(object))
    return undefined;
  handling.add(object);
  try {
    return tablesOf(scope, object);
  } finally {
    handling.delete(object);
  }
}

function tablesOf(
  scope: Scope,
  object: ts.ObjectLiteralExpression,
): string | undefined {
  const named = new Set<string>();
  const walk = (child: ts.Node) => {
    // A type (typeof a handle, say) reads no table, nor does a function's
    // body: what it reads is counted where it reads it.
    if (ts.isTypeNode(child) || ts.isFunctionLike(child)) return;
    if (ts.isExpression(child)) {
      const table = tableIn(scope, child);
      if (table) {
        named.add(table);
        return;
      }
      // A handle as a value (a nested select list, say), or what a function
      // of this file returns: all its tables.
      const held =
        ts.isIdentifier(child) ||
        ts.isPropertyAccessExpression(child) ||
        ts.isElementAccessExpression(child) ||
        ts.isCallExpression(child)
          ? handleAt(scope, child)
          : undefined;
      if (held) {
        for (const each of tablesSpread(held)) named.add(each);
        return;
      }
    }
    ts.forEachChild(child, walk);
  };
  for (const property of object.properties)
    if (ts.isPropertyAssignment(property)) walk(property.initializer);
    else if (ts.isShorthandPropertyAssignment(property)) walk(property.name);
    else if (ts.isSpreadAssignment(property)) {
      // The members a handle spreads in are still its table's.
      const spread = handleAt(scope, property.expression);
      if (spread) named.add(spread);
      else walk(property.expression);
    }
  if (named.size === 0) return undefined;
  return named.size === 1 ? [...named][0] : mixedTables(named);
}

/** The SQL name of the table an expression stands for, if one; a member
 * of a handle of several tables is an unknown one. */
function tableIn(
  scope: Scope,
  node: ts.Expression | undefined,
  depth = 0,
): string | undefined {
  const table = tableFound(scope, node, depth);
  return table === undefined ? undefined : plainTable(table);
}

function tableFound(
  scope: Scope,
  node: ts.Expression | undefined,
  depth: number,
): string | undefined {
  if (!node || depth > 8) return undefined;
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
  )
    return tableIn(scope, node.expression, depth + 1);
  if (ts.isIdentifier(node)) {
    const taken = takenAt(scope, node);
    if (taken) return taken.table();
    // A member taken apart from a handle, bound nearest, comes first.
    const picked = handleAt(scope, pickedAt(scope, node));
    if (picked) return picked;
    const held = heldTaken(scope, node, depth);
    if (held) return held;
    return (
      scope.bound.get(node.text)?.() ??
      tableIn(scope, constAt(scope, node), depth + 1)
    );
  }
  const member = memberName(node);
  const base =
    ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)
      ? node.expression
      : undefined;
  // Any member of a handle is its table, imported by name or in a namespace.
  const handle = base && handleAt(scope, base);
  if (member !== undefined && handle) return handle;
  if (member !== undefined && base && ts.isIdentifier(base)) {
    const space = spaceAt(scope, base);
    if (space) return space.get(member);
    // A table kept in an object literal const.
    const holder = scope.consts.get(base.text);
    const held =
      holder && ts.isObjectLiteralExpression(unwrap(holder))
        ? (unwrap(holder) as ts.ObjectLiteralExpression).properties.find(
            (property) =>
              property.name !== undefined &&
              (ts.isIdentifier(property.name) ||
                ts.isStringLiteral(property.name)) &&
              property.name.text === member,
          )
        : undefined;
    if (held && ts.isPropertyAssignment(held))
      return tableIn(scope, held.initializer, depth + 1);
    if (held && ts.isShorthandPropertyAssignment(held))
      return tableIn(scope, held.name, depth + 1);
    return undefined;
  }
  if (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "alias"
  )
    return tableIn(scope, node.arguments[0], depth + 1);
  return undefined;
}

/** The name `x.name` or `x["name"]` reads, if the node is one. */
function memberName(node: ts.Node): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (
    ts.isElementAccessExpression(node) &&
    ts.isStringLiteralLike(node.argumentExpression)
  )
    return node.argumentExpression.text;
  return undefined;
}

/** The elements of a literal list, written out or held in a const. */
function listIn(
  scope: Scope,
  node: ts.Expression,
): ts.NodeArray<ts.Expression> | undefined {
  let list = unwrap(node);
  if (ts.isIdentifier(list)) {
    const initializer = scope.consts.get(list.text);
    list = initializer ? unwrap(initializer) : list;
  }
  return ts.isArrayLiteralExpression(list) ? list.elements : undefined;
}

/** Every table an expression can be: one, or each a for-of walks. */
function tablesIn(
  scope: Scope,
  node: ts.Expression | undefined,
  depth = 0,
): string[] {
  if (depth > 8) return [];
  const inner = node && unwrap(node);
  const walked =
    inner &&
    ts.isIdentifier(inner) &&
    !scope.bound.get(inner.text)?.() &&
    !takenAt(scope, inner)?.table()
      ? scope.loops.get(inner.text)
      : undefined;
  if (inner && ts.isConditionalExpression(inner))
    return [
      ...new Set([
        ...tablesIn(scope, inner.whenTrue, depth + 1),
        ...tablesIn(scope, inner.whenFalse, depth + 1),
      ]),
    ];
  const list = walked && listIn(scope, walked);
  if (list)
    return [
      ...new Set(
        list.flatMap((element) => tablesIn(scope, element, depth + 1)),
      ),
    ];
  const table = tableIn(scope, node);
  return table ? [table] : [];
}

/**
 * Every string an expression can be, when literals, consts, a for-of over a
 * literal list, + and ?: give them all; undefined when one part is unknown.
 * A column's `.name` is a string that names no table.
 */
function stringsIn(
  scope: Scope,
  node: ts.Expression | undefined,
  depth = 0,
): string[] | undefined {
  if (!node || depth > 8) return undefined;
  const next = (child: ts.Expression | undefined) =>
    stringsIn(scope, child, depth + 1);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    return [node.text];
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
  )
    return next(node.expression);
  if (ts.isIdentifier(node)) {
    const walked = scope.loops.get(node.text);
    if (!walked) return next(scope.consts.get(node.text));
    const list = listIn(scope, walked);
    if (!list) return undefined;
    const each = list.map((element) => next(element));
    return each.every((strings) => strings !== undefined)
      ? each.flat()
      : undefined;
  }
  if (ts.isConditionalExpression(node)) {
    const [yes, no] = [next(node.whenTrue), next(node.whenFalse)];
    return yes && no ? [...yes, ...no] : undefined;
  }
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.PlusToken
  ) {
    const [left, right] = [next(node.left), next(node.right)];
    return left && right ? product([left, right]) : undefined;
  }
  if (ts.isTemplateExpression(node)) {
    const parts: string[][] = [[node.head.text]];
    for (const span of node.templateSpans) {
      const strings = next(span.expression);
      if (!strings) return undefined;
      parts.push(strings, [span.literal.text]);
    }
    return product(parts);
  }
  if (
    ts.isPropertyAccessExpression(node) &&
    node.name.text === "name" &&
    ts.isPropertyAccessExpression(node.expression) &&
    tableIn(scope, node.expression.expression)
  )
    return [""];
  return undefined;
}

/** The argument of sql.raw(x) or sql.identifier(x), through consts. */
function rawArgument(
  scope: Scope,
  node: ts.Expression,
  depth = 0,
): ts.Expression | undefined {
  if (depth > 8) return undefined;
  const inner = unwrap(node);
  if (ts.isIdentifier(inner)) {
    const initializer = scope.consts.get(inner.text);
    return initializer ? rawArgument(scope, initializer, depth + 1) : undefined;
  }
  return isRawCall(inner, scope.sqlTags)
    ? (inner.arguments[0] ?? inner)
    : undefined;
}

/** Whether a call calls an arrow function of this file whose body is a template. */
function returnsTemplate(scope: Scope, node: ts.Expression): boolean {
  if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression))
    return false;
  const callee = scope.consts.get(node.expression.text);
  return (
    callee !== undefined &&
    ts.isArrowFunction(callee) &&
    ts.isTemplateLiteral(unwrap(callee.body as ts.Expression))
  );
}

const plainSql: ReadonlySet<string> = new Set(["sql"]);

function isSqlCall(
  node: ts.Node,
  name: string,
  tags = plainSql,
): node is ts.CallExpression {
  return (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    ts.isIdentifier(node.expression.expression) &&
    tags.has(node.expression.expression.text) &&
    node.expression.name.text === name
  );
}

function isRawCall(node: ts.Node, tags = plainSql): node is ts.CallExpression {
  return isSqlCall(node, "raw", tags) || isSqlCall(node, "identifier", tags);
}

/**
 * The tables one file touches, true for a write: insert, update or delete
 * of a table, and a FOR UPDATE or FOR NO KEY UPDATE lock on the tables its
 * query reads (or the ones `of` names). Tables come from the file's scope,
 * named, namespace or dynamic imports and the consts and alias() calls made
 * of them, and `db.query.<table>`. SQL text, in a sql template, a plain
 * template or a string that reads as SQL, or given to sql.raw or
 * sql.identifier, writes the table after INSERT INTO, UPDATE or DELETE FROM
 * and the ones it locks; every other table name in it, and every other use
 * of a table, is a read. A name M5 cannot read counts as unknownTable.
 */
function fileTableTouches(
  scope: Scope,
  tables: Map<string, string>,
): Map<string, boolean> {
  const { source } = scope;
  const names = new Set(tables.values());
  const touched = new Map<string, boolean>();
  const touch = (handle: string, write: boolean) => {
    for (const table of isAnyOf(handle)
      ? tablesSpread(handle)
      : [plainTable(handle)])
      touched.set(table, write || touched.get(table) === true);
  };
  const tableOf = (node: ts.Expression | undefined) => tableIn(scope, node);
  // In SQL text, a table M5 cannot name is the word readSql knows.
  const textTable = (node: ts.Expression | undefined) => {
    const table = tableOf(node);
    return table === unknownTable || (table && isAnyOf(table))
      ? unknownWord
      : table;
  };
  const isSqlTag = (node: ts.Node): node is ts.TaggedTemplateExpression =>
    ts.isTaggedTemplateExpression(node) &&
    ts.isIdentifier(node.tag) &&
    scope.sqlTags.has(node.tag.text);
  // Names used other than as a template span or where they are declared.
  const looseNames = new Set<string>();
  const loose = (node: ts.Node) => {
    if (
      ts.isIdentifier(node) &&
      !ts.isTemplateSpan(node.parent) &&
      !(ts.isVariableDeclaration(node.parent) && node.parent.name === node)
    )
      looseNames.add(node.text);
    ts.forEachChild(node, loose);
  };
  loose(source);
  const queried = (node: ts.Expression, into: string[], depth = 0) => {
    if (depth > 40) return;
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isAwaitExpression(node) ||
      ts.isAsExpression(node)
    )
      queried(node.expression, into, depth + 1);
    else if (ts.isIdentifier(node)) {
      const initializer = scope.consts.get(node.text);
      if (initializer) queried(initializer, into, depth + 1);
    } else if (ts.isConditionalExpression(node)) {
      queried(node.whenTrue, into, depth + 1);
      queried(node.whenFalse, into, depth + 1);
    } else if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression)
    ) {
      if (lockedSources.has(node.expression.name.text))
        into.push(...tablesIn(scope, node.arguments[0]));
      queried(node.expression.expression, into, depth + 1);
    }
  };
  const readSql = (text: string) => {
    // A comment or a quoted literal is not SQL; a spelling may space a
    // qualified name out around its dot. Postgres folds an unquoted name to
    // lower case and keeps a quoted one as written.
    const sql = text
      .replace(
        /'(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\n]*|\/\*[\s\S]*?\*\//g,
        (part) =>
          part.startsWith("'") ? "''" : part.startsWith('"') ? part : " ",
      )
      .replace(/"(?:[^"]|"")*"|[^"]+/g, (part) =>
        part.startsWith('"') ? part : part.toLowerCase(),
      )
      .replace(/\s*\.\s*/g, ".");
    const writes = new Set<string>();
    for (const match of sql.matchAll(
      new RegExp(
        `\\b(?:insert\\s+into|update|delete\\s+from|merge\\s+into|truncate(?:\\s+table)?|lock(?:\\s+table)?)(?:\\s+|(?="))${sqlName}`,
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
      // subquery's alias, or of any name none of them has, is a write to an
      // unknown table.
      // FROM may list several tables, split by commas.
      const query = lockedQuery(sql, lock.index);
      const source = `${sqlName}(?:\\s+(?:as\\s+)?(\\w+))?`;
      const sources: (readonly [string, string])[] = [];
      for (const match of query.matchAll(
        new RegExp(`\\b(from|join)(?:\\s+|(?="))${source}`, "gi"),
      )) {
        let [table, alias] = [match[2] ?? "", match[3] ?? ""];
        let at = (match.index ?? 0) + match[0].length;
        for (;;) {
          sources.push([table, sqlWord.test(alias) ? "" : alias]);
          if (sqlWord.test(alias) || match[1]?.toLowerCase() !== "from") break;
          const next = new RegExp(`^\\s*,\\s*${source}`, "i").exec(
            query.slice(at),
          );
          if (!next) break;
          [table, alias] = [next[1] ?? "", next[2] ?? ""];
          at += next[0].length;
        }
      }
      const locked =
        lock[1]
          ?.split(",")
          .map((part) => part.trim().replace(/"/g, "").split(/\s/)[0] ?? "")
          .map(
            (name) =>
              sources.find(
                ([table, alias]) =>
                  alias === name || (!alias && table === name),
              )?.[0] ?? unknownWord,
          ) ?? sources.map(([table]) => table);
      for (const table of locked) writes.add(table);
    }
    if (writes.has(unknownWord)) touch(unknownTable, true);
    for (const [word] of sql.matchAll(/\w+/g))
      if (names.has(word)) touch(word, writes.has(word));
      else if (word === unknownWord) touch(unknownTable, writes.has(word));
  };
  // Every spelling of a template: a span is the table it stands for; in a
  // sql template a fragment span (fragmentTexts) is its texts, any other
  // span a bound value or a fragment M5 cannot read; in a plain template a
  // span is the strings it can be. A span M5 cannot read where a table name
  // stands is unknownWord; elsewhere it names a column, a value or a
  // fragment with its own FROM, which M5 reads where that fragment stands.
  const templateTexts = (
    template: ts.TemplateLiteral,
    tagged: boolean,
    depth = 0,
  ): string[] => {
    if (ts.isNoSubstitutionTemplateLiteral(template)) return [template.text];
    // A sql template of opaque raw spans and no text of its own is that SQL.
    const blank = [
      template.head,
      ...template.templateSpans.map((s) => s.literal),
    ].every((part) => part.text.trim() === "");
    const parts: string[][] = [[template.head.text]];
    let before = template.head.text;
    for (const span of template.templateSpans) {
      const table = textTable(span.expression);
      const strings = table
        ? [table]
        : tagged
          ? fragmentTexts(span.expression, depth + 1)
          : stringsIn(scope, span.expression);
      const opaque =
        (tablePosition.test(before) && !valueFrom.test(before)) ||
        (tagged && blank && rawArgument(scope, span.expression) !== undefined);
      parts.push(
        (strings ?? (opaque ? [unknownWord] : ["?"])).map(
          (text) => ` ${text} `,
        ),
        [span.literal.text],
      );
      before = span.literal.text;
    }
    return product(parts);
  };
  // The texts a sql fragment can be: a sql template, sql.raw or
  // sql.identifier of a value M5 reads, or sql.join of a literal list.
  const fragmentTexts = (
    node: ts.Expression,
    depth = 0,
  ): string[] | undefined => {
    if (depth > 8) return undefined;
    const inner = unwrap(node);
    // An absent fragment adds no SQL.
    if (
      inner.kind === ts.SyntaxKind.NullKeyword ||
      (ts.isIdentifier(inner) && inner.text === "undefined")
    )
      return [""];
    if (ts.isIdentifier(inner)) {
      const initializer = scope.consts.get(inner.text);
      return initializer ? fragmentTexts(initializer, depth + 1) : undefined;
    }
    if (isSqlTag(inner)) return templateTexts(inner.template, true, depth + 1);
    if (ts.isConditionalExpression(inner)) {
      const yes = fragmentTexts(inner.whenTrue, depth + 1);
      const no = fragmentTexts(inner.whenFalse, depth + 1);
      return yes && no ? [...yes, ...no] : undefined;
    }
    if (isRawCall(inner, scope.sqlTags)) {
      const strings = stringsIn(scope, inner.arguments[0]);
      return isSqlCall(inner, "identifier", scope.sqlTags)
        ? strings?.map((text) => `"${text}"`)
        : strings;
    }
    if (isSqlCall(inner, "join", scope.sqlTags))
      return joinTexts(inner, depth + 1);
    return undefined;
  };
  // A placeholder for a part M5 cannot read: unknownWord where a table name
  // stands after `before`, else a bound value.
  const unread = (before: string) =>
    tablePosition.test(before) && !valueFrom.test(before)
      ? ` ${unknownWord} `
      : " ? ";
  const joinTexts = (
    node: ts.CallExpression,
    depth: number,
  ): string[] | undefined => {
    const [chunks, separator] = node.arguments;
    const list = chunks && listIn(scope, chunks);
    if (!list) return undefined;
    // Drizzle joins the chunks with the separator and nothing else.
    const between = (separator && fragmentTexts(separator, depth)) ?? [""];
    const parts: string[][] = [];
    list.forEach((chunk, at) => {
      if (at > 0) parts.push(between);
      const table = textTable(chunk);
      const before = parts
        .slice(-2)
        .map((part) => part[0] ?? "")
        .join("");
      parts.push(
        table === unknownWord
          ? [` ${unknownWord} `]
          : table
            ? [`"${table}"`]
            : (fragmentTexts(chunk, depth) ?? [unread(before)]),
      );
    });
    return product(parts);
  };
  // A + chain of strings, each part M5 cannot read a placeholder.
  const plusTexts = (node: ts.Expression): string[] => {
    const operands = (part: ts.Expression): ts.Expression[] => {
      const inner = ts.isParenthesizedExpression(part) ? part.expression : part;
      return ts.isBinaryExpression(inner) &&
        inner.operatorToken.kind === ts.SyntaxKind.PlusToken
        ? [...operands(inner.left), ...operands(inner.right)]
        : [part];
    };
    const parts: string[][] = [];
    for (const operand of operands(node))
      parts.push(
        stringsIn(scope, operand) ?? [
          unread(parts.map((part) => part[0] ?? "").join("")),
        ],
      );
    return product(parts);
  };
  const visit = (node: ts.Node) => {
    const verb = ts.isCallExpression(node)
      ? memberName(node.expression)
      : undefined;
    if (
      verb !== undefined &&
      ts.isCallExpression(node) &&
      (ts.isPropertyAccessExpression(node.expression) ||
        ts.isElementAccessExpression(node.expression))
    ) {
      const [first, options] = node.arguments;
      if (verb === "insert" || verb === "update" || verb === "delete")
        for (const table of tablesIn(scope, first)) touch(table, true);
      // A handle handed whole as the select list is read whole, as spread.
      const fields =
        verb === "selectDistinctOn"
          ? node.arguments[1]
          : verb === "select" || verb === "selectDistinct"
            ? first
            : undefined;
      if (fields)
        for (const table of tablesSpread(handleAt(scope, fields)))
          if (table !== unknownTable) touch(table, false);
      if (
        verb === "for" &&
        // A mode M5 cannot read may be a write lock.
        (stringsIn(scope, first) ?? ["update"]).some((mode) =>
          lockModes.has(mode),
        )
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
            : [value])
            locked.push(...tablesIn(scope, element));
        } else queried(node.expression.expression, locked);
        for (const table of locked.length > 0 ? locked : [unknownTable])
          touch(table, true);
      }
    }
    // A sql.raw or sql.identifier span counts where its template uses it,
    // and so does a const of one only templates use; a template argument is
    // read as one, and a call of a function of this file that returns a
    // template is read where the template stands.
    const argument = isRawCall(node, scope.sqlTags)
      ? node.arguments[0]
      : undefined;
    if (argument) {
      const strings = stringsIn(scope, argument);
      const parent = node.parent;
      // sql.identifier quotes its name.
      const quoted =
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "identifier";
      if (strings)
        for (const text of strings) readSql(quoted ? `"${text}"` : text);
      else if (
        !ts.isTemplateSpan(parent) &&
        !(
          ts.isVariableDeclaration(parent) &&
          ts.isIdentifier(parent.name) &&
          !looseNames.has(parent.name.text)
        ) &&
        !ts.isTemplateExpression(unwrap(argument)) &&
        !returnsTemplate(scope, unwrap(argument))
      )
        touch(unknownTable, false);
    }
    if (isSqlCall(node, "join", scope.sqlTags))
      for (const text of joinTexts(node, 0) ?? []) readSql(text);
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.PlusToken &&
      !(
        ts.isBinaryExpression(node.parent) &&
        node.parent.operatorToken.kind === ts.SyntaxKind.PlusToken
      )
    ) {
      const texts = plusTexts(node);
      if (texts.some((text) => sqlText.test(text)))
        for (const text of texts) readSql(text);
    }
    if (isSqlTag(node))
      for (const text of templateTexts(node.template, true)) readSql(text);
    else if (
      ts.isTemplateExpression(node) &&
      !isSqlTag(node.parent) &&
      sqlText.test(
        node.head.text +
          node.templateSpans.map((span) => ` ? ${span.literal.text}`).join(""),
      )
    )
      for (const text of templateTexts(node, false)) readSql(text);
    else if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      sqlText.test(node.text)
    )
      readSql(node.text);
    // A handle spread into an object (a select list, say) is read whole.
    if (ts.isSpreadAssignment(node)) {
      // A name M5 cannot read is counted where it is written, not here.
      for (const table of tablesSpread(handleAt(scope, node.expression)))
        if (table !== unknownTable) touch(table, false);
    }
    if (ts.isIdentifier(node)) {
      const taken = takenAt(scope, node);
      const table = taken
        ? taken.table()
        : (scope.bound.get(node.text)?.() ??
          heldTaken(scope, node, 0) ??
          handleAt(scope, pickedAt(scope, node)));
      const parent = node.parent;
      const named =
        ts.isImportSpecifier(parent) ||
        ts.isExportSpecifier(parent) ||
        ts.isImportClause(parent) ||
        (ts.isBindingElement(parent) &&
          (parent.name === node || parent.propertyName === node)) ||
        ((ts.isPropertyAccessExpression(parent) ||
          ts.isPropertyAssignment(parent)) &&
          parent.name === node);
      if (table && !named) touch(table, false);
    }
    const member = memberName(node);
    if (
      member !== undefined &&
      (ts.isPropertyAccessExpression(node) ||
        ts.isElementAccessExpression(node))
    ) {
      const base = node.expression;
      const table =
        handleAt(scope, base) ??
        (ts.isIdentifier(base)
          ? spaceAt(scope, base)?.get(member)
          : memberName(base) === "query"
            ? tables.get(member)
            : undefined);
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
 * A file directly under packages/db/src owns nothing, and no folder owns
 * unknownTable.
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
  const scopeOf = fileScopes(files, tables);
  for (const file of Object.keys(files)) {
    if (!isDbProductFile(file)) continue;
    const parts = file.slice(dbSource.length).split("/");
    const folder = parts.length > 1 ? parts[0] : undefined;
    for (const [table, write] of fileTableTouches(scopeOf(file), tables)) {
      if (table !== unknownTable && owners.get(table) === folder) continue;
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
      const table = pair.split(" -> ")[1] ?? "";
      const owner = owners.get(table);
      if (table === unknownTable) {
        problems.push(
          `${pair}: ${kind === "writes" ? "writes" : "reads"} through SQL whose table M5 cannot read (sql.raw or sql.identifier of a value no literal or const gives, or a span where a table name stands); name the table in the SQL, a const or a literal list`,
        );
        continue;
      }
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
