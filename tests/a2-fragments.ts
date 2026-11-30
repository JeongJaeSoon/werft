import { posix } from "node:path";
import * as ts from "typescript";
import { sqlPieces } from "../packages/db/src/sessions/session-fragments.ts";

/**
 * The code that may hand SQL fragments to the sessions domain's commands
 * (A2): every folder of the db package but that domain's own, and its test
 * fixtures. Its files may build a fragment only from SQL text written in the
 * same file, not from a query builder (drizzle renders one as it stands when
 * the statement is built, after any change made to it), and that text
 * neither locks nor writes.
 */
export const fragmentDomains = ["packages/db/src/"];
const kielFolder = "packages/db/src/sessions/";
const fixtureFolder = "packages/db/src/testing/";

/** The functions that make each kind of fragment from a sql template. */
const makers = new Set([
  "condition",
  "joinOn",
  "columns",
  "orderBy",
  "expression",
]);
/** The sessions domain's names that make a kind, called by their own name. */
const kindMakers = new Set([...makers, "sessionAlias", "sourcesColumn"]);
const kinds = new Set([
  "Condition",
  "Join",
  "Columns",
  "Order",
  "Expression",
  "SessionAlias",
  "SourcesColumn",
]);
const sqlTypes = new Set(["SQL", "SQLWrapper", "SQLChunk"]);
/** drizzle's classes whose instances render as SQL text of their own. */
const sqlClasses = new Set([
  "SQL",
  "StringChunk",
  "Name",
  "Param",
  "Placeholder",
  "FakePrimitiveParam",
]);
/** Methods of SQL that give back its own text (`if` may give none). */
const sameText = new Set(["if", "inlineParams", "mapWith", "getSQL"]);
// Past this many spellings of one fragment the check stops and says so.
const spellings = 64;
// A bound value: PostgreSQL reads a parameter, never its text, and drizzle
// leaves out an undefined one. A space stands for both: no word, and the
// text either side stays apart (0-${n}-1 is no comment).
const bound = " ";

// Functions that lock or write: advisory locks, sequences, large objects,
// settings and notifications.
const writingFunctions = String.raw`pg_(?:try_)?advisory\w*|nextval|setval|lo_\w+|lowrite|set_config|pg_notify`;
const lockOrWrite = new RegExp(
  String.raw`\b(?:for\s+(?:no\s+key\s+)?update|for\s+(?:key\s+)?share|nowait|skip\s+locked|${writingFunctions}|insert|update|delete|merge|truncate|lock)\b`,
  "i",
);
const writingFunction = new RegExp(`^(?:${writingFunctions})$`, "i");
// Comments, quoted literals and quoted identifiers are no keyword, except
// the name of a function that locks or writes, quoted; what is left may not
// lock or write, nor end the statement for another.
const sqlCode = (text: string) =>
  sqlPieces(text)
    .map((piece) => {
      if (piece.kind === "code") return piece.text;
      if (piece.kind !== "identifier") return " ";
      const name = piece.text.slice(1, -1).replaceAll('""', '"');
      return writingFunction.test(name) ? ` ${name} ` : '"_"';
    })
    .join("");

export const isFragmentFile = (file: string) =>
  fragmentDomains.some((domain) => file.startsWith(domain)) &&
  !file.startsWith(kielFolder) &&
  !file.startsWith(fixtureFolder) &&
  /\.ts$/.test(file) &&
  !/\.test\.ts$/.test(file);

type Scope = {
  file: string;
  source: ts.SourceFile;
  /** Local name -> the module file (or bare specifier) it was imported from. */
  imports: Map<string, string>;
  /** Local name -> the name its module exports it by. */
  imported: Map<string, string>;
  /** Local names of the fragment makers. */
  makers: Map<string, string>;
  /** Local names of every name of the sessions domain that makes a kind. */
  kindMakers: Map<string, string>;
  /** Local names of the kinds. */
  kinds: Map<string, string>;
  /** Local names of sessions modules imported whole. */
  spaces: Set<string>;
  /** Local names of drizzle's SQL classes -> their own names. */
  sqlClasses: Map<string, string>;
  sqlTags: Set<string>;
  /** The file's type aliases and interfaces. */
  types: Map<string, ts.Node>;
  /** A type another file of `files` declares, by its module and name. */
  typeIn: (from: string, name: string) => TypeFound | undefined;
  /** Whether a module exports a maker or a kind, by any name. */
  passesMakers: (from: string) => boolean;
};

/** A type found, or (`kind`) a kind another file passes on by a name. */
type TypeFound = { scope: Scope; node: ts.Node; kind?: string };

const resolved = (file: string, specifier: string) =>
  specifier.startsWith(".")
    ? posix.join(posix.dirname(file), specifier)
    : specifier;

function scopeOf(
  file: string,
  text: string,
  typeIn: Scope["typeIn"],
  passesMakers: Scope["passesMakers"],
): Scope {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const scope: Scope = {
    file,
    source,
    imports: new Map(),
    imported: new Map(),
    makers: new Map(),
    kindMakers: new Map(),
    kinds: new Map(),
    spaces: new Set(),
    sqlClasses: new Map(),
    sqlTags: new Set(),
    types: new Map(),
    typeIn,
    passesMakers,
  };
  for (const statement of source.statements) {
    if (
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      const specifier = statement.moduleSpecifier.text;
      const from = resolved(file, specifier);
      const bindings = statement.importClause?.namedBindings;
      if (statement.importClause?.name)
        scope.imports.set(statement.importClause.name.text, from);
      if (bindings && ts.isNamespaceImport(bindings)) {
        scope.imports.set(bindings.name.text, from);
        if (from.startsWith(kielFolder)) scope.spaces.add(bindings.name.text);
      } else if (bindings)
        for (const element of bindings.elements) {
          const imported = (element.propertyName ?? element.name).text;
          const local = element.name.text;
          scope.imports.set(local, from);
          scope.imported.set(local, imported);
          if (specifier.startsWith("drizzle-orm") && imported === "sql")
            scope.sqlTags.add(local);
          if (specifier.startsWith("drizzle-orm") && sqlClasses.has(imported))
            scope.sqlClasses.set(local, imported);
          if (!from.startsWith(kielFolder)) continue;
          if (makers.has(imported)) scope.makers.set(local, imported);
          if (kindMakers.has(imported)) scope.kindMakers.set(local, imported);
          if (kinds.has(imported)) scope.kinds.set(local, imported);
        }
    }
    if (ts.isTypeAliasDeclaration(statement))
      scope.types.set(statement.name.text, statement.type);
    if (ts.isInterfaceDeclaration(statement))
      scope.types.set(statement.name.text, statement);
  }
  return scope;
}

const lineOf = (scope: Scope, node: ts.Node) =>
  scope.source.getLineAndCharacterOfPosition(node.getStart(scope.source)).line +
  1;

function unwrap(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node)
    ? unwrap(node.expression)
    : node;
}

const isSqlTemplate = (
  scope: Scope,
  node: ts.Node,
): node is ts.TaggedTemplateExpression =>
  ts.isTaggedTemplateExpression(node) &&
  ts.isIdentifier(node.tag) &&
  scope.sqlTags.has(node.tag.text);

/** Whether a name of the sql tag is used as one: a template's tag, the
 * object of a method called where it stands, a type, or no use at all (an
 * import, a declaration, a property's name). */
function sqlUsedInPlace(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isTaggedTemplateExpression(parent) && parent.tag === node) return true;
  if (
    ts.isPropertyAccessExpression(parent) &&
    parent.expression === node &&
    ts.isCallExpression(parent.parent) &&
    parent.parent.expression === parent
  )
    return true;
  if (
    ts.isImportSpecifier(parent) ||
    ((ts.isPropertyAccessExpression(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isBindingElement(parent)) &&
      parent.name === node) ||
    (ts.isBindingElement(parent) && parent.propertyName === node)
  )
    return true;
  for (let at: ts.Node = parent; !ts.isSourceFile(at); at = at.parent)
    if (ts.isTypeNode(at)) return true;
  return false;
}

