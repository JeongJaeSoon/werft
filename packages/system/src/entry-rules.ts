import { isIP } from "node:net";

/**
 * An egress entry's methods and path patterns, and one request judged by
 * them. A path pattern is a regular expression of a narrow kind: one this
 * file compiles to a state machine and runs over the path in one pass, so no
 * pattern and no path can hold the proxy, which carries every worker's
 * connections in one process. JavaScript's own engine backtracks, and Bun's
 * gives up on a hard match by answering "no match", which would open what a
 * block entry shuts.
 *
 * A rule that cannot be read — a pattern that does not compile, a throw while
 * matching — refuses the request: a block counts as matched, an allow as not.
 *
 * No imports, so the egress proxy, whose image installs nothing, copies this
 * one file in and runs the same judge the API checks patterns with.
 */

/** The methods an entry may name, in the order they are kept. */
export const ENTRY_METHODS = [
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
] as const;

export type EntryMethod = (typeof ENTRY_METHODS)[number];

/** "Read only": the methods that change nothing. */
export const READ_ONLY_METHODS: readonly EntryMethod[] = [
  "GET",
  "HEAD",
  "OPTIONS",
];

/**
 * Headers some servers take as the request's method. A request carrying one
 * is judged under each method it names, so a POST cannot pass as the GET its
 * request line says, nor a GET become the DELETE its header says.
 */
export const METHOD_OVERRIDE_HEADERS: readonly string[] = [
  "x-http-method-override",
  "x-http-method",
  "x-method-override",
];

export const MAX_PATTERN_LENGTH = 512;
export const MAX_PATTERN_REPEAT = 100;
/**
 * About 1.2 ms over a 2 KiB path and 10 ms over a whole 16 KiB request head:
 * the most one pattern may cost the one proxy process.
 */
export const MAX_PATTERN_STATES = 1_000;

export type EntryRule = {
  kind: "allow" | "block";
  /** Null: every method but CONNECT. */
  methods: readonly string[] | null;
  /** None: every path. One that matches is enough. */
  pathPatterns: readonly string[];
};

export type PatternProblem = {
  ok: false;
  code: "syntax" | "too_long" | "repeat_too_large" | "too_complex";
  /** Where in the pattern the fault is. */
  at: number;
  /** The states it would compile to, for `too_complex`. */
  states?: number;
};

export type PatternCheck = { ok: true; states: number } | PatternProblem;

export type CompiledPattern = {
  ok: true;
  states: number;
  /** Whether the pattern matches anywhere in `path`; `steps` counts the work. */
  test(path: string, steps?: { count: number }): boolean;
};

export type EntryRefusal =
  | "blocked"
  | "method"
  | "path"
  | "traversal"
  | "rule_error";

export type EntryVerdict =
  | { pass: true }
  | { pass: false; reason: EntryRefusal };

export type EntryRequest = {
  /** The request line's method, and every method an override header names. */
  methods: readonly string[];
  /** The path the upstream is sent, without its query. */
  path: string;
  /** The path as the client wrote it, without its query. */
  rawPath: string;
};

type CharTest = (code: number) => boolean;

type Node =
  | { t: "char"; test: CharTest }
  | { t: "start" }
  | { t: "end" }
  | { t: "seq"; items: Node[] }
  | { t: "alt"; options: Node[] }
  | { t: "repeat"; node: Node; min: number; max: number | null };

type State =
  | { k: "char"; test: CharTest; next: number }
  | { k: "split"; a: number; b: number }
  | { k: "start"; next: number }
  | { k: "end"; next: number }
  | { k: "match" };

const range =
  (low: number, high: number): CharTest =>
  (code) =>
    code >= low && code <= high;

const DIGIT = range(48, 57);
const WORD: CharTest = (code) =>
  DIGIT(code) ||
  (code >= 65 && code <= 90) ||
  (code >= 97 && code <= 122) ||
  code === 95;
// JavaScript's \s.
const SPACE: CharTest = (code) =>
  (code >= 9 && code <= 13) ||
  code === 32 ||
  code === 0xa0 ||
  code === 0x1680 ||
  (code >= 0x2000 && code <= 0x200a) ||
  code === 0x2028 ||
  code === 0x2029 ||
  code === 0x202f ||
  code === 0x205f ||
  code === 0x3000 ||
  code === 0xfeff;
