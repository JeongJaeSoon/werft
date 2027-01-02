// Finds the protective conditions of product code and writes a copy of a file
// in which each can be switched off while tests run. Nothing here touches a
// file: guard-check.ts does, on a GitHub runner only.
//
// A protective condition is one that guards permission, what a workspace or a
// person can see, deletion and overwriting, secret values, money or input. It
// is found by its shape (it refuses, filters, or narrows a query) and, where
// the shape alone says too little, by the words it uses.

import ts from "typescript";

export type Guard = {
  file: string;
  /** 1-based. */
  line: number;
  /** What tells a moved condition from a new one: its function and its text. */
  key: string;
  /** Offsets of the condition in the file. */
  start: number;
  end: number;
  /**
   * What stands in for the condition when it is off. In a SQL text the
   * condition stays and `or true` follows it, so its parameters keep their
   * types and numbers.
   */
  off: "true" | "false" | "undefined" | "sql";
  /** For "sql": offsets of the template or string that holds the text. */
  host?: [start: number, end: number];
  /** For a validation call: where the value it is called on ends. */
  receiverEnd?: number;
};

const PRODUCT =
  /^(apps\/(control-host|egress-proxy|worker)|packages\/(?!ui\/|react\/|client\/|testkit\/).+)\/src\/.+\.tsx?$/;
const NOT_PRODUCT =
  /(\.(test|spec|gen|d|stories)\.tsx?$)|\/schema[^/]*\.ts$|\/(testing|test-support|__tests__|fixtures|generated|fakes)\//;

/**
 * Server code only: no CI file, script, test or screen is ever a target. Nor is
 * a table definition (`schema*.ts`): the tests' databases are made by the
 * migrations, so nothing runs what it says of a CHECK.
 */
export const isTarget = (path: string) =>
  PRODUCT.test(path) && !NOT_PRODUCT.test(path);

const WORDS = new RegExp(
  `^(${[
    // permission
    "permi|role|scope|grant|allow|den(y|ied)|forbid|authori[sz]|access|privileg|admin|owner|owned|manage|member|guest|actor|caller|principal|approv|polic|entitle|invite",
    // what a workspace or a person sees
    "workspace|tenant|team|visib|private|participant|audience|share|hidden|hide|withh|reader|viewer|person|user|creat(or|ed)|request(er|ed)|asker|recipient|channel|cansee",
    // deletion and overwriting
    "delet|remov|purg|eras|cleared|overwrit|revok|archiv|expir|retention|withdraw|superse|fenc|lease|generation|epoch|revision|immutable",
    // secret values
    "secret|token|credential|password|passphrase|signature|signed|hmac|digest|encrypt|decrypt|mask|redact|nonce|csrf|cookie|apikey|sealed",
    // money
    "budget|cost|price|usd|spen[dt]|bill|quota|cents",
    // input
    "valid|invalid|malform|unsafe|safe|origin|egress|redirect|travers|symlink|escap",
  ].join("|")})`,
  "i",
);

/** Whether an identifier in `text` names something the conditions protect. */
export const isProtective = (text: string) =>
  (
    text
      .replace(/(["'`])(?:\\.|(?!\1)[^\\\n])*\1/g, (quoted) =>
        // A string of code words (a scope, a state) counts; a sentence does not.
        /\s/.test(quoted) ? " " : quoted,
      )
      .replace(/([a-z\d])([A-Z])/g, "$1 $2")
      .match(/[A-Za-z]+/g) ?? []
  ).some((word) => WORDS.test(word)) || /api_?key/i.test(text);

// A failure of something outside, or a plain invariant, refuses nobody.
const OUTSIDE_ERROR =
  /(Unavailable|Timeout|Network|Deferred|Retry|Abort|Outside|Skip|Usage)/;
const PLAIN_ERROR = /^(Error|TypeError|RangeError|SyntaxError|AggregateError)$/;
const CHECK_CALL =
  /^(assert|require|ensure|authorize|verify|validate|refuse|reject|guard|forbid|deny|must)([A-Z]|$)/;
const VALIDATIONS = new Set([
  "min",
  "max",
  "length",
  "regex",
  "refine",
  "superRefine",
  "strict",
  "nonempty",
]);
const INPUT_SCHEMA = /(request|query|params|body|input)/i;

const unwrap = (node: ts.Expression): ts.Expression => {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node)
  )
    node = node.expression;
  return node;
};

type Part = { node: ts.Expression; off: "true" | "false" };

/**
 * The conditions one test is made of. Where being true refuses, each side of
 * `||` refuses alone; where being true allows, each side of `&&` is needed.
 */