/** The name of `sql.<name>(…)`, if the node is a call of one. */
const sqlCall = (scope: Scope, node: ts.Node) =>
  ts.isCallExpression(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  ts.isIdentifier(node.expression.expression) &&
  scope.sqlTags.has(node.expression.expression.text)
    ? node.expression.name.text
    : undefined;

/** The module a call's function comes from, by name or a namespace. */
function calleeFrom(scope: Scope, callee: ts.Expression): string | undefined {
  if (ts.isIdentifier(callee)) return scope.imports.get(callee.text);
  if (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression)
  )
    return scope.imports.get(callee.expression.text);
  return undefined;
}

type Returning =
  | ts.ArrowFunction
  | ts.FunctionExpression
  | ts.FunctionDeclaration
  | ts.MethodDeclaration;
const isReturning = (node: ts.Node): node is Returning =>
  ts.isArrowFunction(node) ||
  ts.isFunctionExpression(node) ||
  ts.isFunctionDeclaration(node) ||
  ts.isMethodDeclaration(node);

/** The expressions a function gives back. */
function returned(node: Returning): ts.Expression[] {
  if (!node.body) return [];
  if (!ts.isBlock(node.body)) return [node.body];
  const found: ts.Expression[] = [];
  const walk = (child: ts.Node) => {
    if (ts.isReturnStatement(child) && child.expression)
      found.push(child.expression);
    // A nested function's returns are its own.
    if (!ts.isFunctionLike(child)) ts.forEachChild(child, walk);
  };
  ts.forEachChild(node.body, walk);
  return found;
}

/**
 * What a name stands for where it is used: the nearest parameter, const,
 * loop variable, name taken apart from either (its binding element), or
 * function of that name in the blocks around it, or the file's.
 */
function declared(at: ts.Node, name: string): ts.Node | undefined {
  const within = (target: ts.BindingName): ts.Node | undefined => {
    if (ts.isIdentifier(target))
      return target.text === name ? target : undefined;
    for (const element of target.elements) {
      if (ts.isOmittedExpression(element)) continue;
      const found = within(element.name);
      if (found) return ts.isIdentifier(found) ? element : found;
    }
    return undefined;
  };
  // A declaration's own name stands for its value; one taken apart, for its
  // binding element.
  const of = (
    declaration: ts.VariableDeclaration | ts.ParameterDeclaration,
  ) => {
    const found = within(declaration.name);
    if (found === undefined || !ts.isIdentifier(found)) return found;
    return ts.isVariableDeclaration(declaration)
      ? (declaration.initializer ?? declaration)
      : declaration;
  };
  for (let node: ts.Node | undefined = at; node; node = node.parent) {
    if (ts.isFunctionLike(node) && node !== at)
      for (const parameter of node.parameters) {
        const found = of(parameter);
        if (found) return found;
      }
    if (
      (ts.isForOfStatement(node) ||
        ts.isForInStatement(node) ||
        ts.isForStatement(node)) &&
      node.initializer !== undefined &&
      ts.isVariableDeclarationList(node.initializer)
    )
      for (const declaration of node.initializer.declarations) {
        const found = of(declaration);
        if (found) return found;
      }
    if (ts.isBlock(node) || ts.isSourceFile(node))
      for (const statement of node.statements) {
        if (
          ts.isFunctionDeclaration(statement) &&
          statement.name?.text === name
        )
          return statement;
        if (ts.isVariableStatement(statement))
          for (const declaration of statement.declarationList.declarations) {
            const found = of(declaration);
            if (found) return found;
          }
      }
  }
  return undefined;
}

/** Whether a name is, where it is used, a unique symbol the file declares. */
function uniqueSymbol(name: ts.Identifier): boolean {
  const found = declared(name, name.text);
  const declaration =
    found && (ts.isVariableDeclaration(found) ? found : found.parent);
  return (
    declaration !== undefined &&
    ts.isVariableDeclaration(declaration) &&
    declaration.type !== undefined &&
    ts.isTypeOperatorNode(declaration.type) &&
    declaration.type.operator === ts.SyntaxKind.UniqueKeyword
  );
}

/**
 * A brand: SQL and a member keyed by a symbol of its own, which only a cast
 * makes (and a cast of this file's is read like a fragment).
 */
const isBrand = (node: ts.Node) =>
  ts.isIntersectionTypeNode(node) &&
  node.types.some(
    (part) =>
      ts.isTypeLiteralNode(part) &&
      part.members.some(
        (member) =>
          member.name !== undefined &&
          ts.isComputedPropertyName(member.name) &&
          ts.isIdentifier(member.name.expression) &&
          uniqueSymbol(member.name.expression),
      ),
  );

/** The name a type reference or an extends clause spells, with the
 * namespace import it is read through, if any. */
function typeRef(type: ts.Node): { space?: string; name: string } | undefined {
  const spelled = ts.isTypeReferenceNode(type)
    ? type.typeName
    : ts.isExpressionWithTypeArguments(type)
      ? type.expression
      : undefined;
  if (spelled === undefined) return undefined;
  if (ts.isIdentifier(spelled)) return { name: spelled.text };
  if (ts.isQualifiedName(spelled) && ts.isIdentifier(spelled.left))
    return { space: spelled.left.text, name: spelled.right.text };
  if (
    ts.isPropertyAccessExpression(spelled) &&
    ts.isIdentifier(spelled.expression)
  )
    return { space: spelled.expression.text, name: spelled.name.text };
  return undefined;
}

/** The type a reference names, through a namespace import too. */
function typeOfRef(
  scope: Scope,
  ref: { space?: string; name: string },
): TypeFound | undefined {
  if (ref.space === undefined) return typeNamed(scope, ref.name);
  const from = scope.imports.get(ref.space);
  if (from === undefined || from.startsWith(kielFolder)) return undefined;
  return scope.typeIn(from, ref.name);
}

/** A type name as the file sees it: its own, or one another file declares. */
function typeNamed(scope: Scope, name: string): TypeFound | undefined {
  const own = scope.types.get(name);
  if (own) return { scope, node: own };
  const from = scope.imports.get(name);
  // The sessions domain's types are its kinds, made only by its functions.
  if (from === undefined || from.startsWith(kielFolder)) return undefined;
  return scope.typeIn(from, scope.imported.get(name) ?? name);
}

/** The type a value's declaration spells, if any; for a name taken apart,
 * the whole's, through the names it is taken from. */
function annotated(
  found: ts.Node | undefined,
  depth = 0,
): ts.TypeNode | undefined {
  let value = found;
  while (
    value &&
    (ts.isBindingElement(value) ||
      ts.isObjectBindingPattern(value) ||
      ts.isArrayBindingPattern(value))
  )
    value = value.parent;
  const declaration =
    value &&
    (ts.isVariableDeclaration(value) || ts.isParameter(value)
      ? value
      : value.parent &&
          (ts.isVariableDeclaration(value.parent) ||
            ts.isParameter(value.parent)) &&
          value.parent.initializer === value
        ? value.parent
        : undefined);
  if (declaration?.type || depth > 8) return declaration?.type;
  const from = declaration?.initializer && unwrap(declaration.initializer);
  return from && ts.isIdentifier(from)
    ? annotated(declared(from, from.text), depth + 1)
    : undefined;
}

/** Whether a value names the sql tag or anything of drizzle's, or calls
 * anything (a query builder, say), itself or through the names of this file
 * it holds: only plain values give a type by typeof. */
