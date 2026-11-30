import { posix } from "node:path";
import * as ts from "typescript";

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

/** The functions that make each kind of fragment, and the kinds' types. */
const makers = new Set(["condition", "joinOn", "columns", "orderBy"]);
const kinds = new Set(["Condition", "Join", "Columns", "Order"]);

// Comments and quoted literals are not SQL; what is left may not lock or write.
const lockOrWrite =
  /\b(?:for\s+(?:no\s+key\s+)?update|for\s+(?:key\s+)?share|nowait|skip\s+locked|pg_(?:try_)?advisory\w*|insert|update|delete|merge|truncate|lock)\b/i;
const sqlText = (text: string) =>
  text.replace(
    /'(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\n]*|\/\*[\s\S]*?\*\//g,
    (part) => (part.startsWith('"') ? part : " "),
  );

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
  sqlTags: Set<string>;
  /** Top-level consts and functions of the file. */
  locals: Map<string, ts.Node>;
};

function scopeOf(file: string, text: string): Scope {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const scope: Scope = {
    file,
    source,
    imports: new Map(),
    makers: new Map(),
    sqlTags: new Set(),
    locals: new Map(),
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
      if (bindings && ts.isNamespaceImport(bindings))
        scope.imports.set(bindings.name.text, from);
      else if (bindings)
        for (const element of bindings.elements) {
          const imported = (element.propertyName ?? element.name).text;
          scope.imports.set(element.name.text, from);
          if (specifier.startsWith("drizzle-orm") && imported === "sql")
            scope.sqlTags.add(element.name.text);
          if (from.startsWith(kielFolder) && makers.has(imported))
            scope.makers.set(element.name.text, imported);
        }
    }
    if (ts.isFunctionDeclaration(statement) && statement.name)
      scope.locals.set(statement.name.text, statement);
    if (ts.isVariableStatement(statement))
      for (const declaration of statement.declarationList.declarations)
        if (ts.isIdentifier(declaration.name) && declaration.initializer)
          scope.locals.set(declaration.name.text, declaration.initializer);
  }
  return scope;
}

const lineOf = (scope: Scope, node: ts.Node) =>
  scope.source.getLineAndCharacterOfPosition(node.getStart(scope.source)).line +
  1;

function unwrap(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node)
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

/** The expressions a local function or const gives back. */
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
  if (body === undefined) return ts.isExpression(node) ? [node] : [];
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
function declared(
  scope: Scope,
  at: ts.Node,
  name: string,
): ts.Node | undefined {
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
              return declaration.initializer;
      }
  }
  return scope.locals.get(name);
}

/**
 * The SQL text a fragment's template holds (`fragment`: an SQL-typed
 * parameter in it is a problem too), its own and that of the
 * templates, conditionals, sql.raw literals and same-file consts and
 * functions it is made of; `problems` gets each part that is SQL from
 * another file of the fragment's domains, or that cannot be read.
 */
function textOf(
  scope: Scope,
  node: ts.Expression,
  problems: string[],
  seen: Set<ts.Node>,
  fragment: boolean,
): string {
  const inner = unwrap(node);
  if (seen.has(inner)) return "";
  seen.add(inner);
  const at = `${scope.file}:${lineOf(scope, inner)}`;
  if (isSqlTemplate(scope, inner)) {
    const template = inner.template;
    if (ts.isNoSubstitutionTemplateLiteral(template)) return template.text;
    let text = template.head.text;
    for (const span of template.templateSpans)
      text += ` ${textOf(scope, span.expression, problems, seen, fragment)} ${span.literal.text}`;
    return text;
  }
  if (ts.isConditionalExpression(inner))
    return `${textOf(scope, inner.whenTrue, problems, seen, fragment)} ${textOf(scope, inner.whenFalse, problems, seen, fragment)}`;
  if (isSqlCall(scope, inner, "raw") || isSqlCall(scope, inner, "identifier")) {
    const [argument] = (inner as ts.CallExpression).arguments;
    if (argument && ts.isStringLiteralLike(argument)) return argument.text;
    problems.push(`${at}: sql.raw of text not written here`);
    return "";
  }
  if (isSqlCall(scope, inner, "join")) {
    const [list, separator] = (inner as ts.CallExpression).arguments;
    if (!list || !ts.isArrayLiteralExpression(list)) {
      problems.push(`${at}: sql.join of a list not written here`);
      return "";
    }
    return [...list.elements, ...(separator ? [separator] : [])]
      .map((element) => textOf(scope, element, problems, seen, fragment))
      .join(" ");
  }
  // A name, a call of one, or a member of one, down to its first name.
  let root: ts.Expression = inner;
  for (;;) {
    if (ts.isCallExpression(root)) root = root.expression;
    else if (
      ts.isPropertyAccessExpression(root) ||
      ts.isElementAccessExpression(root)
    )
      root = root.expression;
    else break;
  }
  const name = ts.isIdentifier(root) ? root.text : undefined;
  const direct =
    ts.isIdentifier(inner) ||
    (ts.isCallExpression(inner) && ts.isIdentifier(inner.expression));
  if (name !== undefined) {
    const from = scope.imports.get(name);
    if (from !== undefined) {
      // The sessions domain's own SQL; a value from a package.
      if (from.startsWith(kielFolder) || !from.startsWith("packages/"))
        return "";
      problems.push(`${at}: ${name} from ${from} is SQL not written here`);
      return "";
    }
    const local = direct ? declared(scope, inner, name) : undefined;
    // A parameter typed SQL carries text its caller wrote, unchecked here.
    if (local !== undefined && ts.isParameter(local)) {
      if (
        fragment &&
        local.type &&
        ts.isTypeReferenceNode(local.type) &&
        ts.isIdentifier(local.type.typeName) &&
        local.type.typeName.text === "SQL"
      )
        problems.push(
          `${at}: ${name} is an SQL parameter: take a kind the sessions domain makes`,
        );
      return "";
    }
    if (local !== undefined)
      return returned(local)
        .map((part) => textOf(scope, part, problems, seen, fragment))
        .join(" ");
  }
  // A parameter, a member or a literal: a bound value.
  return "";
}

/** The ways a file of the fragment domains breaks the rules above. */
export function fragmentFileProblems(file: string, text: string): string[] {
  const scope = scopeOf(file, text);
  const problems: string[] = [];
  const check = (node: ts.Expression, what: string, fragment: boolean) => {
    const sqlProblems: string[] = [];
    const found = sqlText(
      textOf(scope, node, sqlProblems, new Set(), fragment),
    );
    problems.push(...sqlProblems);
    const word = lockOrWrite.exec(found)?.[0];
    if (word !== undefined)
      problems.push(
        `${file}:${lineOf(scope, node)}: ${what} locks or writes (${word})`,
      );
  };
  const visit = (node: ts.Node) => {
    if (
      (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) &&
      ts.isTypeReferenceNode(node.type) &&
      ts.isIdentifier(node.type.typeName) &&
      kinds.has(node.type.typeName.text)
    )
      problems.push(
        `${file}:${lineOf(scope, node)}: a cast to ${node.type.typeName.text}; make it with its function`,
      );
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const maker = scope.makers.get(node.expression.text);
      const from = scope.imports.get(node.expression.text);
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
      } else if (from?.startsWith(kielFolder)) {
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
  return problems;
}

export function fragmentProblems(files: Record<string, string>): string[] {
  return Object.entries(files)
    .filter(([file]) => isFragmentFile(file))
    .flatMap(([file, text]) => fragmentFileProblems(file, text))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
}