function parts(expression: ts.Expression, refuses: boolean): Part[] {
  const node = unwrap(expression);
  if (
    ts.isPrefixUnaryExpression(node) &&
    node.operator === ts.SyntaxKind.ExclamationToken
  ) {
    const inner = unwrap(node.operand);
    if (ts.isBinaryExpression(inner)) return parts(inner, !refuses);
  }
  const splits = refuses
    ? ts.SyntaxKind.BarBarToken
    : ts.SyntaxKind.AmpersandAmpersandToken;
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === splits)
    return [...parts(node.left, refuses), ...parts(node.right, refuses)];
  return [{ node: expression, off: refuses ? "false" : "true" }];
}

const isLogical = (node: ts.Expression) => {
  const inner = unwrap(node);
  return (
    ts.isBinaryExpression(inner) &&
    [
      ts.SyntaxKind.AmpersandAmpersandToken,
      ts.SyntaxKind.BarBarToken,
      ts.SyntaxKind.EqualsEqualsEqualsToken,
      ts.SyntaxKind.ExclamationEqualsEqualsToken,
      ts.SyntaxKind.LessThanToken,
      ts.SyntaxKind.LessThanEqualsToken,
      ts.SyntaxKind.GreaterThanToken,
      ts.SyntaxKind.GreaterThanEqualsToken,
    ].includes(inner.operatorToken.kind)
  );
};

/** A value that says no: nothing, false, an empty list, `{ ok: false }`, a 4xx. */
function saysNo(node: ts.Expression | undefined): boolean {
  if (!node) return true;
  const value = unwrap(node);
  if (ts.isAwaitExpression(value)) return saysNo(value.expression);
  if (
    value.kind === ts.SyntaxKind.FalseKeyword ||
    value.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(value) && value.text === "undefined") ||
    (ts.isArrayLiteralExpression(value) && value.elements.length === 0)
  )
    return true;
  if (ts.isObjectLiteralExpression(value))
    return value.properties.some(
      (property) =>
        ts.isPropertyAssignment(property) &&
        /^(ok|allowed|error|reason|refused|denied|code)$/.test(
          property.name.getText(),
        ) &&
        !(
          /^(ok|allowed)$/.test(property.name.getText()) &&
          property.initializer.kind === ts.SyntaxKind.TrueKeyword
        ),
    );
  if (ts.isCallExpression(value))
    return (
      value.arguments.some(
        (argument) =>
          ts.isNumericLiteral(argument) && /^4\d\d$/.test(argument.text),
      ) ||
      /(^|\.)(refus|reject|den|forbid|fail|notFound|error)\w*$/i.test(
        value.expression.getText(),
      )
    );
  return false;
}

/** Whether a branch ends by refusing; "throw" when an error class says so. */
function refusal(statement: ts.Statement): "throw" | "return" | undefined {
  const last = ts.isBlock(statement) ? statement.statements.at(-1) : statement;
  if (!last) return undefined;
  if (ts.isThrowStatement(last)) {
    const thrown = unwrap(last.expression);
    const name =
      ts.isNewExpression(thrown) || ts.isCallExpression(thrown)
        ? thrown.expression.getText()
        : "Error";
    if (OUTSIDE_ERROR.test(name)) return undefined;
    return PLAIN_ERROR.test(name) ? "return" : "throw";
  }
  if (ts.isReturnStatement(last))
    return saysNo(last.expression) ? "return" : undefined;
  return ts.isContinueStatement(last) ? "return" : undefined;
}

const normal = (text: string) => text.replace(/\s+/g, " ").trim();

/** The nearest named function, method, class or const around a node. */
function placeOf(node: ts.Node): string {
  for (let at = node.parent; at; at = at.parent)
    if (
      (ts.isFunctionDeclaration(at) ||
        ts.isMethodDeclaration(at) ||
        ts.isVariableDeclaration(at)) &&
      at.name
    )
      return at.name.getText();
  return "";
}

const outermost = (node: ts.Node): ts.Node => {
  let top = node;
  for (let at = node.parent; at && !ts.isSourceFile(at); at = at.parent)
    if (ts.isVariableDeclaration(at)) top = at;
  return top;
};