function madeWithSql(
  scope: Scope,
  value: ts.Node,
  seen = new Set<ts.Node>(),
): boolean {
  if (seen.has(value)) return false;
  seen.add(value);
  if (ts.isIdentifier(value)) {
    // A property's name is no value.
    const parent = value.parent;
    if (
      (ts.isPropertyAssignment(parent) ||
        ts.isPropertyAccessExpression(parent)) &&
      parent.name === value
    )
      return false;
    if (
      scope.sqlTags.has(value.text) ||
      scope.imports.get(value.text)?.startsWith("drizzle-orm")
    )
      return true;
    const local = declared(value, value.text);
    return (
      local !== undefined && local !== value && madeWithSql(scope, local, seen)
    );
  }
  // A name taken apart: its default and the whole it is taken from.
  if (ts.isBindingElement(value)) {
    let whole: ts.Node = value.parent;
    while (
      ts.isObjectBindingPattern(whole) ||
      ts.isArrayBindingPattern(whole) ||
      ts.isBindingElement(whole)
    )
      whole = whole.parent;
    return (
      (value.initializer !== undefined &&
        madeWithSql(scope, value.initializer, seen)) ||
      (ts.isVariableDeclaration(whole) &&
        whole.initializer !== undefined &&
        madeWithSql(scope, whole.initializer, seen))
    );
  }
  if (ts.isCallExpression(value) || ts.isTaggedTemplateExpression(value))
    return true;
  return (
    ts.forEachChild(value, (child) => madeWithSql(scope, child, seen)) ?? false
  );
}

/** Whether a type, as the files spell it, can be SQL a caller wrote. */
function sqlType(
  scope: Scope,
  type: ts.Node | undefined,
  at: ts.Node,
  seen = new Set<ts.Node>(),
): boolean {
  if (type === undefined || seen.has(type)) return false;
  seen.add(type);
  if (isBrand(type)) return false;
  // typeof a drizzle export: ReturnType<typeof sql>, say.
  if (ts.isTypeQueryNode(type)) {
    let root: ts.EntityName = type.exprName;
    while (ts.isQualifiedName(root)) root = root.left;
    if (scope.imports.get(root.text)?.startsWith("drizzle-orm")) return true;
    // typeof a value of this file: its declared type, or what made it.
    const value = declared(type, root.text);
    if (sqlType(scope, annotated(value), at, seen)) return true;
    if (value && madeWithSql(scope, value)) return true;
  }
  // A name it uses, an interface it extends included.
  const ref = typeRef(type);
  if (ref) {
    // SQL, also under a name it was imported by; any type of drizzle's (a
    // query builder's, a column's) renders as SQL a caller chose.
    if (
      sqlTypes.has(ref.name) ||
      scope.imports.get(ref.space ?? ref.name)?.startsWith("drizzle-orm")
    )
      return true;
    const named = typeOfRef(scope, ref);
    if (named) {
      if (sqlType(named.scope, named.node, named.node, seen)) return true;
    } else if (ref.space === undefined)
      for (let node: ts.Node | undefined = at; node; node = node.parent)
        if (ts.isFunctionLike(node))
          for (const parameter of node.typeParameters ?? [])
            if (parameter.name.text === ref.name)
              return (
                sqlType(scope, parameter.constraint, at, seen) ||
                sqlType(scope, parameter.default, at, seen)
              );
  }
  let found = false;
  ts.forEachChild(type, (child) => {
    found ||= sqlType(scope, child, at, seen);
  });
  return found;
}

/** The kind a type name stands for, through aliases, if any. */
function kindOf(scope: Scope, name: string): string | undefined {
  let at: TypeFound | undefined = { scope, node: scope.source };
  let current = name;
  for (let depth = 0; at && depth < 8; depth++) {
    const kind = at.scope.kinds.get(current);
    if (kind) return kind;
    if (kinds.has(current) && at.scope.types.get(current) === undefined)
      return current;
    at = typeNamed(at.scope, current);
    if (at?.kind !== undefined) return at.kind;
    const node = at?.node;
    if (
      !node ||
      !ts.isTypeReferenceNode(node) ||
      !ts.isIdentifier(node.typeName)
    )
      return undefined;
    current = node.typeName.text;
  }
  return undefined;
}

/** Whether a function is an argument (or in one) of a sessions command,
 * written there or passed by the name of its const or declaration. */
function givenToKiel(scope: Scope, fn: ts.Node): boolean {
  const passed = (start: ts.Node) => {
    let node = start;
    while (
      ts.isPropertyAssignment(node.parent) ||
      ts.isShorthandPropertyAssignment(node.parent) ||
      ts.isObjectLiteralExpression(node.parent) ||
      ts.isArrayLiteralExpression(node.parent)
    )
      node = node.parent;
    const call = node.parent;
    return (
      call !== undefined &&
      ts.isCallExpression(call) &&
      call.arguments.includes(node as ts.Expression) &&
      (calleeFrom(scope, call.expression)?.startsWith(kielFolder) ?? false)
    );
  };
  if (passed(fn)) return true;
  let up = fn.parent;
  while (
    ts.isAsExpression(up) ||
    ts.isSatisfiesExpression(up) ||
    ts.isParenthesizedExpression(up)
  )
    up = up.parent;
  const name = ts.isFunctionDeclaration(fn)
    ? fn.name
    : ts.isVariableDeclaration(up) && ts.isIdentifier(up.name)
      ? up.name
      : undefined;
  if (name === undefined) return false;
  const target = declared(name, name.text);
  if (target === undefined) return false;
  let found = false;
  const walk = (node: ts.Node) => {
    if (found) return;
    if (
      ts.isIdentifier(node) &&
      node !== name &&
      node.text === name.text &&
      !(
        ts.isPropertyAccessExpression(node.parent) && node.parent.name === node
      ) &&
      !(ts.isPropertyAssignment(node.parent) && node.parent.name === node) &&
      declared(node, node.text) === target &&
      passed(node)
    )
      found = true;
    ts.forEachChild(node, walk);
  };
  walk(scope.source);
  return found;
}

type Reading = {
  scope: Scope;
  problems: string[];
  /** The nodes being read, so a name that refers back to one stops. */
  path: Set<ts.Node>;
  /** A fragment's text, where a parameter that is SQL is a problem. */
  fragment: boolean;
  /** The values read so far, against readingSteps. */
  steps: number;
};

function product(reading: Reading, parts: string[][], at: ts.Node): string[] {
  let texts = [""];
  for (const part of parts) {
    const next: string[] = [];
    build: for (const text of texts)
      for (const piece of part) {
        next.push(text + piece);
        if (next.length > spellings) break build;
      }
    if (next.length > spellings) {
      reading.problems.push(
        `${reading.scope.file}:${lineOf(reading.scope, at)}: more than ${spellings} spellings; write fewer branches`,
      );
      return next.slice(0, spellings);
    }
    texts = next;
  }
  return texts;
}

/** What an expression can be, read through names: a node, or null for no SQL. */
type Value = ts.Node | null;
// Past this many steps reading one piece of SQL, the check stops and says so.
const readingSteps = 20_000;

const isSqlValue = (scope: Scope, value: Value): boolean =>
  value !== null &&
  (isSqlTemplate(scope, value) || sqlCall(scope, value) !== undefined);

const unique = (values: Value[]) => [...new Set(values)];

/** A member's name, or undefined for a key computed at run time. */
const keyOf = (name: ts.Node) =>
  ts.isIdentifier(name) ||
  ts.isPrivateIdentifier(name) ||
  ts.isStringLiteralLike(name) ||
  ts.isNumericLiteral(name)
    ? name.text
    : undefined;
/** A member's name, a computed one too when it is a literal or a const of
 * one; null for a key known only at run time, which may be any. */
function keyHere(name: ts.PropertyName): string | null {
  if (!ts.isComputedPropertyName(name)) return keyOf(name) ?? null;
  const expression = unwrap(name.expression);
  const literal = literalKey(expression);
  if (literal !== undefined) return literal;
  if (!ts.isIdentifier(expression)) return null;
  const value = declared(expression, expression.text);
  const declaration = value?.parent;
  return value !== undefined &&
    declaration !== undefined &&
    ts.isVariableDeclaration(declaration) &&
    declaration.initializer === value &&
    ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const
    ? (literalKey(unwrap(value as ts.Expression)) ?? null)
    : null;
}
const literalKey = (key: ts.Expression) =>
  ts.isStringLiteralLike(key) || ts.isNumericLiteral(key)
    ? key.text
    : undefined;

const spelled = (reading: Reading, node: ts.Node) =>
  node.getText(reading.scope.source).replace(/\s+/g, " ");

