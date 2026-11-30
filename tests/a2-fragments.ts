import { posix } from "node:path";
import * as ts from "typescript";
import { sqlPieces } from "../packages/db/src/sessions/session-fragments.ts";

/**
 * The domains that hand SQL fragments to the sessions domain's commands
 * (A2): their files may build a fragment only from SQL text written in the
 * same file, and that text neither locks nor writes.
 */
export const fragmentDomains = [
  "packages/db/src/conversations/",
  "packages/db/src/surface/",
];
const kielFolder = "packages/db/src/sessions/";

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
// Past this many spellings of one fragment the check stops and says so.
const spellings = 64;
// A bound value: PostgreSQL reads a parameter, never its text.
const bound = "$0";

const lockOrWrite =
  /\b(?:for\s+(?:no\s+key\s+)?update|for\s+(?:key\s+)?share|nowait|skip\s+locked|pg_(?:try_)?advisory\w*|insert|update|delete|merge|truncate|lock)\b/i;
// Comments and quoted literals are not SQL; what is left may not lock or write.
const sqlCode = (text: string) =>
  sqlPieces(text)
    .map((piece) =>
      piece.kind === "comment" || piece.kind === "literal" ? " " : piece.text,
    )
    .join("");

export const isFragmentFile = (file: string) =>
  fragmentDomains.some((domain) => file.startsWith(domain)) &&
  /\.ts$/.test(file) &&
  !/\.test\.ts$/.test(file);

type Scope = {
  file: string;
  source: ts.SourceFile;
  /** Local name -> the module file (or bare specifier) it was imported from. */
  imports: Map<string, string>;
  /** Local names of the fragment makers. */
  makers: Map<string, string>;
  /** Local names of sessions modules imported whole. */
  spaces: Set<string>;
  sqlTags: Set<string>;
  /** The file's type aliases and interfaces. */
  types: Map<string, ts.Node>;
};