// JavaScript's `.` without the `s` flag.
const ANY: CharTest = (code) =>
  code !== 10 && code !== 13 && code !== 0x2028 && code !== 0x2029;
const not =
  (test: CharTest): CharTest =>
  (code) =>
    !test(code);

const CLASS_ESCAPES: Record<string, CharTest> = {
  d: DIGIT,
  D: not(DIGIT),
  w: WORD,
  W: not(WORD),
  s: SPACE,
  S: not(SPACE),
};
/** What a backslash makes literal outside a class; inside, `]` too. */
const LITERAL_ESCAPES = "\\^$.|?*+()[]{}/-";
/** What may not stand for itself outside a class. */
const SPECIAL = "\\^$.|?*+()[]{}";

type Parsed = { node: Node } | PatternProblem;

function parse(pattern: string): Parsed {
  let at = 0;
  let problem: PatternProblem | null = null;
  const fail = (
    where: number,
    code: PatternProblem["code"] = "syntax",
  ): null => {
    problem ??= { ok: false, code, at: where };
    return null;
  };

  function number(): number | null {
    const from = at;
    while (at < pattern.length && DIGIT(pattern.charCodeAt(at))) at += 1;
    return at === from ? null : Number(pattern.slice(from, at));
  }

  function quantifier(): { min: number; max: number | null } | null {
    const c = pattern[at];
    if (c === "*") {
      at += 1;
      return { min: 0, max: null };
    }
    if (c === "+") {
      at += 1;
      return { min: 1, max: null };
    }
    if (c === "?") {
      at += 1;
      return { min: 0, max: 1 };
    }
    // `{` here: the caller saw it.
    const open = at;
    at += 1;
    const min = number();
    if (min === null) return fail(open);
    let max: number | null = min;
    if (pattern[at] === ",") {
      at += 1;
      max = number();
    }
    if (pattern[at] !== "}") return fail(at);
    at += 1;
    if (max !== null && max < min) return fail(open);
    if (min > MAX_PATTERN_REPEAT || (max ?? 0) > MAX_PATTERN_REPEAT) {
      return fail(open, "repeat_too_large");
    }
    return { min, max };
  }

  function charClass(): Node | null {
    const open = at;
    at += 1;
    const negated = pattern[at] === "^";
    if (negated) at += 1;
    const tests: CharTest[] = [];
    /** One member: a code, or a class escape's test. */
    const member = (): number | CharTest | null => {
      const c = pattern[at];
      if (c === undefined) return fail(open);
      if (c !== "\\") {
        at += 1;
        return c.charCodeAt(0);
      }
      const e = pattern[at + 1];
      if (e === undefined) return fail(at);
      const shorthand = CLASS_ESCAPES[e];
      if (shorthand !== undefined) {
        at += 2;
        return shorthand;
      }
      if (!`${LITERAL_ESCAPES}]`.includes(e)) return fail(at);
      at += 2;
      return e.charCodeAt(0);
    };
    while (pattern[at] !== "]") {
      if (at >= pattern.length) return fail(open);
      const from = at;
      const low = member();
      if (low === null) return null;
      if (
        typeof low === "number" &&
        pattern[at] === "-" &&
        pattern[at + 1] !== "]" &&
        at + 1 < pattern.length
      ) {
        at += 1;
        const high = member();
        if (high === null) return null;
        if (typeof high !== "number" || high < low) return fail(from);
        tests.push(range(low, high));
        continue;
      }
      tests.push(typeof low === "number" ? range(low, low) : low);
    }
    if (tests.length === 0) return fail(open);
    at += 1;
    const any: CharTest = (code) => tests.some((test) => test(code));
    return { t: "char", test: negated ? not(any) : any };
  }

  function atom(): Node | null {
    const c = pattern[at] ?? "";
    if (c === "(") {
      const open = at;
      at += 1;
      if (pattern[at] === "?") {
        if (pattern[at + 1] !== ":") return fail(at);
        at += 2;
      }
      const inner = alternation();
      if (inner === null) return null;
      if (pattern[at] !== ")") return fail(open);
      at += 1;
      return inner;
    }
    if (c === "[") return charClass();
    if (c === ".") {
      at += 1;
      return { t: "char", test: ANY };
    }
    if (c === "^" || c === "$") {
      at += 1;
      return { t: c === "^" ? "start" : "end" };
    }
    if (c === "\\") {
      const e = pattern[at + 1];
      if (e === undefined) return fail(at);
      const shorthand = CLASS_ESCAPES[e];
      if (shorthand !== undefined) {
        at += 2;
        return { t: "char", test: shorthand };
      }
      if (!LITERAL_ESCAPES.includes(e)) return fail(at);
      at += 2;
      const code = e.charCodeAt(0);
      return { t: "char", test: range(code, code) };
    }
    if (SPECIAL.includes(c)) return fail(at);
    at += 1;
    const code = c.charCodeAt(0);
    return { t: "char", test: range(code, code) };
  }

  function sequence(): Node | null {
    const items: Node[] = [];
    while (at < pattern.length && pattern[at] !== "|" && pattern[at] !== ")") {
      const node = atom();
      if (node === null) return null;
      const c = pattern[at];
      if (c === "*" || c === "+" || c === "?" || c === "{") {
        if (node.t === "start" || node.t === "end") return fail(at);
        const repeat = quantifier();
        if (repeat === null) return null;
        // A lazy or a second quantifier.
        const after = pattern[at];
        if (after === "?" || after === "*" || after === "+" || after === "{") {
          return fail(at);
        }
        items.push({ t: "repeat", node, ...repeat });
        continue;
      }
      items.push(node);
    }
    return { t: "seq", items };
  }

  function alternation(): Node | null {
    const options: Node[] = [];
    for (;;) {
      const option = sequence();
      if (option === null) return null;
      options.push(option);
      if (pattern[at] !== "|") break;
      at += 1;
    }
    return options.length === 1 && options[0] !== undefined
      ? options[0]
      : { t: "alt", options };
  }

  const node = alternation();
  if (problem !== null) return problem;
  if (node === null || at !== pattern.length) {
    return { ok: false, code: "syntax", at };
  }
  return { node };
}