const notRead = (reading: Reading, at: ts.Node, what: string): Value[] => {
  reading.problems.push(
    `${reading.scope.file}:${lineOf(reading.scope, at)}: ${what} is SQL not read here`,
  );
  return [null];
};

/**
 * The values an expression can be, followed through the file's names
 * (consts, names taken apart from them with their defaults, loop variables,
 * functions), branches, members of object and array literals, `this` in an
 * object's method, calls of the file's functions and of SQL's methods that
 * give back its own text, and the arguments of any other call (drizzle's
 * helpers and builders render theirs). A parameter is a value of its own, whose type
 * is read; a name from the sessions domain, or a plain value, is no SQL.
 */
function valuesOf(reading: Reading, node: ts.Expression): Value[] {
  const inner = unwrap(node);
  if (reading.path.has(inner)) return [null];
  reading.steps += 1;
  if (reading.steps > readingSteps) {
    if (reading.steps === readingSteps + 1)
      reading.problems.push(
        `${reading.scope.file}:${lineOf(reading.scope, inner)}: more than ${readingSteps} steps to read; write fewer branches`,
      );
    return [null];
  }
  reading.path.add(inner);
  try {
    return unique(valuesAt(reading, inner));
  } finally {
    reading.path.delete(inner);
  }
}

function valuesAt(reading: Reading, inner: ts.Expression): Value[] {
  const { scope } = reading;
  if (isSqlValue(scope, inner)) return [inner];
  if (ts.isConditionalExpression(inner))
    return [
      ...valuesOf(reading, inner.whenTrue),
      ...valuesOf(reading, inner.whenFalse),
    ];
  if (
    ts.isBinaryExpression(inner) &&
    [
      ts.SyntaxKind.QuestionQuestionToken,
      ts.SyntaxKind.BarBarToken,
      ts.SyntaxKind.AmpersandAmpersandToken,
    ].includes(inner.operatorToken.kind)
  )
    return [
      ...valuesOf(reading, inner.left),
      ...valuesOf(reading, inner.right),
    ];
  if (ts.isAwaitExpression(inner)) return valuesOf(reading, inner.expression);
  if (ts.isIdentifier(inner)) return namedValues(reading, inner);
  if (inner.kind === ts.SyntaxKind.ThisKeyword) return thisValues(inner);
  if (ts.isPropertyAccessExpression(inner))
    return memberOf(
      reading,
      valuesOf(reading, inner.expression),
      inner.name.text,
      inner,
    );
  if (ts.isElementAccessExpression(inner))
    return memberOf(
      reading,
      valuesOf(reading, inner.expression),
      literalKey(inner.argumentExpression),
      inner,
    );
  if (ts.isCallExpression(inner)) {
    const callee = unwrap(inner.expression);
    // A query builder's lock: drizzle renders it in the builder's SQL.
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === "for") {
      reading.problems.push(
        `${scope.file}:${lineOf(scope, inner)}: a query builder locks (.for)`,
      );
      return [null];
    }
    // A method of SQL that gives back its text, or (`if`) none.
    if (ts.isPropertyAccessExpression(callee) && sameText.has(callee.name.text))
      return valuesOf(reading, callee.expression).flatMap((value) =>
        isSqlValue(scope, value)
          ? callee.name.text === "if"
            ? [value, null]
            : [value]
          : calledOf(
              reading,
              memberOf(reading, [value], callee.name.text, inner),
            ),
      );
    // A call of what is not the file's own function (a package's or a
    // builder's method, a global) may render its arguments: they are read.
    const callees = valuesOf(reading, callee);
    const called = calledOf(reading, callees);
    // Its arguments are read too: what it gives back may hold them, under
    // its parameters' names.
    const handed = inner.arguments.flatMap((argument) =>
      ts.isSpreadElement(argument)
        ? notRead(reading, argument, spelled(reading, argument))
        : valuesOf(reading, argument),
    );
    if (callees.some((value) => value !== null && isReturning(value)))
      return [...called, ...handed];
    // A method of anything else is refused: it may be a query builder's,
    // which drizzle renders as the builder stands when the statement is
    // built, after any change made to it in place (a `.for` anywhere), and
    // what it gives back cannot be told here.
    if (
      ts.isPropertyAccessExpression(callee) ||
      ts.isElementAccessExpression(callee)
    )
      reading.problems.push(
        `${scope.file}:${lineOf(scope, inner)}: a method call is no SQL written here (a query builder's, say)`,
      );
    return [...called, ...handedOn(reading, handed, inner)];
  }
  return [inner];
}

/**
 * The values an argument hands a call that may render it: a function's by
 * what it gives back (drizzle calls a `where` callback), an object's by its
 * members (a `select` field list).
 */
function handedOn(reading: Reading, values: Value[], at: ts.Node): Value[] {
  const seen = new Set<Value>();
  const found: Value[] = [];
  const open = (next: Value[]) => {
    for (const value of next) {
      if (seen.has(value)) continue;
      seen.add(value);
      if (value !== null && isReturning(value))
        open(calledOf(reading, [value]));
      else if (
        value !== null &&
        ts.isObjectLiteralExpression(value) &&
        !value.properties.some(
          (property) =>
            property.name !== undefined && keyOf(property.name) === "getSQL",
        )
      )
        open(memberOf(reading, [value], undefined, at));
      else found.push(value);
    }
  };
  open(values);
  return found;
}

/** The object `this` is in a method of an object literal, if it is one. */
function thisValues(node: ts.Node): Value[] {
  for (let at = node.parent; at; at = at.parent) {
    if (!ts.isFunctionLike(at) || ts.isArrowFunction(at)) continue;
    const holder = ts.isMethodDeclaration(at) ? at.parent : at.parent?.parent;
    return holder && ts.isObjectLiteralExpression(holder) ? [holder] : [null];
  }
  return [null];
}

function namedValues(reading: Reading, name: ts.Identifier): Value[] {
  const { scope, problems } = reading;
  const from = scope.imports.get(name.text);
  if (from !== undefined) {
    // The sessions domain's own SQL; a value from a package.
    if (from.startsWith(kielFolder) || !from.startsWith("packages/"))
      return [null];
    problems.push(
      `${scope.file}:${lineOf(scope, name)}: ${name.text} from ${from} is SQL not written here`,
    );
    return [null];
  }
  const local = declared(name, name.text);
  if (local === undefined) return [null];
  // A let can hold something else by the time it is read.
  let declaration: ts.Node = ts.isExpression(local) ? local.parent : local;
  while (
    ts.isBindingElement(declaration) ||
    ts.isObjectBindingPattern(declaration) ||
    ts.isArrayBindingPattern(declaration)
  )
    declaration = declaration.parent;
  if (
    ts.isVariableDeclaration(declaration) &&
    (declaration.parent.flags & ts.NodeFlags.Const) === 0
  )
    problems.push(
      `${scope.file}:${lineOf(scope, name)}: ${name.text} is not a const: write it once, with const`,
    );
  // An object or array whose members change can hold something else too.
  if (
    (ts.isObjectLiteralExpression(local) ||
      ts.isArrayLiteralExpression(local)) &&
    changedLiterals(scope.source).has(local)
  )
    problems.push(
      `${scope.file}:${lineOf(scope, name)}: what is read here is changed after it is made (a member written, push and the like): build it once`,
    );
  if (ts.isBindingElement(local)) return takenApart(reading, local);
  if (ts.isVariableDeclaration(local)) {
    // A loop's variable: an element of what it walks.
    const loop = local.parent.parent;
    return ts.isForOfStatement(loop)
      ? memberOf(reading, valuesOf(reading, loop.expression), undefined, name)
      : [null];
  }
  if (ts.isExpression(local)) return valuesOf(reading, local);
  return [local];
}

/**
 * The values a name taken apart (`const { a: { b } = c } = x`) can be: the
 * member at each step, or that step's default.
 */