/** Every protective condition of a file, in order. */
export function findGuards(file: string, text: string): Guard[] {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const found: Guard[] = [];
  const add = (
    node: ts.Node,
    start: number,
    end: number,
    off: Guard["off"],
    more: Partial<Guard> = {},
  ) => {
    found.push({
      file,
      line: source.getLineAndCharacterOfPosition(start).line + 1,
      key: `${placeOf(node)}: ${normal(text.slice(start, end))}`,
      start,
      end,
      off,
      ...more,
    });
  };
  const addParts = (
    expression: ts.Expression,
    refuses: boolean,
    always = false,
  ) => {
    for (const { node, off } of parts(expression, refuses)) {
      if (["true", "false"].includes(node.getText())) continue;
      if (always || isProtective(node.getText()))
        add(node, node.getStart(), node.end, off);
    }
  };

  const visit = (node: ts.Node) => {
    if (ts.isIfStatement(node)) {
      const how = refusal(node.thenStatement);
      if (how) addParts(node.expression, true, how === "throw");
      else if (
        !node.elseStatement &&
        !/^(throw|return)\b/.test(node.thenStatement.getText())
      )
        addParts(node.expression, false);
    } else if (ts.isConditionalExpression(node)) {
      if (saysNo(node.whenTrue)) addParts(node.condition, true);
      else if (saysNo(node.whenFalse)) addParts(node.condition, false);
    } else if (
      (ts.isArrowFunction(node) && !ts.isBlock(node.body)) ||
      (ts.isReturnStatement(node) && node.expression)
    ) {
      // A predicate: what it returns lets through, unless its name says no.
      const body = (
        ts.isArrowFunction(node) ? node.body : node.expression
      ) as ts.Expression;
      if (isLogical(body)) {
        const name = ts.isArrowFunction(node)
          ? ts.isVariableDeclaration(node.parent)
            ? node.parent.name.getText()
            : ""
          : placeOf(node);
        addParts(
          body,
          /(hidden|blocked|refus|den(y|ied)|expired|revoked|invalid|forbid|missing)/i.test(
            name,
          ),
        );
      }
    } else if (ts.isExpressionStatement(node)) {
      const call = ts.isAwaitExpression(node.expression)
        ? node.expression.expression
        : node.expression;
      if (ts.isCallExpression(call)) {
        const callee = ts.isPropertyAccessExpression(call.expression)
          ? call.expression.name.text
          : call.expression.getText();
        if (CHECK_CALL.test(callee))
          add(
            node.expression,
            node.expression.getStart(),
            node.expression.end,
            "undefined",
          );
      }
    } else if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression)
    ) {
      const method = node.expression.name.text;
      const top = outermost(node);
      if (
        VALIDATIONS.has(method) &&
        ts.isVariableDeclaration(top) &&
        INPUT_SCHEMA.test(top.name.getText()) &&
        /\bz\./.test(top.getText())
      )
        add(node, node.expression.name.getStart(), node.end, "undefined", {
          receiverEnd: node.expression.expression.end,
          host: [node.getStart(), node.end],
        });
    }
    if (
      ts.isTemplateExpression(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isStringLiteral(node)
    ) {
      // The SQL text with each `${…}` blanked out, so offsets stay the file's.
      const from = node.getStart() + 1;
      const chars = text.slice(from, node.end - 1).split("");
      if (ts.isTemplateExpression(node)) {
        const spans = node.templateSpans;
        for (const span of spans) {
          const open = text.lastIndexOf("${", span.expression.getFullStart());
          const close = span.literal.getStart();
          for (let at = open; at <= close; at++) chars[at - from] = HOLE;
        }
      }
      const tagged = ts.isTaggedTemplateExpression(node.parent);
      if (
        tagged
          ? (node.parent as ts.TaggedTemplateExpression).tag
              .getText()
              .startsWith("sql")
          : /\b(where|and)\b/i.test(chars.join("")) &&
            /^\s*(select|insert|update|delete|with)\b/i.test(chars.join(""))
      ) {
        const host = tagged ? node.parent : node;
        for (const [start, end] of sqlConditions(
          chars.join(""),
          (a, b) => text.slice(from + a, from + b),
          tagged,
        ))
          add(node, from + start, from + end, "sql", {
            host: [host.getStart(), host.end],
          });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found.sort((a, b) => a.start - b.start || b.end - a.end);
}

/** Stands for a `${…}` in a SQL text. */
const HOLE = "¤";

type Token = { word: string; start: number; end: number; group?: Token[] };

function tokens(sql: string): Token[] {
  const stack: Token[][] = [[]];
  const opens: number[] = [];
  const pattern =
    /\s+|--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"[^"]*"|¤+(?:\.[\w$."]+)?|[A-Za-z_$][\w$.¤]*|\d[\w.]*|[<>=!~|&@#?:*+/%^-]+|[\s\S]/g;
  for (const match of sql.matchAll(pattern)) {
    const [word] = match;
    const start = match.index;
    const end = start + word.length;
    if (/^(\s|--|\/\*)/.test(word)) continue;
    const upper = word.toUpperCase();
    if (word === "(" || word === "[" || upper === "CASE") {
      opens.push(start);
      stack.push([{ word: upper, start, end }]);
    } else if (
      stack.length > 1 &&
      (word === ")" || word === "]" || upper === "END")
    ) {
      const group = stack.pop() as Token[];
      const open = opens.pop() as number;
      const kind = group.shift()?.word === "(" ? "()" : "[]";
      stack.at(-1)?.push({ word: kind, start: open, end, group });
    } else stack.at(-1)?.push({ word: upper, start, end });
  }
  // An unclosed group is a text this does not read: nothing is taken from it.
  return stack.length === 1 ? (stack[0] ?? []) : [];
}

