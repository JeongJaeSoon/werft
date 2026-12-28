import type {
  CommandNode,
  Redirection,
  Script,
  Statement,
  Word,
  WordPart,
} from "unbash";
import { parse } from "unbash";

/*
 * A shell command cut into the lines it is read in. Nothing is added to it
 * and nothing is left out: a line on the screen is a block, not a character,
 * so the lines put together are the command to the letter. One the parser
 * cannot read keeps its own lines and has no colours.
 */

/** What a piece of code is; its colour is in code-parts.tsx. */
export type Ink = "name" | "option" | "string" | "quiet";

export interface Run {
  readonly text: string;
  readonly ink?: Ink | undefined;
}

export interface CommandLine {
  readonly runs: readonly Run[];
  /** How deep it stands: what a pipe goes on to, or what a loop holds. */
  readonly depth: number;
  /** The next command of the same text, which stands a little apart. */
  readonly next: boolean;
}

const INKS = [undefined, "quiet", "name", "option", "string"] as const;
const PLAIN = 0;
const QUIET = 1;
const NAME = 2;
const OPTION = 3;
const STRING = 4;

/** Programs whose next words say what they do, and how many of them. */
const SUBCOMMANDS: Readonly<Record<string, number>> = {
  git: 1,
  npm: 1,
  pnpm: 1,
  yarn: 1,
  bun: 1,
  docker: 1,
  kubectl: 1,
  cargo: 1,
  go: 1,
  pip: 1,
  pip3: 1,
  uv: 1,
  brew: 1,
  terraform: 1,
  helm: 1,
  systemctl: 1,
  gh: 2,
  aws: 2,
  gcloud: 2,
};

interface Painted {
  readonly paint: Uint8Array;
  /** Where a line starts, and how deep it stands. */
  readonly breaks: ReadonlyMap<number, number>;
}

/** Null inside `$( … )`, where nothing starts a new line. */
type Depth = number | null;