function takenApart(reading: Reading, element: ts.BindingElement): Value[] {
  const steps: ts.BindingElement[] = [];
  let node: ts.Node = element;
  while (ts.isBindingElement(node)) {
    if (node.dotDotDotToken)
      return notRead(reading, element, `...${spelled(reading, node.name)}`);
    steps.unshift(node);
    node = node.parent.parent;
  }
  // A parameter's: its type is read.
  let values: Value[] = [null];
  if (ts.isParameter(node)) values = [node];
  else if (ts.isVariableDeclaration(node)) {
    const loop = node.parent.parent;
    if (node.initializer) values = valuesOf(reading, node.initializer);
    else if (ts.isForOfStatement(loop))
      values = memberOf(
        reading,
        valuesOf(reading, loop.expression),
        undefined,
        element,
      );
  }
  for (const step of steps) {
    const pattern = step.parent;
    values = memberOf(
      reading,
      values,
      ts.isObjectBindingPattern(pattern)
        ? keyOf(step.propertyName ?? step.name)
        : String(pattern.elements.indexOf(step)),
      element,
    );
    if (step.initializer)
      values = unique([...values, ...valuesOf(reading, step.initializer)]);
  }
  return values;
}

const changed = new WeakMap<ts.SourceFile, Set<ts.Node>>();
const changers = new Set([
  "push",
  "pop",
  "shift",
  "unshift",
  "splice",
  "sort",
  "reverse",
  "fill",
  "copyWithin",
]);

/** The values a file's names are made with that it changes later: a member
 * written or deleted, an array method that changes it (push, say), Object.assign
 * onto it; through the names it is passed on by. */
function changedLiterals(source: ts.SourceFile): Set<ts.Node> {
  const known = changed.get(source);
  if (known) return known;
  const found = new Set<ts.Node>();
  const calls: ts.CallExpression[] = [];
  const gather = (node: ts.Node) => {
    if (ts.isCallExpression(node)) calls.push(node);
    ts.forEachChild(node, gather);
  };
  gather(source);
  // A parameter of a function of this file: what its calls here hand it.
  const handed = new Set<ts.Node>();
  const handedTo = (parameter: ts.ParameterDeclaration): ts.Expression[] => {
    if (handed.has(parameter)) return [];
    handed.add(parameter);
    const fn = parameter.parent;
    const index = fn.parameters.indexOf(parameter);
    const holder = ts.isFunctionDeclaration(fn)
      ? fn
      : ts.isVariableDeclaration(fn.parent)
        ? fn.parent
        : undefined;
    const name = holder?.name;
    if (!name || !ts.isIdentifier(name)) return [];
    return calls.flatMap((call) => {
      const callee = unwrap(call.expression);
      if (!ts.isIdentifier(callee) || callee.text !== name.text) return [];
      const target = declared(callee, callee.text);
      if (target !== fn && target !== holder) return [];
      const argument = call.arguments[index];
      return argument ? [argument] : [];
    });
  };
  // What a value is made with, nested objects and arrays too, and the
  // values of this file's names it holds.
  const marked = new Set<ts.Node>();
  const markAll = (node: ts.Node) => {
    if (marked.has(node)) return;
    marked.add(node);
    if (ts.isObjectLiteralExpression(node) || ts.isArrayLiteralExpression(node))
      found.add(node);
    if (ts.isIdentifier(node)) {
      const parent = node.parent;
      if (
        (ts.isPropertyAssignment(parent) ||
          ts.isPropertyAccessExpression(parent)) &&
        parent.name === node
      )
        return;
      const local = declared(node, node.text);
      if (local && local !== node && ts.isExpression(local)) markAll(local);
      return;
    }
    if (!ts.isFunctionLike(node)) ts.forEachChild(node, markAll);
  };
  const mark = (target: ts.Expression) => {
    let root = unwrap(target);
    while (
      ts.isPropertyAccessExpression(root) ||
      ts.isElementAccessExpression(root)
    )
      root = unwrap(root.expression);
    // An object or array written in place (a call's argument, say): it and
    // the values of the names it holds.
    if (ts.isObjectLiteralExpression(root) || ts.isArrayLiteralExpression(root))
      markAll(root);
    for (let depth = 0; ts.isIdentifier(root) && depth < 8; depth++) {
      let local = declared(root, root.text);
      if (local === undefined || local === root) return;
      if (ts.isParameter(local)) {
        for (const argument of handedTo(local)) mark(argument);
        return;
      }
      found.add(local);
      // A name taken apart: all of what it is taken from.
      if (ts.isBindingElement(local)) {
        let whole: ts.Node = local.parent;
        while (
          ts.isObjectBindingPattern(whole) ||
          ts.isArrayBindingPattern(whole) ||
          ts.isBindingElement(whole)
        )
          whole = whole.parent;
        if (ts.isParameter(whole)) {
          for (const argument of handedTo(whole)) mark(argument);
          return;
        }
        if (!ts.isVariableDeclaration(whole) || !whole.initializer) return;
        local = whole.initializer;
      }
      if (!ts.isExpression(local)) return;
      markAll(local);
      // A name for a member of another: that other, all of it.
      root = unwrap(local);
      while (
        ts.isPropertyAccessExpression(root) ||
        ts.isElementAccessExpression(root)
      )
        root = unwrap(root.expression);
    }
  };
  const member = (node: ts.Expression) => {
    const target = unwrap(node);
    if (
      ts.isPropertyAccessExpression(target) ||
      ts.isElementAccessExpression(target)
    )
      mark(target);
  };
  const walk = (node: ts.Node) => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    )
      member(node.left);
    else if (ts.isDeleteExpression(node)) member(node.expression);
    else if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken ||
        node.operator === ts.SyntaxKind.MinusMinusToken)
    )
      member(node.operand);
    else if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression);
      if (ts.isPropertyAccessExpression(callee)) {
        const object = unwrap(callee.expression);
        if (ts.isIdentifier(object) && object.text === "Object") {
          if (
            ["assign", "defineProperty", "defineProperties"].includes(
              callee.name.text,
            ) &&
            node.arguments[0]
          )
            mark(node.arguments[0]);
        } else if (changers.has(callee.name.text)) mark(callee.expression);
      }
    }
    ts.forEachChild(node, walk);
  };
  walk(source);
  changed.set(source, found);
  return found;
}

/** The values of a member of each value; `key` undefined is any member. */
function memberOf(
  reading: Reading,
  values: Value[],
  key: string | undefined,
  at: ts.Node,
): Value[] {
  const { scope } = reading;
  return values.flatMap((value): Value[] => {
    if (value === null) return [null];
    if (ts.isParameter(value)) return [value];
    if (
      (ts.isObjectLiteralExpression(value) ||
        ts.isArrayLiteralExpression(value)) &&
      changedLiterals(scope.source).has(value)
    )
      reading.problems.push(
        `${scope.file}:${lineOf(scope, at)}: what is read here is changed after it is made (a member written, push and the like): build it once`,
      );
    if (ts.isObjectLiteralExpression(value)) {
      // Its own member, and what each spread in it may bring (whichever
      // wins, all are read).
      const membersIn = (
        object: ts.ObjectLiteralExpression,
        seen: Set<ts.Node>,
      ): Value[] | undefined => {
        if (seen.has(object)) return undefined;
        seen.add(object);
        let named = false;
        const values: Value[] = [];
        for (const property of object.properties) {
          if (ts.isSpreadAssignment(property)) {
            for (const spread of valuesOf(reading, property.expression)) {
              if (spread === null) continue;
              const inner = ts.isObjectLiteralExpression(spread)
                ? membersIn(spread, seen)
                : ts.isParameter(spread)
                  ? [spread]
                  : notRead(reading, at, "a spread object");
              if (inner === undefined) continue;
              named = true;
              values.push(...inner);
            }
            continue;
          }
          if (
            key !== undefined &&
            (property.name === undefined ||
              ![key, null].includes(keyHere(property.name)))
          )
            continue;
          named = true;
          values.push(
            ...(ts.isPropertyAssignment(property)
              ? valuesOf(reading, property.initializer)
              : ts.isShorthandPropertyAssignment(property)
                ? valuesOf(reading, property.name)
                : ts.isMethodDeclaration(property)
                  ? [property]
                  : notRead(reading, at, spelled(reading, at))),
          );
        }
        return named ? values : undefined;
      };
      return (
        membersIn(value, new Set()) ??
        notRead(reading, at, spelled(reading, at))
      );
    }
    if (ts.isArrayLiteralExpression(value)) {
      if (key !== undefined && !/^\d+$/.test(key))
        return notRead(reading, at, spelled(reading, at));
      const elements =
        key === undefined ? value.elements : [value.elements[Number(key)]];
      return elements.flatMap((element) =>
        element === undefined
          ? [null]
          : ts.isSpreadElement(element)
            ? notRead(reading, at, spelled(reading, element))
            : valuesOf(reading, element),
      );
    }
    if (isReturning(value)) return notRead(reading, at, spelled(reading, at));
    // What a method of SQL (or of a builder that holds it) gives may render
    // it: the same text is read.
    if (isSqlValue(scope, value)) return [value];
    return [null];
  });
}