const CLAUSE_END = new Set(
  "GROUP ORDER LIMIT OFFSET RETURNING FOR UNION INTERSECT EXCEPT HAVING WHERE JOIN LEFT RIGHT INNER CROSS FULL WINDOW SET SELECT FETCH ON DO VALUES FROM WHEN THEN AS , ;".split(
    " ",
  ),
);
const STATEMENT = /^(SELECT|INSERT|UPDATE|DELETE)$/;

/**
 * The conditions of a SQL text, as offsets: what WHERE, HAVING and a join's ON
 * put together with AND, and those of a text that is itself a piece of a WHERE.
 * In a read only a protective one counts; in an UPDATE or a DELETE every one
 * says which rows are written over. Inside NOT EXISTS, dropping a condition
 * would refuse more, so only the whole of it counts.
 */
export function sqlConditions(
  sql: string,
  textOf: (start: number, end: number) => string = (a, b) => sql.slice(a, b),
  mayBePiece = true,
): [start: number, end: number][] {
  const found: [number, number][] = [];
  const conjuncts = (list: Token[], writes: boolean) => {
    const pieces: Token[][] = [[]];
    let between = false;
    for (const token of list) {
      if (token.word === "BETWEEN") between = true;
      if (token.word === "AND" && !between) pieces.push([]);
      else {
        if (token.word === "AND") between = false;
        pieces.at(-1)?.push(token);
      }
    }
    // `a AND b OR c` is one condition.
    const whole = list.some(({ word }) => word === "OR");
    for (const piece of whole ? [list] : pieces) {
      const first = piece[0];
      const last = piece.at(-1);
      if (!first || !last) continue;
      const inner = first.group;
      if (
        piece.length === 1 &&
        inner &&
        !inner.some(({ word }) => STATEMENT.test(word) || word === "OR") &&
        inner.some(({ word }) => word === "AND")
      ) {
        conjuncts(inner, writes);
        continue;
      }
      const text = textOf(first.start, last.end);
      const columns =
        piece.length === 3 &&
        piece[1]?.word === "=" &&
        [first, last].every(({ word }) => /^(¤+\.)?[A-Z_"][\w."]*$/.test(word));
      if (!columns && (writes || isProtective(text)))
        found.push([first.start, last.end]);
      if (first.word !== "NOT")
        for (const { group } of piece) if (group) region(group, false);
    }
  };
  const region = (list: Token[], top: boolean) => {
    const first = list[0]?.word ?? "";
    let writes = false;
    let clause: Token[] | undefined;
    const close = () => {
      if (clause) conjuncts(clause, writes);
      clause = undefined;
    };
    if (
      top &&
      mayBePiece &&
      !/^(SELECT|INSERT|UPDATE|DELETE|WITH)$/.test(first)
    ) {
      // A piece of a WHERE: `AND …`, or conditions put together, or one.
      const words = list.map(({ word }) => word);
      if (first === "AND") clause = [];
      else if (
        ["AND", "EXISTS", "IS", "IN"].some((word) => words.includes(word)) &&
        !words.some(
          (word, at) => CLAUSE_END.has(word) && words[at - 1] !== "DISTINCT",
        )
      ) {
        conjuncts(list, false);
        return;
      }
    }
    for (const [index, token] of list.entries()) {
      const next = list[index + 1]?.word ?? "";
      // `IS DISTINCT FROM` and the functions left() and right() end nothing.
      const ends =
        CLAUSE_END.has(token.word) &&
        !(token.word === "FROM" && list[index - 1]?.word === "DISTINCT") &&
        !(/^(LEFT|RIGHT)$/.test(token.word) && next === "()");
      if (clause && ends) close();
      if (STATEMENT.test(token.word) && list[index - 1]?.word !== "FOR")
        writes = token.word === "UPDATE" || token.word === "DELETE";
      if (
        token.word === "WHERE" ||
        token.word === "HAVING" ||
        (token.word === "ON" && !/^(CONFLICT|DELETE|UPDATE)$/.test(next))
      ) {
        clause = [];
        continue;
      }
      if (clause) clause.push(token);
      else if (token.group && list[index - 1]?.word !== "EXISTS")
        region(token.group, false);
    }
    close();
  };
  region(tokens(sql), true);
  return found;
}