/** The states `node` compiles to, counted before any is built. */
function size(node: Node): number {
  switch (node.t) {
    case "char":
    case "start":
    case "end":
      return 1;
    case "seq":
      return node.items.reduce((sum, item) => sum + size(item), 0);
    case "alt":
      return (
        node.options.reduce((sum, option) => sum + size(option), 0) +
        node.options.length -
        1
      );
    case "repeat": {
      const one = size(node.node);
      return node.max === null
        ? node.min * one + one + 1
        : node.min * one + (node.max - node.min) * (one + 1);
    }
  }
}

/** Builds `node` in front of `next`; the index of its first state. */
function emit(states: State[], node: Node, next: number): number {
  const push = (state: State): number => states.push(state) - 1;
  switch (node.t) {
    case "char":
      return push({ k: "char", test: node.test, next });
    case "start":
    case "end":
      return push({ k: node.t, next });
    case "seq": {
      let entry = next;
      for (let i = node.items.length - 1; i >= 0; i -= 1) {
        const item = node.items[i];
        if (item !== undefined) entry = emit(states, item, entry);
      }
      return entry;
    }
    case "alt": {
      const entries = node.options.map((option) => emit(states, option, next));
      let entry = entries[entries.length - 1] ?? next;
      for (let i = entries.length - 2; i >= 0; i -= 1) {
        entry = push({ k: "split", a: entries[i] ?? next, b: entry });
      }
      return entry;
    }
    case "repeat": {
      let entry = next;
      if (node.max === null) {
        const loop = push({ k: "split", a: next, b: next });
        const body = emit(states, node.node, loop);
        states[loop] = { k: "split", a: body, b: next };
        entry = loop;
      } else {
        for (let i = 0; i < node.max - node.min; i += 1) {
          const body = emit(states, node.node, entry);
          entry = push({ k: "split", a: body, b: next });
        }
      }
      for (let i = 0; i < node.min; i += 1) {
        entry = emit(states, node.node, entry);
      }
      return entry;
    }
  }
}