/** Whether a block can end with no value: no closing return or throw, or a bare return. */
function fallsThrough(block: ts.Block): boolean {
  const last = block.statements.at(-1);
  if (
    last === undefined ||
    !(ts.isReturnStatement(last) || ts.isThrowStatement(last))
  )
    return true;
  let bare = false;
  const walk = (child: ts.Node) => {
    if (ts.isReturnStatement(child) && !child.expression) bare = true;
    if (!ts.isFunctionLike(child)) ts.forEachChild(child, walk);
  };
  ts.forEachChild(block, walk);
  return bare;
}

/** The values a call of each value gives back. */
function calledOf(reading: Reading, callees: Value[]): Value[] {
  return callees.flatMap((value): Value[] => {
    if (value === null) return [null];
    if (ts.isParameter(value)) return [value];
    if (isReturning(value)) {
      // A block may end, or return, with no value.
      const ends =
        value.body !== undefined &&
        ts.isBlock(value.body) &&
        fallsThrough(value.body);
      return [
        ...(ends || returned(value).length === 0 ? [null] : []),
        ...returned(value).flatMap((part) => valuesOf(reading, part)),
      ];
    }
    if (isSqlValue(reading.scope, value)) return [value];
    return [null];
  });
}

/**
 * Every spelling a piece of SQL renders to, as PostgreSQL gets it: its
 * template's text and that of the values it is made of (see valuesOf), with
 * sql.raw and sql.identifier literals, sql.join lists, lists and objects
 * with getSQL, joined as drizzle joins them; a bound value is no text.
 * `problems` gets each part that is SQL from another file of the fragment
 * domains, that cannot be read, or (in a fragment) a parameter that can be
 * SQL.
 */
function textOf(reading: Reading, node: ts.Expression): string[] {
  return textOfValues(reading, valuesOf(reading, node), node);
}

function textOfValues(reading: Reading, values: Value[], use: ts.Node) {
  const texts = values.flatMap((value) => {
    if (value === null) return [bound];
    if (ts.isParameter(value)) {
      parameterRead(reading, value, use);
      return [bound];
    }
    if (reading.path.has(value)) return [bound];
    reading.path.add(value);
    try {
      return valueText(reading, value);
    } finally {
      reading.path.delete(value);
    }
  });
  return product(reading, [[...new Set(texts)]], use);
}

function valueText(reading: Reading, value: ts.Node): string[] {
  const { scope, problems } = reading;
  const at = `${scope.file}:${lineOf(scope, value)}`;
  if (isSqlTemplate(scope, value)) {
    const template = value.template;
    if (ts.isNoSubstitutionTemplateLiteral(template)) return [template.text];
    return product(
      reading,
      [
        [template.head.text],
        ...template.templateSpans.flatMap((span) => [
          textOf(reading, span.expression),
          [span.literal.text],
        ]),
      ],
      value,
    );
  }
  const call = sqlCall(scope, value);
  if (call !== undefined) {
    const [first, second] = (value as ts.CallExpression).arguments;
    if (call === "raw" || call === "identifier") {
      if (!first || !ts.isStringLiteralLike(first)) {
        problems.push(`${at}: sql.${call} of text not written here`);
        return [""];
      }
      return [
        call === "raw" ? first.text : `"${first.text.replaceAll('"', '""')}"`,
      ];
    }
    if (call === "empty" || call === "placeholder") return [bound];
    // A param's value is bound, unless it is SQL, which drizzle renders; an
    // encoder of its own may make SQL of any value.
    if (call === "param") {
      if (second !== undefined) {
        problems.push(`${at}: sql.param with an encoder is SQL not read here`);
        return [""];
      }
      return first ? textOf(reading, first) : [bound];
    }
    if (call === "join") {
      if (
        !first ||
        !ts.isArrayLiteralExpression(first) ||
        first.elements.some(ts.isSpreadElement)
      ) {
        problems.push(`${at}: sql.join of a list not written here`);
        return [""];
      }
      const between = second ? textOf(reading, second) : [""];
      return product(
        reading,
        first.elements.flatMap((element, index) => [
          ...(index > 0 ? [between] : []),
          textOf(reading, element),
        ]),
        value,
      );
    }
    problems.push(`${at}: sql.${call} is SQL not read here`);
    return [""];
  }
  // A list: drizzle renders it in parentheses, its items comma separated.
  if (ts.isArrayLiteralExpression(value)) {
    if (value.elements.some(ts.isSpreadElement)) {
      problems.push(`${at}: a spread list is SQL not read here`);
      return [""];
    }
    return product(
      reading,
      [
        ["("],
        ...value.elements.flatMap((element, index) => [
          ...(index > 0 ? [[", "]] : []),
          textOf(reading, element),
        ]),
        [")"],
      ],
      value,
    );
  }
  // An object with getSQL: drizzle renders what it gives back.
  if (ts.isObjectLiteralExpression(value)) {
    const getters = gettersOf(reading, value, value, new Set());
    if (getters.length > 0)
      return textOfValues(reading, calledOf(reading, getters), value);
  }
  return [bound];
}

/** Whether a node uses `this` anywhere in it. */
function readsThis(node: ts.Node): boolean {
  return (
    node.kind === ts.SyntaxKind.ThisKeyword ||
    (ts.forEachChild(node, (child) => readsThis(child) || undefined) ?? false)
  );
}

/** The getSQL an object literal may hold, its own or one a spread of an
 * object copies in (every one, whichever wins); a spread of anything else
 * is not read. */
function gettersOf(
  reading: Reading,
  object: ts.ObjectLiteralExpression,
  use: ts.Node,
  seen: Set<ts.Node>,
  fromSpread = false,
): Value[] {
  if (seen.has(object)) return [];
  seen.add(object);
  const getters = object.properties.filter(
    (property) =>
      property.name !== undefined && keyOf(property.name) === "getSQL",
  );
  const own =
    getters.length > 0 ? memberOf(reading, [object], "getSQL", use) : [];
  // A copied getSQL is called on the copy, whose members are not read: one
  // that reads `this`, in the function it names too, is refused.
  if (fromSpread && own.some((value) => value !== null && readsThis(value)))
    notRead(reading, use, "this in a copied getSQL");
  const copied = object.properties.flatMap((property): Value[] => {
    if (!ts.isSpreadAssignment(property)) return [];
    return valuesOf(reading, property.expression).flatMap((spread) => {
      if (spread === null) return [];
      if (ts.isParameter(spread)) {
        parameterRead(reading, spread, use);
        return [];
      }
      if (ts.isObjectLiteralExpression(spread))
        return gettersOf(reading, spread, use, seen, true);
      notRead(reading, use, "a spread object");
      return [];
    });
  });
  return [...own, ...copied];
}

/** Whether a type is, or holds, unknown, any, object or {}, through the
 * names it uses. */