function painted(source: string): Painted | null {
  let tree: ReturnType<typeof parse>;
  try {
    tree = parse(source);
  } catch {
    return null;
  }
  if (tree.errors?.length) return null;

  const paint = new Uint8Array(source.length).fill(QUIET);
  const breaks = new Map<number, number>();
  const put = (from: number, to: number, ink: number) =>
    paint.fill(ink, from, to);
  const cut = (at: number, depth: number) => {
    const before = source.slice(0, at);
    if (/\S/.test(before) && !/\n\s*$/.test(before)) breaks.set(at, depth);
  };
  const deeper = (depth: Depth) => (depth === null ? null : depth + 1);

  function part(piece: WordPart) {
    switch (piece.type) {
      case "SingleQuoted":
      case "DoubleQuoted":
      case "AnsiCQuoted":
      case "LocaleString":
        put(piece.pos, piece.end, STRING);
        return;
      case "CommandExpansion":
      case "ProcessSubstitution":
        put(piece.pos, piece.end, QUIET);
        // An escaped backtick has a text of its own, which its places are in.
        if (piece.script && piece.script.source === undefined)
          list(piece.script.commands, null);
        return;
    }
  }
  function word(at: Word | undefined, ink?: number) {
    if (!at) return;
    put(at.pos, at.end, ink ?? (at.text.startsWith("-") ? OPTION : PLAIN));
    for (const piece of at.parts ?? []) part(piece);
  }
  function redirect(at: Redirection) {
    put(at.pos, at.end, QUIET);
    if (at.type === "HereDoc") {
      put(at.body.pos, at.body.end, PLAIN);
      if (at.closing) put(at.closing.pos, at.closing.end, QUIET);
    } else if (at.target && !/^(\d+|-|\/dev\/null)$/.test(at.target.text))
      word(at.target);
  }
  type Item = Extract<CommandNode, { type: "Command" }>["suffix"][number];
  function item(at: Item) {
    if (at.type === "Word") return word(at);
    if (at.type !== "Assignment") return redirect(at);
    put(at.pos, at.end, PLAIN);
    if (at.value.type === "ArrayValue") {
      put(at.value.pos, at.value.end, QUIET);
      for (const element of at.value.elements) word(element);
    } else word(at.value, PLAIN);
  }

  function list(
    commands: readonly Statement[],
    depth: Depth,
    cutFirst = false,
  ) {
    commands.forEach((statement, index) => {
      if (depth !== null && (index > 0 || cutFirst)) cut(statement.pos, depth);
      node(statement.command, depth);
    });
  }
  /** The closing word goes back under the word that opened it. */
  function close(at: { pos: number; end: number }, depth: Depth, by: string) {
    if (depth !== null && source.slice(at.pos, at.end).endsWith(by))
      cut(at.end - by.length, depth);
  }
  function command(at: Extract<CommandNode, { type: "Command" }>) {
    at.prefix.forEach(item);
    at.suffix.forEach(item);
    if (!at.name) return;
    word(at.name, NAME);
    const program = at.name.text.split("/").pop() ?? "";
    let more = Object.hasOwn(SUBCOMMANDS, program)
      ? (SUBCOMMANDS[program] ?? 0)
      : 0;
    for (let index = 0; index < at.suffix.length && more > 0; index += 1) {
      const next = at.suffix[index];
      if (next?.type !== "Word") continue;
      // `git -C dir status`: the option takes the next word with it.
      if (/^-[cC]$/.test(next.text)) index += 1;
      if (next.text.startsWith("-")) continue;
      if (!/^[a-z][a-z-]*$/.test(next.text)) return;
      word(next, NAME);
      more -= 1;
    }
  }
  function node(at: Statement["command"], depth: Depth) {
    switch (at.type) {
      case "AndOr":
        at.commands.forEach((each, index) => {
          if (index > 0 && depth !== null) cut(each.pos, depth);
          node(each, depth);
        });
        return;
      case "Pipeline":
        at.commands.forEach((each, index) => {
          const before = at.commands[index - 1];
          const operator = at.operators[index - 1];
          if (before && operator && depth !== null) {
            const pipe = source.indexOf(operator, before.end);
            if (pipe >= 0 && pipe < each.pos) cut(pipe, depth + 1);
          }
          node(each, depth);
        });
        return;
      case "Command":
        command(at);
        return;
      case "Redirected":
        node(at.command, depth);
        at.redirects.forEach(redirect);
        return;
      case "Subshell":
      case "BraceGroup":
        list(at.body.commands, null);
        return;
      case "For":
      case "Select":
        put(at.name.pos, at.name.end, PLAIN);
        for (const each of at.wordlist ?? []) word(each);
        list(at.body.commands, deeper(depth), true);
        close(at, depth, "done");
        return;
      case "ArithmeticFor":
        list(at.body.commands, deeper(depth), true);
        close(at, depth, "done");
        return;
      case "While":
        list(at.clause.commands, null);
        list(at.body.commands, deeper(depth), true);
        close(at, depth, "done");
        return;
      case "If": {
        list(at.clause.commands, null);
        list(at.then.commands, deeper(depth), true);
        for (const elif of at.elif) {
          if (depth !== null) cut(elif.pos, depth);
          list(elif.clause.commands, null);
          list(elif.then.commands, deeper(depth), true);
        }
        const first = at.else?.commands[0];
        if (at.else && first) {
          const word = source.lastIndexOf("else", first.pos);
          if (depth !== null && word > at.pos) cut(word, depth);
          list(at.else.commands, deeper(depth), true);
        }
        close(at, depth, "fi");
        return;
      }
      case "Case":
        word(at.word);
        for (const each of at.items) {
          for (const pattern of each.pattern) word(pattern);
          list(each.body.commands, null);
        }
        return;
      case "Function":
        word(at.name, NAME);
        if (at.body.type !== "CompoundList") node(at.body, depth);
        return;
      case "Coproc":
        if (at.body.type !== "CompoundList") node(at.body, depth);
        return;
      case "TestCommand":
      case "ArithmeticCommand":
        put(at.pos, at.end, PLAIN);
        return;
    }
  }
  list((tree as Script).commands, 0);
  return { paint, breaks };
}

export function commandLines(source: string): readonly CommandLine[] {
  const got = painted(source);
  const lines: CommandLine[] = [];
  let from = 0;
  let depth = 0;
  let next = false;
  const runs = (to: number): Run[] => {
    if (!got) return [{ text: source.slice(from, to) }];
    const found: Run[] = [];
    for (let start = from; start < to; ) {
      let end = start;
      while (end < to && got.paint[end] === got.paint[start]) end += 1;
      const text = source.slice(start, end);
      found.push({
        text,
        ink: /\S/.test(text) ? INKS[got.paint[start] ?? PLAIN] : undefined,
      });
      start = end;
    }
    return found;
  };
  const push = (to: number) => {
    if (to > from) lines.push({ runs: runs(to), depth, next });
    from = to;
  };
  for (let at = 1; at < source.length; at += 1) {
    const cut = got?.breaks.get(at);
    if (cut !== undefined) {
      push(at);
      depth = cut;
      next = cut === 0;
    } else if (source[at - 1] === "\n") {
      push(at);
      depth = 0;
      next = false;
    }
  }
  push(source.length);
  return lines;
}
