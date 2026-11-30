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
/** Methods of SQL that give back its own text (`if` may give none). */
const sameText = new Set(["if", "inlineParams", "mapWith", "getSQL"]);
// Past this many spellings of one fragment the check stops and says so.
const spellings = 64;
// A bound value: PostgreSQL reads a parameter, never its text, and drizzle
// leaves out an undefined one, so it is read as no text at all.
const bound = "";

const lockOrWrite =
  /\b(?:for\s+(?:no\s+key\s+)?update|for\s+(?:key\s+)?share|nowait|skip\s+locked|pg_(?:try_)?advisory\w*|insert|update|delete|merge|truncate|lock)\b/i;
// Comments, quoted literals and quoted identifiers are no keyword; what is
// left may not lock or write.
const sqlCode = (text: string) =>
  sqlPieces(text)
    .map((piece) =>
      piece.kind === "code"
        ? piece.text
        : piece.kind === "identifier"
          ? '"_"'
          : " ",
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
  sqlTags: Set<string>;
  /** The file's type aliases and interfaces. */
  types: Map<string, ts.Node>;
  /** A type another file of `files` declares, by its module and name. */
  typeIn: (from: string, name: string) => TypeFound | undefined;
};

type TypeFound = { scope: Scope; node: ts.Node };

const resolved = (file: string, specifier: string) =>
  specifier.startsWith(".")
    ? posix.join(posix.dirname(file), specifier)
    : specifier;

function scopeOf(file: string, text: string, typeIn: Scope["typeIn"]): Scope {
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
    sqlTags: new Set(),
    types: new Map(),
    typeIn,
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
          member.name !== undefined && ts.isComputedPropertyName(member.name),
      ),
  );

/** A type name as the file sees it: its own, or one another file declares. */
function typeNamed(scope: Scope, name: string): TypeFound | undefined {
  const own = scope.types.get(name);
  if (own) return { scope, node: own };
  const from = scope.imports.get(name);
  // The sessions domain's types are its kinds, made only by its functions.
  if (from === undefined || from.startsWith(kielFolder)) return undefined;
  return scope.typeIn(from, scope.imported.get(name) ?? name);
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
  if (ts.isTypeReferenceNode(type)) {
    const name = ts.isIdentifier(type.typeName)
      ? type.typeName.text
      : type.typeName.right.text;
    if (sqlTypes.has(name)) return true;
    const named = typeNamed(scope, name);
    if (named) return sqlType(named.scope, named.node, named.node, seen);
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
 * made of, joined as drizzle joins them; a bound value is no text.
 * `problems` gets each part that is SQL from another file of the fragment
 * domains, that cannot be read, or (in a fragment) a parameter that can be
 * SQL.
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
  const notRead = (what: string) => {
    problems.push(`${at}: ${what} is SQL not read here`);
    return [""];
  };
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
  const call = sqlCall(scope, inner);
  if (call !== undefined) {
    const [first, second] = (inner as ts.CallExpression).arguments;
    if (call === "raw" || call === "identifier") {
      if (!first || !ts.isStringLiteralLike(first)) {
        problems.push(`${at}: sql.${call} of text not written here`);
        return [""];
      }
      return [
        call === "raw" ? first.text : `"${first.text.replaceAll('"', '""')}"`,
      ];
    }
    if (call === "empty") return [""];
    if (call === "param" || call === "placeholder") return [bound];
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
        inner,
      );
    }
    return notRead(`sql.${call}`);
  }
  // A method of SQL that gives back its text, or (`if`) none.
  if (
    ts.isCallExpression(inner) &&
    ts.isPropertyAccessExpression(inner.expression) &&
    sameText.has(inner.expression.name.text)
  ) {
    const text = textOf(reading, inner.expression.expression);
    return inner.expression.name.text === "if" ? [...text, ""] : text;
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
      if (sqlType(scope, local.type, local))
        problems.push(
          `${at}: ${name} is a parameter that can be SQL: take a kind the sessions domain makes`,
        );
      else if (local.type === undefined && !givenToKiel(scope, local.parent))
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
        if (isReturning(value)) next.push(...returned(value));
        else if (
          isSqlTemplate(scope, value) ||
          sqlCall(scope, value) !== undefined
        )
          return notRead(`${name}, called,`);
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
        const found = value.properties.filter(
          (property) =>
            member === undefined ||
            (property.name !== undefined &&
              (ts.isIdentifier(property.name) ||
                ts.isStringLiteralLike(property.name)) &&
              property.name.text === member),
        );
        if (found.length === 0) return notRead(`${name}.${member}`);
        for (const property of found)
          if (ts.isPropertyAssignment(property))
            next.push(property.initializer);
          else if (ts.isShorthandPropertyAssignment(property))
            next.push(property.name);
          else if (ts.isMethodDeclaration(property)) next.push(property);
          else return notRead(`${name}.${member}`);
      } else if (ts.isArrayLiteralExpression(value))
        next.push(
          ...(member !== undefined && /^\d+$/.test(member)
            ? [value.elements[Number(member)]].filter(
                (element): element is ts.Expression => element !== undefined,
              )
            : value.elements),
        );
      else if (isReturning(value)) {
        return notRead(`${name}.${member}`);
      } else if (
        isSqlTemplate(scope, value) ||
        sqlCall(scope, value) !== undefined
      )
        return notRead(`${name}.${member}`);
      else return [bound];
    }
    if (next.length === 0) return notRead(name);
    current = next;
  }
  return current.flatMap((node) =>
    ts.isExpression(node)
      ? textOf(reading, node)
      : isReturning(node)
        ? returned(node).flatMap((part) => textOf(reading, part))
        : [bound],
  );
}