function loose(
  scope: Scope,
  type: ts.Node,
  seen = new Set<ts.Node>(),
): boolean {
  if (seen.has(type)) return false;
  seen.add(type);
  // object and {} take SQL too.
  if (
    type.kind === ts.SyntaxKind.UnknownKeyword ||
    type.kind === ts.SyntaxKind.AnyKeyword ||
    type.kind === ts.SyntaxKind.ObjectKeyword ||
    (ts.isTypeLiteralNode(type) && type.members.length === 0)
  )
    return true;
  // typeof a value of this file: its declared type.
  if (ts.isTypeQueryNode(type)) {
    let root: ts.EntityName = type.exprName;
    while (ts.isQualifiedName(root)) root = root.left;
    const declaredType = annotated(declared(type, root.text));
    if (declaredType && loose(scope, declaredType, seen)) return true;
  }
  // A name it uses, an interface it extends included.
  const ref = typeRef(type);
  const named = ref && typeOfRef(scope, ref);
  if (named && loose(named.scope, named.node, seen)) return true;
  let found = false;
  ts.forEachChild(type, (child) => {
    found ||= loose(scope, child, seen);
  });
  return found;
}

/** In a fragment, a parameter read at `use` may not be SQL, untyped, nor
 * of a type that holds unknown, any, object or {}. */
function parameterRead(
  reading: Reading,
  parameter: ts.ParameterDeclaration,
  use: ts.Node,
) {
  const { scope, problems } = reading;
  if (!reading.fragment) return;
  const at = `${scope.file}:${lineOf(scope, use)}`;
  const name = spelled(reading, parameter.name);
  if (sqlType(scope, parameter.type, parameter))
    problems.push(
      `${at}: ${name} is a parameter that can be SQL: take a kind the sessions domain makes`,
    );
  else if (
    parameter.type === undefined &&
    !givenToKiel(scope, parameter.parent)
  )
    problems.push(
      `${at}: ${name} is a parameter with no type: give it one that is not SQL`,
    );
  else if (parameter.type !== undefined && loose(scope, parameter.type))
    problems.push(
      `${at}: ${name} is a parameter that can be anything (unknown, any, object): give it a type that is not SQL`,
    );
}

/** The ways a file of the fragment domains breaks the rules above. */
/**
 * Whether a name is used as a value: not as a type, an implemented or
 * extended interface, or the class an instanceof asks after.
 */
function valueUse(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isExpressionWithTypeArguments(parent)) {
    const clause = parent.parent;
    return (
      ts.isHeritageClause(clause) &&
      clause.token === ts.SyntaxKind.ExtendsKeyword &&
      ts.isClassLike(clause.parent)
    );
  }
  if (ts.isTypeNode(parent) || ts.isQualifiedName(parent)) return false;
  return !(
    ts.isBinaryExpression(parent) &&
    parent.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword &&
    parent.right === node
  );
}