/**
 * Runs the machine over `path`, starting it again at every position: a
 * match anywhere, as `RegExp.prototype.test` would answer. Each state is
 * taken at most once per position, so the work is the path's length times
 * the states, whatever the pattern.
 */
function run(
  states: readonly State[],
  entry: number,
  path: string,
  steps?: { count: number },
): boolean {
  const seen = new Int32Array(states.length).fill(-1);
  let carried: number[] = [];
  for (let at = 0; at <= path.length; at += 1) {
    const ready: number[] = [];
    const stack = [...carried, entry];
    while (stack.length > 0) {
      const index = stack.pop() as number;
      if (seen[index] === at) continue;
      seen[index] = at;
      if (steps !== undefined) steps.count += 1;
      const state = states[index];
      if (state === undefined) continue;
      switch (state.k) {
        case "match":
          return true;
        case "char":
          ready.push(index);
          break;
        case "split":
          stack.push(state.b, state.a);
          break;
        case "start":
          if (at === 0) stack.push(state.next);
          break;
        case "end":
          if (at === path.length) stack.push(state.next);
          break;
      }
    }
    if (at === path.length) break;
    const code = path.charCodeAt(at);
    carried = [];
    for (const index of ready) {
      const state = states[index];
      if (state?.k === "char" && state.test(code)) carried.push(state.next);
    }
  }
  return false;
}

/** The pattern compiled, or what is wrong with it. */
export function compilePathPattern(
  pattern: string,
): CompiledPattern | PatternProblem {
  if (pattern.length > MAX_PATTERN_LENGTH) {
    return { ok: false, code: "too_long", at: MAX_PATTERN_LENGTH };
  }
  const parsed = parse(pattern);
  if (!("node" in parsed)) return parsed;
  const count = size(parsed.node) + 1;
  if (count > MAX_PATTERN_STATES) {
    return { ok: false, code: "too_complex", at: 0, states: count };
  }
  const states: State[] = [{ k: "match" }];
  const entry = emit(states, parsed.node, 0);
  return {
    ok: true,
    states: states.length,
    test: (path, steps) => run(states, entry, path, steps),
  };
}

/** Whether a pattern may be kept: the check an entry is saved through. */
export function checkPathPattern(pattern: string): PatternCheck {
  const compiled = compilePathPattern(pattern);
  return compiled.ok ? { ok: true, states: compiled.states } : compiled;
}

const COMPILED_KEPT = 512;
const compiled = new Map<string, CompiledPattern | PatternProblem>();

function compiledOf(pattern: string): CompiledPattern | PatternProblem {
  let found = compiled.get(pattern);
  if (found === undefined) {
    if (compiled.size >= COMPILED_KEPT) compiled.clear();
    found = compilePathPattern(pattern);
    compiled.set(pattern, found);
  }
  return found;
}

/** Whether any of the rule's patterns matches; "error" when none could say. */
function pathMatches(rule: EntryRule, path: string): boolean | "error" {
  if (rule.pathPatterns.length === 0) return true;
  let errored = false;
  for (const pattern of rule.pathPatterns) {
    try {
      const compiled = compiledOf(pattern);
      if (!compiled.ok) {
        errored = true;
        continue;
      }
      if (compiled.test(path)) return true;
    } catch {
      errored = true;
    }
  }
  return errored ? "error" : false;
}

const methodMatches = (rule: EntryRule, method: string): boolean =>
  rule.methods === null ? method !== "CONNECT" : rule.methods.includes(method);

function judgeMethod(
  rules: readonly EntryRule[],
  method: string,
  path: string,
): EntryVerdict {
  for (const rule of rules) {
    if (rule.kind !== "block" || !methodMatches(rule, method)) continue;
    const hit = pathMatches(rule, path);
    if (hit === "error") return { pass: false, reason: "rule_error" };
    if (hit) return { pass: false, reason: "blocked" };
  }
  let errored = false;
  let pathOnly = false;
  for (const rule of rules) {
    if (rule.kind !== "allow") continue;
    const hit = pathMatches(rule, path);
    if (hit === "error") errored = true;
    if (hit !== true) continue;
    if (methodMatches(rule, method)) return { pass: true };
    pathOnly = true;
  }
  return {
    pass: false,
    reason: errored ? "rule_error" : pathOnly ? "method" : "path",
  };
}