function scopeOf(file: string, text: string): Scope {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const scope: Scope = {
    file,
    source,
    imports: new Map(),
    makers: new Map(),
    spaces: new Set(),
    sqlTags: new Set(),
    types: new Map(),
  };
  for (const statement of source.statements) {
    if (
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      const specifier = statement.moduleSpecifier.text;
      const from = specifier.startsWith(".")
        ? posix.join(posix.dirname(file), specifier)
        : specifier;
      const bindings = statement.importClause?.namedBindings;
      if (statement.importClause?.name)
        scope.imports.set(statement.importClause.name.text, from);
      if (bindings && ts.isNamespaceImport(bindings)) {
        scope.imports.set(bindings.name.text, from);
        if (from.startsWith(kielFolder)) scope.spaces.add(bindings.name.text);
      } else if (bindings)
        for (const element of bindings.elements) {
          const imported = (element.propertyName ?? element.name).text;
          scope.imports.set(element.name.text, from);
          if (specifier.startsWith("drizzle-orm") && imported === "sql")
            scope.sqlTags.add(element.name.text);
          if (from.startsWith(kielFolder) && makers.has(imported))
            scope.makers.set(element.name.text, imported);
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

const isSqlCall = (scope: Scope, node: ts.Node, name: string) =>
  ts.isCallExpression(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  ts.isIdentifier(node.expression.expression) &&
  scope.sqlTags.has(node.expression.expression.text) &&
  node.expression.name.text === name;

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

/** The expressions a function or const gives back. */
function returned(node: ts.Node): ts.Expression[] {
  if (
    (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
    !ts.isBlock(node.body)
  )
    return [node.body];
  const body =
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isFunctionDeclaration(node)
      ? node.body
      : undefined;
  if (body === undefined) return [];
  const found: ts.Expression[] = [];
  const walk = (child: ts.Node) => {
    if (ts.isReturnStatement(child) && child.expression)
      found.push(child.expression);
    // A nested function's returns are its own.
    if (!ts.isFunctionLike(child)) ts.forEachChild(child, walk);
  };
  ts.forEachChild(body, walk);
  return found;
}

/**
 * What a name stands for where it is used: the nearest parameter, const or
 * function of that name in the blocks around it, or the file's.
 */
function declared(at: ts.Node, name: string): ts.Node | undefined {
  for (let node: ts.Node | undefined = at; node; node = node.parent) {
    if (ts.isFunctionLike(node) && node !== at)
      for (const parameter of node.parameters)
        if (ts.isIdentifier(parameter.name) && parameter.name.text === name)
          return parameter;
    if (ts.isBlock(node) || ts.isSourceFile(node))
      for (const statement of node.statements) {
        if (
          ts.isFunctionDeclaration(statement) &&
          statement.name?.text === name
        )
          return statement;
        if (ts.isVariableStatement(statement))
          for (const declaration of statement.declarationList.declarations)
            if (
              ts.isIdentifier(declaration.name) &&
              declaration.name.text === name
            )
              return declaration.initializer ?? declaration;
      }
  }
  return undefined;
}

/** Whether a type, as this file spells it, can be SQL a caller wrote. */
function sqlType(
  scope: Scope,
  type: ts.Node | undefined,
  at: ts.Node,
  seen = new Set<ts.Node>(),
): boolean {
  if (type === undefined || seen.has(type)) return false;
  seen.add(type);
  if (ts.isTypeReferenceNode(type)) {
    const name = ts.isIdentifier(type.typeName)
      ? type.typeName.text
      : type.typeName.right.text;
    if (sqlTypes.has(name)) return true;
    // A brand of this file (SQL and a key of its own) is no caller's SQL.
    const local = scope.types.get(name);
    if (local && !ts.isIntersectionTypeNode(local))
      return sqlType(scope, local, at, seen);
    for (let node: ts.Node | undefined = at; node; node = node.parent)
      if (ts.isFunctionLike(node))
        for (const parameter of node.typeParameters ?? [])
          if (parameter.name.text === name)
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

/** Whether a function is an argument (or in one) of a sessions command. */
function givenToKiel(scope: Scope, fn: ts.Node): boolean {
  let node = fn;
  while (
    ts.isPropertyAssignment(node.parent) ||
    ts.isObjectLiteralExpression(node.parent) ||
    ts.isArrayLiteralExpression(node.parent)
  )
    node = node.parent;
  const call = node.parent;
  return (
    ts.isCallExpression(call) &&
    call.arguments.includes(node as ts.Expression) &&
    (calleeFrom(scope, call.expression)?.startsWith(kielFolder) ?? false)
  );
}

type Reading = {
  scope: Scope;
  problems: string[];
  /** The nodes being read, so a name that refers back to one stops. */
  path: Set<ts.Node>;
  /** A fragment's text, where a parameter that is SQL is a problem. */
  fragment: boolean;
};

function product(reading: Reading, parts: string[][], at: ts.Node): string[] {
  let texts = [""];
  for (const part of parts) {
    texts = texts.flatMap((text) => part.map((next) => text + next));
    if (texts.length > spellings) {
      reading.problems.push(
        `${reading.scope.file}:${lineOf(reading.scope, at)}: more than ${spellings} spellings; write fewer branches`,
      );
      return texts.slice(0, spellings);
    }
  }
  return texts;
}

/**
 * Every spelling a piece of SQL renders to, as PostgreSQL gets it: its
 * template's text and that of the templates, branches, sql.raw literals,
 * sql.join lists and same-file consts, functions and object members it is
 * made of, joined as drizzle joins them; a bound value is `$0`. `problems`
 * gets each part that is SQL from another file of the fragment domains,
 * that cannot be read, or (in a fragment) a parameter that can be SQL.
 */
function textOf(reading: Reading, node: ts.Expression): string[] {
  const { path } = reading;
  const inner = unwrap(node);
  if (path.has(inner)) return [bound];
  path.add(inner);
  try {
    return readText(reading, inner);
  } finally {
    path.delete(inner);
  }
}

function readText(reading: Reading, inner: ts.Expression): string[] {
  const { scope, problems } = reading;
  const at = `${scope.file}:${lineOf(scope, inner)}`;
  if (isSqlTemplate(scope, inner)) {
    const template = inner.template;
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
      inner,
    );
  }
  if (ts.isConditionalExpression(inner))
    return [
      ...textOf(reading, inner.whenTrue),
      ...textOf(reading, inner.whenFalse),
    ];
  if (
    ts.isBinaryExpression(inner) &&
    [
      ts.SyntaxKind.QuestionQuestionToken,
      ts.SyntaxKind.BarBarToken,
      ts.SyntaxKind.AmpersandAmpersandToken,
    ].includes(inner.operatorToken.kind)
  )
    return [...textOf(reading, inner.left), ...textOf(reading, inner.right)];
  if (isSqlCall(scope, inner, "raw") || isSqlCall(scope, inner, "identifier")) {
    const [argument] = (inner as ts.CallExpression).arguments;
    if (argument && ts.isStringLiteralLike(argument)) return [argument.text];
    problems.push(`${at}: sql.raw of text not written here`);
    return [""];
  }
  if (isSqlCall(scope, inner, "empty")) return [""];
  if (isSqlCall(scope, inner, "join")) {
    const [list, separator] = (inner as ts.CallExpression).arguments;
    if (
      !list ||
      !ts.isArrayLiteralExpression(list) ||
      list.elements.some(ts.isSpreadElement)
    ) {
      problems.push(`${at}: sql.join of a list not written here`);
      return [""];
    }
    const between = separator ? textOf(reading, separator) : [""];
    return product(
      reading,
      list.elements.flatMap((element, index) => [
        ...(index > 0 ? [between] : []),
        textOf(reading, element),
      ]),
      inner,
    );
  }
  // Down a chain of calls and members to its first name.
  const steps: (
    | ts.CallExpression
    | ts.PropertyAccessExpression
    | ts.ElementAccessExpression
  )[] = [];
  let root: ts.Expression = inner;
  for (;;) {
    const bare = unwrap(root);
    if (
      ts.isCallExpression(bare) ||
      ts.isPropertyAccessExpression(bare) ||
      ts.isElementAccessExpression(bare)
    ) {
      steps.unshift(bare);
      root = bare.expression;
    } else {
      root = bare;
      break;
    }
  }
  if (!ts.isIdentifier(root)) return [bound];
  const name = root.text;
  const from = scope.imports.get(name);
  if (from !== undefined) {
    // The sessions domain's own SQL; a value from a package.
    if (from.startsWith(kielFolder) || !from.startsWith("packages/"))
      return [bound];
    problems.push(`${at}: ${name} from ${from} is SQL not written here`);
    return [""];
  }
  const local = declared(root, name);
  if (local === undefined) return [bound];
  if (ts.isParameter(local)) {
    if (reading.fragment) {
      const fn = local.parent;
      if (sqlType(scope, local.type, local))
        problems.push(
          `${at}: ${name} is a parameter that can be SQL: take a kind the sessions domain makes`,
        );
      else if (local.type === undefined && !givenToKiel(scope, fn))
        problems.push(
          `${at}: ${name} is a parameter with no type: give it one that is not SQL`,
        );
    }
    return [bound];
  }
  // Follow the chain through the file's functions, objects and lists.
  let current: ts.Node[] = [local];
  for (const step of steps) {
    const next: ts.Node[] = [];
    for (const node of current) {
      const value = ts.isExpression(node) ? unwrap(node) : node;
      if (ts.isCallExpression(step)) {
        if (
          ts.isFunctionLike(value) &&
          (ts.isArrowFunction(value) ||
            ts.isFunctionExpression(value) ||
            ts.isFunctionDeclaration(value))
        )
          next.push(...returned(value));
        else return [bound];
        continue;
      }
      const member = ts.isPropertyAccessExpression(step)
        ? step.name.text
        : ts.isStringLiteralLike(step.argumentExpression) ||
            ts.isNumericLiteral(step.argumentExpression)
          ? step.argumentExpression.text
          : undefined;
      if (ts.isObjectLiteralExpression(value)) {
        for (const property of value.properties)
          if (
            ts.isPropertyAssignment(property) &&
            (member === undefined ||
              ((ts.isIdentifier(property.name) ||
                ts.isStringLiteralLike(property.name)) &&
                property.name.text === member))
          )
            next.push(property.initializer);
      } else if (ts.isArrayLiteralExpression(value))
        next.push(
          ...(member !== undefined && /^\d+$/.test(member)
            ? [value.elements[Number(member)]].filter(
                (element): element is ts.Expression => element !== undefined,
              )
            : value.elements),
        );
      else if (
        ts.isFunctionLike(value) &&
        ["call", "apply", "bind"].includes(member ?? "")
      ) {
        problems.push(`${at}: ${name}.${member} is SQL not read here: call it`);
        return [""];
      } else return [bound];
    }
    current = next;
  }
  return current.flatMap((node) =>
    ts.isExpression(node)
      ? textOf(reading, node)
      : returned(node).flatMap((part) => textOf(reading, part)),
  );
}

/** The ways a file of the fragment domains breaks the rules above. */
export function fragmentFileProblems(file: string, text: string): string[] {
  const scope = scopeOf(file, text);
  const problems: string[] = [];
  const check = (node: ts.Expression, what: string, fragment: boolean) => {
    const reading: Reading = { scope, problems, path: new Set(), fragment };
    for (const spelling of textOf(reading, node)) {
      const word = lockOrWrite.exec(sqlCode(spelling))?.[0];
      if (word !== undefined) {
        problems.push(
          `${file}:${lineOf(scope, node)}: ${what} locks or writes (${word})`,
        );
        return;
      }
    }
  };
  const visit = (node: ts.Node) => {
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
      const name =
        ts.isTypeReferenceNode(node.type) && ts.isIdentifier(node.type.typeName)
          ? node.type.typeName.text
          : undefined;
      const local = name === undefined ? undefined : scope.types.get(name);
      // A type of this file that names a kind is that kind.
      let kind = name;
      for (
        const seen = new Set<string>();
        kind !== undefined && !kinds.has(kind) && !seen.has(kind);
      ) {
        seen.add(kind);
        const type = scope.types.get(kind);
        kind =
          type && ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName)
            ? type.typeName.text
            : undefined;
      }
      if (name !== undefined && kind !== undefined && kinds.has(kind))
        problems.push(
          `${file}:${lineOf(scope, node)}: a cast to ${name === kind ? name : `${name}, ${kind} by another name`}; make it with its function`,
        );
      else if (name !== undefined && local !== undefined) {
        if (!ts.isIntersectionTypeNode(local) && sqlType(scope, local, node))
          problems.push(
            `${file}:${lineOf(scope, node)}: a cast to ${name}, SQL by another name`,
          );
        // A brand of this file is made like a fragment: its text is read.
        if (ts.isIntersectionTypeNode(local))
          check(node.expression, `the ${name} made here`, true);
      }
    }
    if (ts.isImportSpecifier(node)) {
      const imported = (node.propertyName ?? node.name).text;
      const declaration = node.parent.parent.parent;
      const specifier = ts.isStringLiteral(declaration.moduleSpecifier)
        ? declaration.moduleSpecifier.text
        : "";
      const from = specifier.startsWith(".")
        ? posix.join(posix.dirname(file), specifier)
        : specifier;
      if (kindMakers.has(imported) && !from.startsWith(kielFolder))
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
      if (kindMakers.has(exported))
        problems.push(
          `${file}:${lineOf(scope, node)}: ${exported} is not passed on from here`,
        );
    }
    if (
      ts.isExportDeclaration(node) &&
      !node.exportClause &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      posix
        .join(posix.dirname(file), node.moduleSpecifier.text)
        .startsWith(kielFolder)
    )
      problems.push(
        `${file}:${lineOf(scope, node)}: export * of the sessions domain passes its makers on`,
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
      if (scope.makers.has(node.text) && !called)
        problems.push(
          `${file}:${lineOf(scope, node)}: ${node.text} is only called, by its own name`,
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
      node.expression.name.text === "append"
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

export function fragmentProblems(files: Record<string, string>): string[] {
  return Object.entries(files)
    .filter(([file]) => isFragmentFile(file))
    .flatMap(([file, text]) => fragmentFileProblems(file, text))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
}