function fragmentFileProblems(scope: Scope): string[] {
  const { file } = scope;
  const problems: string[] = [];
  const check = (node: ts.Expression, what: string, fragment: boolean) => {
    const reading: Reading = {
      scope,
      problems,
      path: new Set(),
      fragment,
      steps: 0,
    };
    for (const spelling of textOf(reading, node)) {
      const code = sqlCode(spelling);
      const word = (
        lockOrWrite.exec(code)?.[0] ?? (code.includes(";") ? ";" : undefined)
      )?.replace(/\s+/g, " ");
      if (word !== undefined) {
        problems.push(
          `${file}:${lineOf(scope, node)}: ${what} locks or writes (${word})`,
        );
        return;
      }
    }
  };
  const intoKiel = (node: ts.Expression | undefined) =>
    node !== undefined &&
    ts.isStringLiteralLike(node) &&
    resolved(file, node.text).startsWith(kielFolder);
  // Whether an expression can be SQL as written here (to append to): SQL
  // of this file, or a parameter of any type, since what it is given may be
  // SQL (a sessions command hands its callbacks some).
  const sqlHere = (node: ts.Expression): boolean =>
    valuesOf(
      { scope, problems: [], path: new Set(), fragment: false, steps: 0 },
      node,
    ).some(
      (value) =>
        isSqlValue(scope, value) || (value !== null && ts.isParameter(value)),
    );
  const visit = (node: ts.Node) => {
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
      const name =
        ts.isTypeReferenceNode(node.type) && ts.isIdentifier(node.type.typeName)
          ? node.type.typeName.text
          : undefined;
      const kind = name === undefined ? undefined : kindOf(scope, name);
      const local = name === undefined ? undefined : typeNamed(scope, name);
      if (name !== undefined && kind !== undefined)
        problems.push(
          `${file}:${lineOf(scope, node)}: a cast to ${name === kind ? name : `${name}, ${kind} by another name`}; make it with its function`,
        );
      else if (name !== undefined && local !== undefined) {
        if (isBrand(local.node))
          // A brand is made like a fragment: its text is read.
          check(node.expression, `the ${name} made here`, true);
        else if (sqlType(local.scope, local.node, local.node))
          problems.push(
            `${file}:${lineOf(scope, node)}: a cast to ${name}, SQL by another name`,
          );
      }
    }
    if (ts.isImportSpecifier(node)) {
      const imported = (node.propertyName ?? node.name).text;
      const declaration = node.parent.parent.parent;
      const from = ts.isStringLiteral(declaration.moduleSpecifier)
        ? resolved(file, declaration.moduleSpecifier.text)
        : "";
      if (
        (kindMakers.has(imported) || kinds.has(imported)) &&
        !from.startsWith(kielFolder)
      )
        problems.push(
          `${file}:${lineOf(scope, node)}: ${imported} comes only from the sessions domain`,
        );
      else if (kindMakers.has(imported) && node.propertyName)
        problems.push(
          `${file}:${lineOf(scope, node)}: ${imported} is imported by its own name`,
        );
    }
    if (ts.isExportSpecifier(node)) {
      const exported = (node.propertyName ?? node.name).text;
      if (
        kindMakers.has(exported) ||
        kinds.has(exported) ||
        scope.kindMakers.has(exported) ||
        kindOf(scope, exported) !== undefined
      )
        problems.push(
          `${file}:${lineOf(scope, node)}: ${exported} is not passed on from here`,
        );
    }
    if (
      ts.isExportDeclaration(node) &&
      (!node.exportClause || ts.isNamespaceExport(node.exportClause)) &&
      node.moduleSpecifier !== undefined &&
      intoKiel(node.moduleSpecifier) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      scope.passesMakers(resolved(file, node.moduleSpecifier.text))
    )
      problems.push(
        `${file}:${lineOf(scope, node)}: an export of the whole sessions domain passes its makers on`,
      );
    // The sql tag is read as a tag and as its methods called where they
    // stand; taken apart, held or passed, what it makes is not read.
    if (
      ts.isIdentifier(node) &&
      scope.sqlTags.has(node.text) &&
      !sqlUsedInPlace(node)
    )
      problems.push(
        `${file}:${lineOf(scope, node)}: sql is used other than as a tag or a method called where it stands`,
      );
    // Only a sql tag imported by name is read as one.
    if (
      ts.isNamespaceImport(node) &&
      ts.isStringLiteral(node.parent.parent.moduleSpecifier) &&
      node.parent.parent.moduleSpecifier.text.startsWith("drizzle-orm")
    )
      problems.push(
        `${file}:${lineOf(scope, node)}: import sql from drizzle-orm by its name, so the fragment check reads it`,
      );
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      intoKiel(node.arguments[0])
    )
      problems.push(
        `${file}:${lineOf(scope, node)}: the sessions domain is imported by name, not at run time`,
      );
    // SQL made by its class is text no sql template here holds.
    if (
      ts.isIdentifier(node) &&
      scope.sqlClasses.has(node.text) &&
      !ts.isImportSpecifier(node.parent) &&
      valueUse(node)
    )
      problems.push(
        `${file}:${lineOf(scope, node)}: ${scope.sqlClasses.get(node.text)} from drizzle-orm makes SQL not written in a sql template`,
      );
    const named =
      ts.isIdentifier(node) &&
      (ts.isPropertyAssignment(node.parent) ||
        ts.isPropertyAccessExpression(node.parent) ||
        ts.isPropertyDeclaration(node.parent) ||
        ts.isPropertySignature(node.parent) ||
        ts.isMethodDeclaration(node.parent)) &&
      node.parent.name === node;
    if (
      ts.isIdentifier(node) &&
      !named &&
      !ts.isImportSpecifier(node.parent) &&
      !ts.isExportSpecifier(node.parent)
    ) {
      const parent = node.parent;
      const called = ts.isCallExpression(parent) && parent.expression === node;
      const maker = scope.kindMakers.get(node.text);
      if (maker !== undefined && !called)
        problems.push(
          `${file}:${lineOf(scope, node)}: ${maker} is only called, by its own name`,
        );
      if (
        scope.spaces.has(node.text) &&
        !ts.isNamespaceImport(parent) &&
        !(ts.isPropertyAccessExpression(parent) && parent.expression === node)
      )
        problems.push(
          `${file}:${lineOf(scope, node)}: ${node.text} is used only for its members`,
        );
      if (
        scope.spaces.has(node.text) &&
        ts.isPropertyAccessExpression(parent) &&
        kindMakers.has(parent.name.text)
      )
        problems.push(
          `${file}:${lineOf(scope, node)}: ${parent.name.text} is imported by name, not taken from ${node.text}`,
        );
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "append" &&
      sqlHere(node.expression.expression)
    )
      problems.push(
        `${file}:${lineOf(scope, node)}: SQL is written whole, not appended to`,
      );
    if (ts.isCallExpression(node)) {
      const maker = ts.isIdentifier(node.expression)
        ? scope.makers.get(node.expression.text)
        : undefined;
      if (maker !== undefined) {
        const [argument, ...rest] = node.arguments;
        if (
          argument === undefined ||
          rest.length > 0 ||
          !isSqlTemplate(scope, unwrap(argument))
        )
          problems.push(
            `${file}:${lineOf(scope, node)}: ${maker} takes a sql template written in its call`,
          );
        else check(argument, `the ${maker} fragment`, true);
      } else if (calleeFrom(scope, node.expression)?.startsWith(kielFolder)) {
        // SQL written here for a sessions function: the names it refers to.
        const inline = (child: ts.Node) => {
          if (isSqlTemplate(scope, child)) {
            check(
              child,
              `SQL given to ${node.expression.getText(scope.source)}`,
              false,
            );
            return;
          }
          if (!ts.isCallExpression(child) || !ts.isIdentifier(child.expression))
            ts.forEachChild(child, inline);
        };
        for (const argument of node.arguments) inline(argument);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(scope.source);
  return [...new Set(problems)];
}

/**
 * The problems of each fragment domain file in `files`; the other files
 * there are read for the types the fragment files import.
 */
export function fragmentProblems(files: Record<string, string>): string[] {
  const scopes = new Map<string, Scope>();
  const scopeAt = (file: string): Scope | undefined => {
    const text = files[file];
    if (text === undefined) return undefined;
    let scope = scopes.get(file);
    if (!scope) {
      scope = scopeOf(file, text, typeIn, passesMakers);
      scopes.set(file, scope);
    }
    return scope;
  };
  // A type a module exports: its own alias or interface, or one it passes on.
  const typeIn = (
    from: string,
    name: string,
    depth = 0,
  ): TypeFound | undefined => {
    const file = [from, `${from}.ts`, `${from}/index.ts`].find(
      (path) => path in files,
    );
    const scope = file === undefined ? undefined : scopeAt(file);
    if (!scope || depth > 8) return undefined;
    const own = scope.types.get(name);
    if (own) return { scope, node: own };
    // A kind of the sessions domain, by whatever name it is passed on.
    const kindFrom = (node: ts.Node, kind: string) =>
      kinds.has(kind) ? { scope, node, kind } : undefined;
    for (const statement of scope.source.statements) {
      if (!ts.isExportDeclaration(statement)) continue;
      const clause = statement.exportClause;
      if (!statement.moduleSpecifier) {
        // One of the module's own names, imported from another.
        if (clause && ts.isNamedExports(clause))
          for (const element of clause.elements) {
            if (element.name.text !== name) continue;
            const local = (element.propertyName ?? element.name).text;
            const mine = scope.types.get(local);
            if (mine) return { scope, node: mine };
            const from = scope.imports.get(local);
            const imported = scope.imported.get(local) ?? local;
            if (from === undefined) return undefined;
            return from.startsWith(kielFolder)
              ? kindFrom(element, imported)
              : typeIn(from, imported, depth + 1);
          }
        continue;
      }
      if (!ts.isStringLiteral(statement.moduleSpecifier)) continue;
      const next = resolved(scope.file, statement.moduleSpecifier.text);
      if (!clause) {
        if (next.startsWith(kielFolder)) {
          const found = kindFrom(statement, name);
          if (found) return found;
          continue;
        }
        const found = typeIn(next, name, depth + 1);
        if (found) return found;
      } else if (ts.isNamedExports(clause))
        for (const element of clause.elements)
          if (element.name.text === name) {
            const imported = (element.propertyName ?? element.name).text;
            return next.startsWith(kielFolder)
              ? kindFrom(element, imported)
              : typeIn(next, imported, depth + 1);
          }
    }
    return undefined;
  };
  const moduleScope = (from: string) => {
    const file = [from, `${from}.ts`, `${from}/index.ts`].find(
      (path) => path in files,
    );
    return file === undefined ? undefined : scopeAt(file);
  };
  const passed = (name: string) => kindMakers.has(name) || kinds.has(name);
  const exportTarget = (scope: Scope, statement: ts.ExportDeclaration) =>
    statement.moduleSpecifier !== undefined &&
    ts.isStringLiteral(statement.moduleSpecifier)
      ? resolved(scope.file, statement.moduleSpecifier.text)
      : undefined;
  // Whether module `from` exports `name` as a maker or a kind: by that
  // name, or as another name it takes from a module, renamed or passed on
  // whole. A name from a module not in `files` is not one by another name.
  const namePasses = (from: string, name: string, depth: number): boolean => {
    if (passed(name)) return true;
    const scope = moduleScope(from);
    if (!scope || depth > 8) return false;
    return scope.source.statements.some((statement) => {
      if (!ts.isExportDeclaration(statement)) return false;
      const target = exportTarget(scope, statement);
      if (target === undefined) return false;
      const clause = statement.exportClause;
      if (clause && ts.isNamedExports(clause))
        return clause.elements.some(
          (element) =>
            element.name.text === name &&
            namePasses(
              target,
              (element.propertyName ?? element.name).text,
              depth + 1,
            ),
        );
      return clause === undefined && namePasses(target, name, depth + 1);
    });
  };
  // Whether a module exports a maker or a kind: by its own declaration, by
  // name from another module (renamed on the way or not), or passing
  // another on whole. A module not in `files` may.
  const passesMakers = (from: string, depth = 0): boolean => {
    const scope = moduleScope(from);
    if (!scope || depth > 8) return true;
    return scope.source.statements.some((statement) => {
      if (ts.isExportDeclaration(statement)) {
        const target = exportTarget(scope, statement);
        const clause = statement.exportClause;
        if (clause && ts.isNamedExports(clause))
          return clause.elements.some((element) => {
            const name = (element.propertyName ?? element.name).text;
            return (
              passed(name) ||
              (target !== undefined && namePasses(target, name, depth + 1))
            );
          });
        return target !== undefined && passesMakers(target, depth + 1);
      }
      const exported = ts.canHaveModifiers(statement)
        ? (ts.getModifiers(statement) ?? []).some(
            (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
          )
        : false;
      if (!exported) return false;
      if (ts.isVariableStatement(statement))
        return statement.declarationList.declarations.some(
          (declaration) =>
            !ts.isIdentifier(declaration.name) || passed(declaration.name.text),
        );
      const name = (statement as { name?: ts.Node }).name;
      return name !== undefined && ts.isIdentifier(name) && passed(name.text);
    });
  };
  return Object.keys(files)
    .filter(isFragmentFile)
    .flatMap((file) => {
      const scope = scopeAt(file);
      return scope ? fragmentFileProblems(scope) : [];
    })
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
}