/** The ways a file of the fragment domains breaks the rules above. */
function fragmentFileProblems(scope: Scope): string[] {
  const { file } = scope;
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
  const intoKiel = (node: ts.Expression | undefined) =>
    node !== undefined &&
    ts.isStringLiteralLike(node) &&
    resolved(file, node.text).startsWith(kielFolder);
  // Whether an expression is SQL as written here (to append to).
  const sqlHere = (node: ts.Expression): boolean => {
    const bare = unwrap(node);
    if (isSqlTemplate(scope, bare) || sqlCall(scope, bare) !== undefined)
      return true;
    if (!ts.isIdentifier(bare)) return false;
    const local = declared(bare, bare.text);
    if (local === undefined) return false;
    if (ts.isParameter(local)) return sqlType(scope, local.type, local);
    return ts.isExpression(local) && sqlHere(local);
  };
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
      if (kindMakers.has(exported) || kinds.has(exported))
        problems.push(
          `${file}:${lineOf(scope, node)}: ${exported} is not passed on from here`,
        );
    }
    if (
      ts.isExportDeclaration(node) &&
      (!node.exportClause || ts.isNamespaceExport(node.exportClause)) &&
      intoKiel(node.moduleSpecifier)
    )
      problems.push(
        `${file}:${lineOf(scope, node)}: an export of the whole sessions domain passes its makers on`,
      );
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      intoKiel(node.arguments[0])
    )
      problems.push(
        `${file}:${lineOf(scope, node)}: the sessions domain is imported by name, not at run time`,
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
      scope = scopeOf(file, text, typeIn);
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
    for (const statement of scope.source.statements) {
      if (!ts.isExportDeclaration(statement) || !statement.moduleSpecifier)
        continue;
      if (!ts.isStringLiteral(statement.moduleSpecifier)) continue;
      const next = resolved(scope.file, statement.moduleSpecifier.text);
      // The sessions domain's types are its kinds.
      if (next.startsWith(kielFolder)) continue;
      const clause = statement.exportClause;
      if (!clause) {
        const found = typeIn(next, name, depth + 1);
        if (found) return found;
      } else if (ts.isNamedExports(clause))
        for (const element of clause.elements)
          if (element.name.text === name)
            return typeIn(
              next,
              (element.propertyName ?? element.name).text,
              depth + 1,
            );
    }
    return undefined;
  };
  return Object.keys(files)
    .filter(isFragmentFile)
    .flatMap((file) => {
      const scope = scopeAt(file);
      return scope ? fragmentFileProblems(scope) : [];
    })
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
}