/** What the switched copy of a file calls. */
const SWITCH = `
function __guardSeen(id, how) {
  const seen = (globalThis.__guardsSeen ??= new Set());
  if (seen.has(id + how)) return;
  seen.add(id + how);
  const to = globalThis.process?.env?.GUARD_SEEN;
  if (to) process.getBuiltinModule("node:fs").appendFileSync(to, id + how + "\\n");
}
function __guardOff(id) {
  globalThis.__guardsOff ??= new Set(globalThis.process?.env?.GUARD_OFF?.split(","));
  return globalThis.__guardsOff.has(id);
}
function __guard(id) {
  __guardSeen(id, "");
  return __guardOff(id);
}
function __guardSchema(id, receiver, check) {
  __guardSeen(id, " loaded");
  if (__guardOff(id)) return receiver;
  const schema = check(receiver);
  const held = (globalThis.__guardSchemas ??= new WeakMap());
  const ids = [...(held.get(receiver) ?? []), id];
  held.set(schema, ids);
  const run = schema._zod?.run;
  if (run)
    schema._zod.run = (...input) => {
      for (const one of ids) __guardSeen(one, "");
      return run(...input);
    };
  return schema;
}
`;

/**
 * The file with every guard behind a switch: a process run with
 * GUARD_OFF=<id>,<id> runs without those conditions, and one with
 * GUARD_SEEN=<file> writes the ids of the conditions it came to. A schema is built as its file loads
 * ("<id> loaded") and is come to when it checks a value.
 */
export function switched(
  text: string,
  guards: Guard[],
  idOf: (guard: Guard) => string,
): string {
  // One place may hold several: the conditions of one SQL text.
  const places = new Map<string, { at: [number, number]; guards: Guard[] }>();
  for (const guard of guards) {
    const at = guard.host ?? [guard.start, guard.end];
    const key = `${guard.off} ${at}`;
    const place = places.get(key) ?? { at, guards: [] };
    place.guards.push(guard);
    places.set(key, place);
  }
  const ordered = [...places.values()].sort(
    (a, b) => a.at[0] - b.at[0] || b.at[1] - a.at[1],
  );
  const render = (from: number, to: number, first: number): string => {
    let out = "";
    let cursor = from;
    for (const [index, place] of ordered.entries()) {
      const [start, end] = place.at;
      if (index < first || start < cursor || end > to) continue;
      out += text.slice(cursor, start) + switchAt(place, index);
      cursor = end;
    }
    return out + text.slice(cursor, to);
  };
  const switchAt = (
    { at: [start, end], guards: here }: (typeof ordered)[number],
    index: number,
  ) => {
    const id = (guard: Guard) => JSON.stringify(idOf(guard));
    const [guard] = here as [Guard];
    if (guard.receiverEnd !== undefined)
      return `__guardSchema(${id(guard)}, ${render(start, guard.receiverEnd, index + 1)}, (_) => _${render(guard.receiverEnd, end, index + 1)})`;
    if (guard.off !== "sql")
      return `(__guard(${id(guard)}) ? ${guard.off} : (${render(start, end, index + 1)}))`;
    // `(<condition>)`, and off `(<condition> or true)`.
    const quote = text[start];
    const added = (code: string) =>
      quote === '"' || quote === "'"
        ? `${quote} + (${code}) + ${quote}`
        : `\${${quote === "`" ? code : `sql.raw(${code})`}}`;
    const points = here
      .flatMap((each) => [
        { at: each.start, from: each.start, code: "(" },
        {
          at: each.end,
          from: each.start,
          code: added(`__guard(${id(each)}) ? " or true)" : ")"`),
        },
      ])
      // Where two end, the inner one is closed first.
      .sort((a, b) => a.at - b.at || b.from - a.from);
    let out = "";
    let cursor = start;
    for (const { at, code } of points) {
      out += render(cursor, at, index + 1) + code;
      cursor = at;
    }
    return `(${out}${render(cursor, end, index + 1)})`;
  };
  return `${render(0, text.length, 0)}\n${SWITCH}`;
}