/**
 * A path an upstream may read otherwise than the pattern did: a dot
 * segment, an empty one, a backslash, or an encoded dot or separator.
 */
export function hasPathTraversal(rawPath: string): boolean {
  const lower = rawPath.toLowerCase();
  if (
    lower.includes("\\") ||
    lower.includes("%2e") ||
    lower.includes("%2f") ||
    lower.includes("%5c")
  ) {
    return true;
  }
  const segments = rawPath.split("/").slice(1);
  return segments.some(
    (segment, i) =>
      segment === "." ||
      segment === ".." ||
      (segment === "" && i < segments.length - 1),
  );
}

const METHOD_TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/**
 * The path with each unreserved character's percent-encoding decoded (RFC
 * 3986 §6.2.2.2), as an upstream reads it: `/%61dmin` is `/admin`.
 */
function normalizedPath(path: string): string {
  return path.replace(/%([0-9A-Fa-f]{2})/g, (encoded, hex: string) => {
    const char = String.fromCharCode(Number.parseInt(hex, 16));
    return /^[A-Za-z0-9._~-]$/.test(char) ? char : encoded;
  });
}

/**
 * The request judged by every rule for its address: a matching block refuses
 * it, then a matching allow lets it through, and nothing matching refuses
 * it. Every method it names must pass, both as written and upper-cased: some
 * servers upper-case a method before acting on it (Rack's and express's
 * method override among them). The path is judged normalized; the upstream
 * is still sent it as written.
 */
export function judgeEntryRequest(
  rules: readonly EntryRule[],
  request: EntryRequest,
): EntryVerdict {
  if (
    rules.some((rule) => rule.pathPatterns.length > 0) &&
    hasPathTraversal(request.rawPath)
  ) {
    return { pass: false, reason: "traversal" };
  }
  if (request.methods.length === 0) return { pass: false, reason: "method" };
  const path = normalizedPath(request.path);
  for (const method of request.methods) {
    // Before upper-casing: letters outside ASCII upper-case into it.
    if (!METHOD_TOKEN.test(method)) return { pass: false, reason: "method" };
    for (const form of new Set([method.toUpperCase(), method])) {
      const verdict = judgeMethod(rules, form, path);
      if (!verdict.pass) return verdict;
    }
  }
  return { pass: true };
}

/**
 * The rules as the authorizer's answer carries them (`kind`, `methods`,
 * `path_patterns`), read field by field; null when any is not as told. A
 * pattern is not compiled here: one that does not compile refuses each
 * request it is asked about.
 */
export function entryRulesOf(value: unknown): EntryRule[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const rules: EntryRule[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      return null;
    }
    const { kind, methods, path_patterns } = item as Record<string, unknown>;
    if (kind !== "allow" && kind !== "block") return null;
    if (
      methods !== null &&
      (!Array.isArray(methods) ||
        methods.length === 0 ||
        !methods.every((method) =>
          (ENTRY_METHODS as readonly unknown[]).includes(method),
        ))
    ) {
      return null;
    }
    if (
      !Array.isArray(path_patterns) ||
      !path_patterns.every(
        (pattern) => typeof pattern === "string" && pattern.length > 0,
      )
    ) {
      return null;
    }
    rules.push({
      kind,
      methods: methods as string[] | null,
      pathPatterns: path_patterns as string[],
    });
  }
  return rules;
}

/**
 * The row hosts that open `host`, as `egressHostOf` keeps it: itself and,
 * for a name, `*.` with each name above it of two labels or more.
 */
export function egressHostsOpening(host: string): string[] {
  if (isIP(host) !== 0) return [host];
  const labels = host.split(".");
  const wildcards: string[] = [];
  for (let at = 1; at <= labels.length - 2; at += 1) {
    wildcards.push(`*.${labels.slice(at).join(".")}`);
  }
  return [host, ...wildcards];
}
