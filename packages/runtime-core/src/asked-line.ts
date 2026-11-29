import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { workspaceAskPatterns } from "./workspace-ask-patterns.ts";
import { WORKSPACE_POLICY } from "./workspace-policy.ts";

/**
 * A shell line or a file write an engine asked a person about, read by the
 * workspace policy. What holds a session is its container, the egress
 * allowlist and the token it is given, so an engine's ask is not a gate, and
 * an adapter answers for the engine instead of putting a card to a person.
 * Two readings, both of the same lists the engines' rules are made from:
 *
 * - `keptForPerson`: the wide one. Everything passes but what the policy
 *   still keeps for a person and can be seen in the line: a part an ask rule
 *   names, a write to a secret, `.git` or engine-settings path, and a path
 *   that leaves the workspace. A line that cannot be split with certainty
 *   (a substitution, a pipe, a variable) passes unless one of those shows in
 *   its text.
 * - `askedLineRefusal`: the narrow one, for a mode where another judge (the
 *   Claude engine's auto classifier) stands behind the ask and must not be
 *   overruled. A line passes only when it splits with certainty and every
 *   part is a command the policy allows. A single `|` splits it there: what
 *   flows through a pipe is data, and each side is judged as its own part.
 *
 * The Claude engine asks about a line its parser does not read to the end (a
 * file redirect and a heredoc after `&&`), and it does not say why it asked
 * in a way to rely on, so the line is read here rather than taken on the
 * engine's word.
 */
const policy = WORKSPACE_POLICY;

/**
 * Readers the Claude engine runs unasked on its own, so no allow rule names
 * them. Here nothing has judged the line, so they are named.
 */
const READERS = ["cat", "head", "tail", "wc", "ls", "pwd", "grep"];
/** Their operands are text, never a path. */
const PRINTERS = ["echo", "printf"];
/** `a..b` is a range and `origin/main` a ref there; the ask patterns guard them. */
const REF_COMMANDS = ["git", "gh"];

// `sed` is not in the narrow list: its script is a language of its own.
const NARROW = [
  ...policy.git.allow,
  ...policy.fs.allow,
  ...READERS,
  ...PRINTERS,
].map((command) => command.split(" "));

/**
 * The Claude engine asks for a write under most dot names of its own accord
 * (`.gitmodules`, `.vscode/`, `.husky/`, a shell profile). The narrow
 * reading must not pass what the engine asked about for a rule of its own,
 * so there a written path may name only these.
 */
const OPEN_DOT_DIRECTORY = ".github";
const OPEN_DOT_FILES = [".gitignore", ".editorconfig"];

const BARE = /[\w./:=@+,%-]/;
const DELIMITER = /^[A-Za-z_][A-Za-z0-9_]*$/;

type Part = {
  words: string[];
  /** A `~` or `^` inside a word, unquoted: a git revision's (`HEAD~1`, `HEAD^`). */
  revision?: string;
  /** The words as they were written, quotes included. */
  written: string[];
  redirect?: { op: ">" | ">>"; target: string };
  /** The part reads a quoted heredoc's body on its stdin. */
  heredoc?: true;
  /** The part reads what a `|` before it gives. */
  piped?: true;
};

type Token =
  | { kind: "word"; text: string; written: string; revision?: string }
  | { kind: "end"; op: "&&" | ";" | "\n" | "|" }
  | { kind: "redirect"; op: ">" | ">>" }
  | { kind: "heredoc" };

/**
 * The tokens of a line, or why it cannot be split with certainty. A single
 * `|` ends a command only under `pipes`: each side of it is then judged as a
 * command of its own. Under `revisions`, a `~` or `^` inside a word is a
 * letter of it: the shell reads `~` as a home only where a word or a value
 * after `=` or `:` starts, so `HEAD~1` and `HEAD^` are revisions.
 */
function tokensOf(
  command: string,
  pipes: boolean,
  revisions = false,
): Token[] | string {
  const tokens: Token[] = [];
  let pending: string | undefined;
  let i = 0;
  while (i < command.length) {
    const char = command[i] as string;
    if (char === " " || char === "\t") {
      i += 1;
      continue;
    }
    if (char === "\n") {
      i += 1;
      if (pending !== undefined) {
        // The body is data: it runs nothing under a quoted delimiter.
        const close = `\n${pending}`;
        const from = i - 1;
        let end = command.indexOf(close, from);
        while (
          end !== -1 &&
          end + close.length < command.length &&
          command[end + close.length] !== "\n"
        ) {
          end = command.indexOf(close, end + 1);
        }
        if (end === -1) return "a heredoc without its end";
        i = end + close.length;
        pending = undefined;
      }
      tokens.push({ kind: "end", op: "\n" });
      continue;
    }
    if (pending !== undefined) return "text after a heredoc start";
    if (char === "&") {
      if (command[i + 1] !== "&") return "a background job";
      tokens.push({ kind: "end", op: "&&" });
      i += 2;
      continue;
    }
    if (char === ";") {
      tokens.push({ kind: "end", op: ";" });
      i += 1;
      continue;
    }
    if (char === "|" && pipes) {
      // `||` and `|&` stay unsplit.
      const next = command[i + 1];
      if (next === "|" || next === "&") return "a | outside a quote";
      tokens.push({ kind: "end", op: "|" });
      i += 1;
      continue;
    }
    if (char === ">") {
      const glued = i > 0 && BARE.test(command[i - 1] as string);
      const op = command[i + 1] === ">" ? ">>" : ">";
      i += op.length;
      if (glued || "&|(>".includes(command[i] ?? "")) {
        return "a redirect that is not a plain file";
      }
      tokens.push({ kind: "redirect", op });
      continue;
    }
    if (char === "<") {
      const quote = command[i + 2];
      if (command[i + 1] !== "<" || (quote !== "'" && quote !== '"')) {
        return "an input redirect other than a quoted heredoc";
      }
      const close = command.indexOf(quote, i + 3);
      const delimiter = close === -1 ? "" : command.slice(i + 3, close);
      if (!DELIMITER.test(delimiter)) return "a heredoc delimiter";
      pending = delimiter;
      tokens.push({ kind: "heredoc" });
      i = close + 1;
      continue;
    }
    let text = "";
    let revision: string | undefined;
    const start = i;
    for (; i < command.length; i += 1) {
      const next = command[i] as string;
      const before = command[i - 1] ?? "";
      if (BARE.test(next)) {
        text += next;
      } else if (
        revisions &&
        (next === "~" || next === "^") &&
        i > start &&
        // After a `/` it starts a name: a pattern to a shell with extended globs.
        (/[\w.@+,%-]/.test(before) || before === "~" || before === "^")
      ) {
        text += next;
        revision ??= next;
      } else if (next === "'") {
        const close = command.indexOf("'", i + 1);
        if (close === -1) return "an open quote";
        text += command.slice(i + 1, close);
        i = close;
      } else if (next === '"') {
        const close = command.indexOf('"', i + 1);
        if (close === -1) return "an open quote";
        const quoted = command.slice(i + 1, close);
        if (/[$`\\!]/.test(quoted)) return "an expansion in a quote";
        text += quoted;
        i = close;
      } else if (" \t\n;&<>".includes(next) || (pipes && next === "|")) {
        break;
      } else {
        return `a ${next} outside a quote`;
      }
    }
    tokens.push({
      kind: "word",
      text,
      written: command.slice(start, i),
      ...(revision === undefined ? {} : { revision }),
    });
  }
  return pending === undefined ? tokens : "a heredoc without its body";
}

/** The parts of a line, or why it is not a plain list of simple commands. */
export function partsOf(
  command: string,
  pipes = false,
  revisions = false,
): Part[] | string {
  const tokens = tokensOf(command, pipes, revisions);
  if (typeof tokens === "string") return tokens;
  const parts: Part[] = [];
  let current: Part = { words: [], written: [] };
  let dangling = false;
  let piped = false;
  const empty = () =>
    current.words.length === 0 && current.redirect === undefined;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i] as Token;
    if (piped) current.piped = true;
    if (token.kind === "heredoc") {
      // A heredoc with no command before it feeds nothing.
      if (!empty()) current.heredoc = true;
    } else if (token.kind === "word") {
      current.words.push(token.text);
      current.written.push(token.written);
      if (token.revision !== undefined) current.revision ??= token.revision;
    } else if (token.kind === "redirect") {
      const target = tokens[i + 1];
      if (target?.kind !== "word" || current.redirect !== undefined) {
        return "a redirect without one target";
      }
      // A file written is no revision.
      if (target.revision !== undefined) {
        return `a ${target.revision} outside a quote`;
      }
      current.redirect = { op: token.op, target: target.text };
      i += 1;
    } else if (!empty()) {
      parts.push(current);
      current = { words: [], written: [] };
      dangling = token.op === "&&" || token.op === "|";
      piped = token.op === "|";
    } else if (token.op !== "\n") {
      return "an empty command";
    }
  }
  if (!empty()) parts.push(current);
  else if (dangling) return "an empty command";
  return parts.length === 0 ? "an empty command" : parts;
}

const globOf = (pattern: string, any: string) =>
  pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, any);

/** The ask rules by the command each starts with; `*` is any run of characters. */
const ASK_RULES = new Map<string, RegExp[]>();
const ASK_RULES_ANY_COMMAND: RegExp[] = [];
for (const pattern of workspaceAskPatterns()) {
  const [head = ""] = pattern.split(" ");
  const rule = new RegExp(`^${globOf(pattern, "[\\s\\S]*")}$`);
  const rules = head.includes("*")
    ? ASK_RULES_ANY_COMMAND
    : ASK_RULES.get(head);
  if (rules === undefined) ASK_RULES.set(head, [rule]);
  else rules.push(rule);
}

/** A command by its name, whatever directory it was called from. */
const nameOf = (word: string) => word.slice(word.lastIndexOf("/") + 1);

/** The other names grep is installed under; each takes grep's options. */
const GREP_ALIASES = ["egrep", "fgrep", "zgrep", "zegrep", "zfgrep", "ggrep"];
const TOOLS = ["git", "gh", "grep"];
/**
 * A command by the name it is judged by: an alias of grep is grep, and git,
 * gh and grep are known in any case (`EGREP`, `Git`), as a file system
 * that ignores case finds them.
 */
const toolOf = (word: string) => {
  const name = nameOf(word);
  const lower = name.toLowerCase();
  if (GREP_ALIASES.includes(lower)) return "grep";
  return TOOLS.includes(lower) ? lower : name;
};

/** A text longer than this, or more tries than this, is not matched but kept. */
const ASKED_TEXT_READ = 4_000;
const ASKED_TRIES = 32;

/**
 * Whether an ask rule names a command in these words. The rules are written
 * for a command at the start of its text, and the engine takes a wrapper off
 * before it tries them (`env X=1 cmd`, `xargs cmd`, `command cmd`,
 * `X=1 cmd`). Which word starts the command is not known here, so the rules
 * are tried from every word that names one of their commands, by its own
 * name or its base name (`/usr/bin/git` is `git`, `egrep` is `grep`). A file
 * operand named like such a command starts a try as well; what `echo` prints
 * is text.
 * The tries and the text of each are bounded: past either limit the words
 * count as asked.
 */
function namesAsked(
  words: readonly string[],
  tail = "",
  anyCase = true,
): boolean {
  const starts = PRINTERS.includes(nameOf(words[0] ?? "")) ? 1 : words.length;
  let tries = 0;
  for (let i = 0; i < Math.max(starts, 1); i += 1) {
    const word = words[i] ?? "";
    if (i > 0 && /\s/.test(word)) continue;
    // The narrow reading matches names as written, so only an alias of
    // grep is grep there.
    const tool = anyCase
      ? toolOf(word)
      : GREP_ALIASES.includes(nameOf(word))
        ? "grep"
        : nameOf(word);
    for (const name of new Set([word, nameOf(word), tool])) {
      const rules = ASK_RULES.get(name) ?? [];
      if (rules.length === 0 && ASK_RULES_ANY_COMMAND.length === 0) continue;
      tries += 1;
      const text = [name, ...words.slice(i + 1)].join(" ") + tail;
      if (tries > ASKED_TRIES || text.length > ASKED_TEXT_READ) return true;
      if (
        rules.some((rule) => rule.test(text)) ||
        ASK_RULES_ANY_COMMAND.some((rule) => rule.test(text))
      ) {
        return true;
      }
    }
  }
  return false;
}

const SENSITIVE = policy.sensitiveEditPaths.map((pattern) => {
  const source = pattern
    .split("**/")
    .map((piece) =>
      piece
        .split("/**")
        .map((inner) => globOf(inner, "[^/]*"))
        .join("(?:/.*)?"),
    )
    .join("(?:.*/)?");
  return new RegExp(`^${source}$`, "i");
});

/** Where a line runs: the workspace, and the directory its shell stands in. */
export type LinePlace = {
  workspace: string;
  /** Undefined when it is not known; then nothing passes. */
  shell: string | undefined;
};

type Place = { root: string; base: string };

function placeOf(at: LinePlace): Place | string {
  if (at.shell === undefined) return "a shell whose place is not known";
  try {
    const root = realpathSync(at.workspace);
    const base = realpathSync(at.shell);
    return base === root || base.startsWith(root + sep)
      ? { root, base }
      : "a shell outside the workspace";
  } catch {
    return "a workspace that does not resolve";
  }
}

const inside = (root: string, path: string) =>
  path === root || path.startsWith(root + sep);

/** A path as the workspace names it: as it is spelled, and where links lead it. */
type Located = { spelled: string; real: string };

/**
 * The path inside the workspace, or undefined when it leaves: by its
 * spelling, or by a link on the way, as the Claude engine judges one. A
 * `..` is refused outright: after a link it climbs from where the link
 * leads, not from where it is written.
 */
function locate(place: Place, path: string): Located | undefined {
  if (path.startsWith("~") || path.split("/").includes("..")) return undefined;
  const full = resolve(place.base, path);
  if (!inside(place.root, full)) return undefined;
  const found = existing(place.root, full);
  if (found === undefined) return undefined;
  const { at, real } = found;
  if (!inside(place.root, real)) return undefined;
  const named = (target: string) =>
    relative(place.root, target).split(sep).join("/");
  return {
    spelled: named(full),
    real: named(resolve(real, relative(at, full))),
  };
}

/** What each path resolved to while one line is read: its readings ask for the same paths again and again. */
let resolved: Map<string, { at: string; real: string } | undefined> | undefined;
/**
 * Whether a reading of the line read now, or of a script in it, was not
 * followed to its end though it holds what would be taken out: the line then
 * goes to a person where nothing else keeps it.
 */
let unfollowed = false;

/** The nearest existing path at or above `full`, and where it leads. */
function existing(root: string, full: string) {
  const key = `${root}\0${full}`;
  if (resolved?.has(key)) return resolved.get(key);
  let found: { at: string; real: string } | undefined;
  let at = full;
  for (;;) {
    try {
      lstatSync(at);
      break;
    } catch {
      if (at === root) {
        resolved?.set(key, undefined);
        return undefined;
      }
      at = dirname(at);
    }
  }
  try {
    found = { at, real: realpathSync(at) };
  } catch {
    found = undefined;
  }
  resolved?.set(key, found);
  return found;
}

/** A secret, `.git` or engine-settings path, by its name or through a link to one. */
const sensitive = (located: Located) =>
  SENSITIVE.some(
    (rule) => rule.test(located.spelled) || rule.test(located.real),
  );

/**
 * Whether a word plainly names a place outside the workspace: a home, a
 * climb, a link that leads out, or an absolute path whose first name exists.
 * `/re/` in an awk or sed script is a pattern: nothing is called that.
 */
function plainlyOutside(place: Place, word: string): boolean {
  if (word === "/dev/null" || locate(place, word) !== undefined) return false;
  if (!word.startsWith("/")) return true;
  try {
    const first = word.split("/").find((name) => name !== "" && name !== ".");
    // No name at all is the root itself.
    if (first !== undefined) lstatSync(`/${first}`);
    return true;
  } catch {
    return false;
  }
}

/** What in a word may be a path: itself, or the value an option or a `key=` carries. */
function pathsIn(word: string): string[] {
  const value = word.includes("=") ? [word.slice(word.indexOf("=") + 1)] : [];
  if (word.startsWith("--")) return value;
  // `-f/etc/hosts` carries a path inside the option.
  return word.startsWith("-") ? [...value, word.slice(2)] : [...value, word];
}

/**
 * Why a word given to a command that may do anything with it goes to a
 * person: it plainly leaves the workspace, or (when the command may write)
 * it names a secret, `.git` or engine-settings path.
 */
function wordKept(
  place: Place,
  word: string,
  mayWrite: boolean,
): string | null {
  for (const path of pathsIn(word)) {
    if (path === "") continue;
    if (plainlyOutside(place, path)) return "a path outside the workspace";
    const located = mayWrite ? locate(place, path) : undefined;
    if (located !== undefined && sensitive(located)) {
      return "a path that goes to a person";
    }
  }
  return null;
}

function dotNamed(segments: string[]): boolean {
  return segments.some(
    (segment, index) =>
      segment.startsWith(".") &&
      !(index === 0 && segment === OPEN_DOT_DIRECTORY) &&
      !(index === segments.length - 1 && OPEN_DOT_FILES.includes(segment)),
  );
}

/** Why a write to this path goes to a person, or null. */
function writeKept(place: Place, path: string, narrow: boolean): string | null {
  const located = locate(place, path);
  if (located === undefined) return "a path outside the workspace";
  if (located.spelled === "" || located.real === "") {
    return "a write to the workspace itself";
  }
  if (sensitive(located) || (narrow && dotNamed(located.spelled.split("/")))) {
    return "a written path that goes to a person";
  }
  return null;
}

/** Commands that take what comes on stdin as text, never as a name or a path. */
const TEXT_FILTERS = ["cat", "head", "tail", "wc", "grep"];

/** Where gh takes a pull request's or an issue's body as text. */
const GH_BODY_TOPICS = ["pr", "issue"];
const GH_BODY_VERBS = ["create", "comment", "edit", "review"];

/** Whether a value flag in these words is given `-`, stdin. */
const fromStdin = (words: readonly string[], flags: readonly string[]) =>
  words.some(
    (word, at) =>
      flags.some((flag) => flag.startsWith("--") && word === `${flag}=-`) ||
      (flags.includes(word) && words[at + 1] === "-"),
  );

/** Whether these words are a filter that reads stdin as text only. */
function filterReadsText(words: readonly string[]): boolean {
  const [name] = words;
  if (!TEXT_FILTERS.includes(name ?? "")) return false;
  // `wc --files0-from=-` reads the names of files from stdin, and wc takes
  // a long option by any unique start of its name (`--f=-`).
  return !(
    name === "wc" &&
    words.some((word) => {
      const option = word.split("=")[0] as string;
      return option.length > 2 && "--files0-from".startsWith(option);
    })
  );
}

/**
 * Whether these words read stdin as text only: a filter, a commit message,
 * or the body of a pull request or an issue.
 */
function readsHeredocAsText(words: readonly string[]): boolean {
  const [name, verb, action] = words;
  if (TEXT_FILTERS.includes(name ?? "")) return filterReadsText(words);
  if (name === "gh") {
    return (
      GH_BODY_TOPICS.includes(verb ?? "") &&
      GH_BODY_VERBS.includes(action ?? "") &&
      fromStdin(words, ["--body-file", "-F"])
    );
  }
  if (name !== "git" || verb !== "commit") return false;
  // Anything else may read stdin before the message (`--pathspec-from-file=-`,
  // `--patch`), take `-F` as its own value (`-m -F -`), or open an editor
  // that inherits the heredoc (`-e`), so only flags without a value stand
  // beside the one `-F -`. `--file` is an ask rule's.
  const rest = words.slice(2);
  const at = rest.indexOf("-F");
  return (
    at !== -1 &&
    rest[at + 1] === "-" &&
    rest.every(
      (word, index) =>
        index === at || index === at + 1 || COMMIT_FLAGS.includes(word),
    )
  );
}

/** `git commit` flags that take no value and read nothing. */
const COMMIT_FLAGS = [
  "-a",
  "--all",
  "--amend",
  "-s",
  "--signoff",
  "-n",
  "--no-verify",
  "-q",
  "--quiet",
  "--allow-empty",
  "--allow-empty-message",
  "--no-edit",
];

const startsWith = (words: string[], command: string[]) =>
  command.every((token, index) => words[index] === token);

/** git options before its command that change only how it prints or locks. */
const GIT_PLAIN_GLOBALS = [
  "--version",
  "--help",
  "--no-pager",
  "-P",
  "--no-optional-locks",
  "--literal-pathspecs",
  "--no-replace-objects",
];

/**
 * git options whose value is a program git runs: `git grep
 * --open-files-in-pager`, `git difftool --extcmd`, `git rebase --exec`,
 * `git push --exec`, `git fetch --upload-pack`, `git push --receive-pack`.
 */
const GIT_RUNNING_OPTIONS = [
  "--open-files-in-pager",
  "--extcmd",
  "--exec",
  "--upload-pack",
  "--receive-pack",
  "--authors-prog",
];
/**
 * The short options of those, by the git command that has one, with the
 * letters whose value is the rest of a cluster (`git grep -eFOO` is a pattern).
 */
const GIT_RUNNING_SHORT: Readonly<Record<string, [string, string]>> = {
  grep: ["O", "efABCm"],
  difftool: ["x", "t"],
  rebase: ["x", "sXCS"],
  "ls-remote": ["u", "o"],
};
/** git commands that run what the line gives them, whatever the options. */
const GIT_RUNNING_VERBS = ["filter-branch", "send-email", "instaweb", "daemon"];

/** Whether a short-option cluster sets `letter` before a letter that takes the rest as its value. */
function clusterSets(
  word: string,
  [letter, values]: [string, string],
): boolean {
  if (!/^-[^-]/.test(word)) return false;
  for (const char of word.slice(1)) {
    if (char === letter) return true;
    if (values.includes(char)) return false;
  }
  return false;
}

/** `git config` options that only read or shape what is read. */
const CONFIG_READ_OPTIONS = [
  "--",
  "--get-urlmatch",
  "--get",
  "--get-all",
  "--get-regexp",
  "--list",
  "-l",
  "--local",
  "--show-origin",
  "--show-scope",
  "--name-only",
  "-z",
  "--null",
  "--all",
  "--bool",
  "--int",
  "--bool-or-int",
  "--path",
  "--expiry-date",
  "--no-type",
];
const CONFIG_READ_ACTIONS = [
  "--get-urlmatch",
  "--get",
  "--get-all",
  "--get-regexp",
  "--list",
  "-l",
];
/** Keys a narrow line may set: who the commits are by, and nothing that runs. */
const CONFIG_KEYS_SET = ["user.name", "user.email"];
/** Verbs of the newer `git config <verb>` form. */
const CONFIG_VERBS = [
  "get",
  "list",
  "set",
  "unset",
  "edit",
  "rename-section",
  "remove-section",
];

const configOption = (word: string) =>
  CONFIG_READ_OPTIONS.includes(word) ||
  /^-[lz]+$/.test(word) ||
  /^--type=\w+$/.test(word);

/**
 * Whether `git config`, after its verb, only reads, or sets who the commits
 * are by. Anything else may set a key that makes git run a program
 * (`core.hooksPath`, `core.editor`, `core.fsmonitor`) or open an editor.
 */
function configReads(rest: readonly string[]): boolean {
  const setOption = (word: string) => word === "--local" || word === "--";
  const options = rest.filter((word) => word.startsWith("-"));
  const operands = rest.filter((word) => !word.startsWith("-"));
  const userKey = (key: string | undefined) =>
    CONFIG_KEYS_SET.includes((key ?? "").toLowerCase());
  const [first] = operands;
  if (first !== undefined && CONFIG_VERBS.includes(first)) {
    if (first === "get" || first === "list") return options.every(configOption);
    return (
      first === "set" &&
      operands.length === 3 &&
      userKey(operands[1]) &&
      options.every(setOption)
    );
  }
  if (operands.length === 2 && userKey(first) && options.every(setOption)) {
    return true;
  }
  if (options.every(configOption)) {
    return (
      options.some(
        (word) =>
          CONFIG_READ_ACTIONS.includes(word) || /^-[lz]*l[lz]*$/.test(word),
      ) || operands.length === 1
    );
  }
  return false;
}

/** grep options that take a value; a short one takes the rest of its cluster or the next word. */
const GREP_SHORT_VALUES = "efmABCdD";
// Joined strings: tests/architecture.test.ts reads a quote right after the
// word from as an import.
const GREP_LONG_VALUES = [
  "--regexp --file --max-count --after-context --before-context --context",
  "--directories --devices --label --include --exclude --exclude-dir",
  "--exclude-from --binary-files",
]
  .join(" ")
  .split(" ");
/** grep options whose value is a file of patterns or names. */
const GREP_LISTS = "--exclude-from --file".split(" ");
const GREP_LONG_FLAGS = ["--recursive", "--dereference-recursive"];

/** A long grep option by its full name, as GNU getopt takes a unique start of one. */
function grepLong(option: string): string | undefined {
  const known = [...GREP_LONG_VALUES, ...GREP_LONG_FLAGS];
  if (known.includes(option)) return option;
  const starts = known.filter((name) => name.startsWith(option));
  return starts.length === 1 ? starts[0] : undefined;
}

/** What grep is given: whether it recurses, the files it reads, and whether a pattern came by option. */
function grepOperands(words: readonly string[]): {
  recurses: boolean;
  /** What it searches. */
  files: string[];
  /** Files it reads patterns or names from. */
  lists: string[];
} {
  let recurses = false;
  let patterned = false;
  const files: string[] = [];
  const lists: string[] = [];
  const positional: string[] = [];
  const recurse = (value: string) =>
    value !== "" && "recurse".startsWith(value);
  for (let i = 1; i < words.length; i += 1) {
    const word = words[i] as string;
    if (word === "--") {
      positional.push(...words.slice(i + 1));
      break;
    }
    if (word.startsWith("--")) {
      const cut = word.indexOf("=");
      const option = grepLong(cut === -1 ? word : word.slice(0, cut));
      if (option === undefined) continue;
      if (GREP_LONG_FLAGS.includes(option)) {
        recurses = true;
        continue;
      }
      let value = word.slice(cut + 1);
      if (cut === -1) {
        i += 1;
        value = words[i] ?? "";
      }
      if (option === "--directories" && recurse(value)) recurses = true;
      if (option === "--regexp" || option === "--file") patterned = true;
      if (GREP_LISTS.includes(option)) lists.push(value);
      continue;
    }
    if (word.startsWith("-") && word.length > 1) {
      for (let at = 1; at < word.length; at += 1) {
        const letter = word[at] as string;
        if (letter === "r" || letter === "R") recurses = true;
        if (!GREP_SHORT_VALUES.includes(letter)) continue;
        let value = word.slice(at + 1);
        if (value === "") {
          i += 1;
          value = words[i] ?? "";
        }
        if (letter === "d" && recurse(value)) recurses = true;
        if (letter === "e" || letter === "f") patterned = true;
        if (letter === "f") lists.push(value);
        break;
      }
      continue;
    }
    positional.push(word);
  }
  files.push(...(patterned ? positional : positional.slice(1)));
  return { recurses, files, lists };
}

/** What in a git or gh word may be a path: an option's value, a glued cluster's tail, `@file`, a `file#label`. What follows a `:` is {@link rootRelative}'s. */
function refPathsIn(word: string, globbed = false): string[] {
  const found = new Set([word, ...pathsIn(word)]);
  // A cluster of short options ends in the last one's value (`-nF.env`):
  // a value may start after any option letter.
  if (/^-[^-]/.test(word)) {
    for (
      let at = 2;
      at < word.length &&
      at <= CLUSTER_LETTERS + 1 &&
      /\w/.test(word[at - 1] ?? "");
      at += 1
    ) {
      found.add(word.slice(at));
    }
  }
  for (const path of [...found]) {
    if (path.startsWith("@")) found.add(path.slice(1));
    if (path.includes("#")) found.add(path.slice(0, path.indexOf("#")));
    // A shell with extended globs reads `a~b` as a less b.
    if (globbed) for (const piece of path.split(/[~^]/)) found.add(piece);
  }
  return [...found];
}

/** The paths in a word that git may read from the repository's top: what follows any `:`, with a pathspec's magic taken off. */
function rootRelative(word: string): string[] {
  const found: string[] = [];
  // git splits `<rev>:<path>` at the first `:` outside `@{…}`, and
  // `:<n>:<path>` at the second.
  const colons: number[] = [];
  let depth = 0;
  for (let at = 0; at < word.length && colons.length < 3; at += 1) {
    if (word[at] === "{") depth += 1;
    else if (word[at] === "}" && depth > 0) depth -= 1;
    else if (word[at] === ":" && depth === 0) colons.push(at);
  }
  for (const at of colons) {
    const rest = word.slice(at + 1);
    // `:/x` is `:(top)x` in short, as `:!x` and `:^x` leave x out.
    const magic = /^(\([^)]*\)|[^\w.(]*)/.exec(rest);
    found.push(rest, rest.slice(magic?.[0].length ?? 0));
  }
  return found;
}

/** What a git verb is given past its options, by the options that take a value. */
function gitOperands(
  rest: readonly string[],
  shortValues: string,
  longValues: readonly string[],
): { operands: string[]; pathspecs: string[] | undefined } {
  const operands: string[] = [];
  for (let i = 0; i < rest.length; i += 1) {
    const word = rest[i] as string;
    if (word === "--") return { operands, pathspecs: rest.slice(i + 1) };
    if (word.startsWith("--")) {
      // git takes a long option by any unique start of its name.
      const option = word.split("=")[0] as string;
      if (
        !word.includes("=") &&
        option.length > 2 &&
        longValues.some((full) => full.startsWith(option))
      ) {
        i += 1;
      }
      continue;
    }
    if (word.startsWith("-") && word !== "-") {
      const at = [...word.slice(1)].findIndex((l) => shortValues.includes(l));
      if (at !== -1 && at + 2 === word.length) i += 1;
      continue;
    }
    operands.push(word);
  }
  return { operands, pathspecs: undefined };
}

/**
 * Which of these options the words before any `--` leave set, by their long
 * name: a short cluster's letter or a long option by its name or a start of
 * it, the last of it and its `--no-` form winning. An option that takes a
 * value takes the next word when none is glued to it.
 */
function optionsSet(
  words: readonly string[],
  options: readonly (readonly [letter: string, long: string])[],
  shortValues = "",
  longValues: readonly string[] = [],
): Set<string> {
  const longs = options.map(([, long]) => long);
  const named = (option: string) =>
    option.length > 2 ? longs.filter((full) => full.startsWith(option)) : [];
  const set = new Set<string>();
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i] as string;
    if (word === "--") break;
    if (word.startsWith("--")) {
      const option = word.split("=")[0] as string;
      const on = named(option);
      for (const long of on) set.add(long);
      if (on.length === 0 && option.startsWith("--no-")) {
        for (const long of named(`--${option.slice(5)}`)) set.delete(long);
      }
      if (
        !word.includes("=") &&
        option.length > 2 &&
        longValues.some((full) => full.startsWith(option))
      ) {
        i += 1;
      }
      continue;
    }
    if (!/^-[^-]/.test(word)) continue;
    for (let at = 1; at < word.length; at += 1) {
      const letter = word[at] as string;
      for (const [short, long] of options) {
        if (short === letter) set.add(long || `-${short}`);
      }
      if (shortValues.includes(letter)) {
        if (at + 1 === word.length) i += 1;
        break;
      }
    }
  }
  return set;
}

/**
 * Whether git would read `word` as a revision when it is also a path: a
 * branch, tag or remote-tracking branch of that name (git checks out a
 * remote's branch by its short name), a revision spelling, or an object
 * name, in the repository git runs in, found by walking up out of `from`.
 * A repository it cannot find counts as one.
 */
function namesRevision(word: string, from: string): boolean {
  if (/[~^:]|@\{|^@$|^-|^[0-9a-f]{4,40}$|^[A-Z_]*HEAD$/.test(word)) {
    return true;
  }
  let gitDir: string | undefined;
  for (let dir = from; gitDir === undefined; dir = dirname(dir)) {
    const dotGit = resolve(dir, ".git");
    try {
      gitDir = lstatSync(dotGit).isDirectory()
        ? dotGit
        : resolve(
            dir,
            (
              /^gitdir: (.*)$/m.exec(readFileSync(dotGit, "utf8"))?.[1] ?? ""
            ).trim(),
          );
    } catch {
      if (dirname(dir) === dir) return true;
    }
  }
  let common = gitDir;
  try {
    common = resolve(
      gitDir,
      readFileSync(resolve(gitDir, "commondir"), "utf8").trim(),
    );
  } catch {}
  const names = [`refs/heads/${word}`, `refs/tags/${word}`];
  const exists = (path: string) => {
    try {
      return lstatSync(path).isFile();
    } catch {
      return false;
    }
  };
  if (
    names.some(
      (name) => exists(resolve(common, name)) || exists(resolve(gitDir, name)),
    )
  ) {
    return true;
  }
  try {
    for (const remote of readdirSync(resolve(common, "refs/remotes"))) {
      if (exists(resolve(common, "refs/remotes", remote, word))) return true;
    }
  } catch {}
  try {
    const packed = readFileSync(resolve(common, "packed-refs"), "utf8");
    return packed.split("\n").some((line) => {
      const ref = line.split(" ")[1] ?? "";
      return (
        names.includes(ref) ||
        ref.replace(/^refs\/remotes\/[^/]+\//, "\0") === `\0${word}`
      );
    });
  } catch {
    return false;
  }
}

/**
 * Why a git verb writes the whole work tree, or what in it the line does not
 * name, over a kept path: a pathspec of the workspace's top (`.`, `:/`), one
 * that only leaves paths out (`:!x`), another branch's tree, or ignored and
 * untracked files cleaned or stashed away.
 */
function workTreeKept(
  verb: string,
  rest: readonly string[],
  place: Place,
): string | null {
  const whole = "a write of the whole work tree";
  // A pathspec by its magic: `:(top,exclude)x`, `:/!x`, `:^x`.
  const spans = (pathspec: string) => {
    let path = pathspec;
    let top = false;
    let exclude = false;
    if (path.startsWith(":")) {
      const long = /^:\(([^)]*)\)/.exec(path);
      if (long !== null) {
        const magic = (long[1] as string).split(",");
        top = magic.includes("top");
        exclude = magic.includes("exclude");
        path = path.slice(long[0].length);
      } else {
        const short = /^:([^\w.(:]*):?/.exec(path) as RegExpExecArray;
        const magic = short[1] as string;
        top = magic.includes("/");
        exclude = magic.includes("!") || magic.includes("^");
        path = path.slice(short[0].length);
      }
    }
    const base = top ? place.root : place.base;
    return { exclude, root: resolve(base, path || ".") === place.root };
  };
  const coversAll = (pathspecs: readonly string[]) => {
    const read = pathspecs.map(spans);
    return (
      read.some((spec) => !spec.exclude && spec.root) ||
      (read.length > 0 && read.every((spec) => spec.exclude))
    );
  };
  const onDisk = (word: string) => {
    try {
      lstatSync(resolve(place.base, word));
      return true;
    } catch {
      return false;
    }
  };
  if (verb === "checkout") {
    const { operands, pathspecs } = gitOperands(rest, "bB", [
      "--orphan",
      "--conflict",
    ]);
    const set = optionsSet(
      rest,
      [
        ["f", "--force"],
        ["", "--detach"],
        ["", "--orphan"],
        ["b", ""],
        ["B", ""],
      ],
      "bB",
      ["--orphan", "--conflict"],
    );
    const force = set.has("--force");
    if (pathspecs !== undefined && pathspecs.length > 0) {
      return coversAll(pathspecs) ? whole : null;
    }
    // A new branch from a start point is how work begins (`git checkout -b x
    // origin/main`); the tree it brings is not read here. `-f` throws every
    // change away.
    if (
      set.has("-b") ||
      set.has("-B") ||
      set.has("--orphan") ||
      operands.length === 0
    ) {
      return force ? whole : null;
    }
    if (pathspecs !== undefined) return "a switch to another tree";
    // git takes one operand as a branch when it names one, a file of the
    // same name or not: only a path on disk that names no revision is read
    // as a path. More operands are a tree and its paths, or paths alone.
    const path = (word: string) =>
      onDisk(word) && !namesRevision(word, place.base);
    const [first] = operands as [string];
    if (operands.length === 1) {
      return !path(first) || set.has("--detach")
        ? "a switch to another tree"
        : coversAll(operands)
          ? whole
          : null;
    }
    return coversAll(path(first) ? operands : operands.slice(1)) ? whole : null;
  }
  if (verb === "switch") {
    const values = ["--create", "--force-create", "--orphan", "--conflict"];
    const { operands, pathspecs } = gitOperands(rest, "cC", values);
    const set = optionsSet(
      rest,
      [
        ["f", "--force"],
        ["", "--discard-changes"],
        ["", "--orphan"],
        ["c", "--create"],
        ["C", "--force-create"],
      ],
      "cC",
      values,
    );
    // An orphan starts from no tree: every tracked file leaves the work tree.
    if (
      set.has("--force") ||
      set.has("--discard-changes") ||
      set.has("--orphan")
    ) {
      return whole;
    }
    if (set.has("--create") || set.has("--force-create")) return null;
    return operands.length > 0 || (pathspecs?.length ?? 0) > 0
      ? "a switch to another tree"
      : null;
  }
  if (verb === "restore") {
    const values = ["--source", "--conflict", "--pathspec-from-file"];
    const { operands, pathspecs } = gitOperands(rest, "s", values);
    const set = optionsSet(
      rest,
      [
        ["S", "--staged"],
        ["W", "--worktree"],
      ],
      "s",
      values,
    );
    if (set.has("--staged") && !set.has("--worktree")) return null;
    return coversAll(pathspecs ?? operands) ? whole : null;
  }
  if (verb === "rm") {
    const values = ["--pathspec-from-file"];
    const { operands, pathspecs } = gitOperands(rest, "", values);
    if (optionsSet(rest, [["", "--cached"]], "", values).size > 0) return null;
    return coversAll(pathspecs ?? operands) ? whole : null;
  }
  if (verb === "reset") {
    const modes = optionsSet(
      rest,
      [
        ["", "--hard"],
        ["", "--merge"],
        ["", "--keep"],
      ],
      "",
      ["--pathspec-from-file"],
    );
    return modes.size > 0 ? whole : null;
  }
  if (verb === "read-tree") {
    return optionsSet(rest, [["u", ""]], "", ["--index-output", "--prefix"])
      .size > 0
      ? "a switch to another tree"
      : null;
  }
  if (verb === "clean") {
    if (optionsSet(rest, [["n", "--dry-run"]], "e", ["--exclude"]).size > 0) {
      return null;
    }
    const { operands, pathspecs } = gitOperands(rest, "e", ["--exclude"]);
    const given = pathspecs ?? operands;
    return given.length === 0 || coversAll(given) ? whole : null;
  }
  if (verb === "stash") {
    const [action] = rest;
    const pushes =
      action === undefined ||
      action.startsWith("-") ||
      action === "push" ||
      action === "save";
    const untracked = optionsSet(
      rest,
      [
        ["u", "--include-untracked"],
        ["a", "--all"],
      ],
      "m",
      ["--message", "--pathspec-from-file"],
    );
    return pushes && untracked.size > 0 ? whole : null;
  }
  return null;
}

/**
 * The checks of git, gh and grep words that the ask rules do not see. The
 * narrow reading runs them all on a part the policy allows; the wide one
 * runs them but the work-tree ones (`wide`).
 */
function narrowKept(
  words: readonly string[],
  place: Place,
  wide = false,
  written?: readonly string[],
): string | null {
  const [name] = words;
  // A path is judged where it lands, `..` taken as spelled, and by its name
  // alone as well: git may read it from a tree, not the work tree
  // (`HEAD:.claude/settings.json` with `.claude` a broken link), and
  // `:(icase)` matches any case.
  let keptHere: string[] | undefined;
  const keptPath = (path: string, base = place.base): boolean => {
    if (path === "" || path.startsWith("~")) return false;
    const full = resolve(base, path);
    if (!inside(place.root, full)) return false;
    const name = relative(place.root, full).split(sep).join("/");
    const named = (spelled: string) =>
      sensitive({ spelled, real: spelled }) ||
      sensitive({
        spelled: spelled.toLowerCase(),
        real: spelled.toLowerCase(),
      });
    const located = locate({ root: place.root, base: place.root }, name || ".");
    if ((located !== undefined && sensitive(located)) || named(name)) {
      return true;
    }
    // A pathspec is a pattern to git (`.claud[e]/settings.json`, `*.json`),
    // and `*` crosses `/`: it is kept when it matches a kept name. git never
    // takes what is in `.git` as a path of the work tree.
    if (!/[*?[\\]/.test(name)) return false;
    const pieces = globPieces(name);
    keptHere ??= keptNames(place.root);
    const names = [...KEPT_SAMPLES, ...keptHere];
    if (names.some((kept) => globMatches(pieces, kept))) return true;
    // A rule of any folder (`**/.env`) keeps that name wherever it is, and
    // `*` and `?` may stand for the `/` before it (`apps/web*.env`): an
    // end of the pattern that matches `/<name>` reaches one. An end of `*`
    // alone (`git add 'foo*'`) names no kept name; a secret inside a folder
    // the line names is not read here.
    let letters = 0;
    const fits = pieces.map(() => false);
    for (let at = pieces.length - 1; at >= 0; at -= 1) {
      if (pieces[at] !== "*") letters += 1;
      fits[at] = letters > 0 && letters <= KEPT_ANYWHERE_LONGEST + 1;
    }
    if (
      pieces.some(
        (_, from) =>
          fits[from] &&
          KEPT_ANYWHERE.some((kept) =>
            globMatches(pieces.slice(from), `/${kept}`),
          ),
      )
    ) {
      return true;
    }
    // A file under a kept folder may be gone from the work tree and come
    // back from the index (`git restore '.claud?/settings.json'`).
    const slash = name.indexOf("/");
    const head = globPieces(name.slice(0, slash));
    return (
      slash !== -1 &&
      !head.includes("*") &&
      [...KEPT_FOLDERS, ...names.filter((kept) => !kept.includes("/"))].some(
        (folder) => globMatches(head, folder),
      )
    );
  };
  if (name === "git" || name === "gh") {
    // Which option takes a value is not known here (`-F -m`, `-e -m`,
    // `-m --`), so no word is skipped as a message or a value: every word
    // is read as a path and as an option.
    // The wide reading takes what follows a message flag as text, up to a
    // `--`, as its own reading of gh and of git's message verbs does
    // (`git grep -e -m` gives `-m` as a pattern).
    const gitVerb = words.find(
      (word, index) => index > 0 && !word.startsWith("-"),
    );
    let options =
      wide && (name === "gh" || GIT_MESSAGE_VERBS.includes(gitVerb ?? ""));
    let message = false;
    const valued =
      name === "git" ? GIT_MESSAGE_VALUES[gitVerb ?? ""] : undefined;
    for (const [index, word] of words.slice(1).entries()) {
      if (word === "--") options = false;
      if (options) {
        const text =
          message || MESSAGE_FLAGS.some((flag) => word.startsWith(`${flag}=`));
        // `-F -m` gives `-m` as a file: a flag right after an option
        // that takes a value is not read as one.
        message =
          !message &&
          MESSAGE_FLAGS.includes(word) &&
          !takesValue(words[index] ?? "", valued);
        if (text) continue;
      }
      // git takes a long option by any unique start of its name.
      const option = word.split("=")[0] as string;
      const longStart = (full: string) =>
        option.length > 2 &&
        option.startsWith("--") &&
        (full.startsWith(option) || option.startsWith(full));
      // Every command with it has `--pathspec-file-nul` too, so git takes
      // no start shorter than `--pathspec-fr` for it.
      if (
        name === "git" &&
        option.length >= "--pathspec-fr".length &&
        longStart("--pathspec-from-file")
      ) {
        return "a path list the line does not show";
      }
      // `--author` is an option of its own (`git log --author=x`), not a
      // start of `--authors-prog`.
      if (
        name === "git" &&
        option !== "--author" &&
        GIT_RUNNING_OPTIONS.some(longStart)
      ) {
        return "a git option that runs a program";
      }
      // A secret or engine-settings path given to git or gh: `git checkout
      // HEAD -- .claude/settings.json`, `gh pr create --body-file .env`.
      // `HEAD:<path>`, `:0:<path>` and `:(top)<path>` are from the
      // repository's top, which may not be where the shell stands.
      // Tails are read for so many letters only; git takes a flag again and
      // again (`-nnn…nF<file>`), so a longer cluster is not answered for.
      if (new RegExp(`^-\\w{${CLUSTER_LETTERS + 1}}`).test(word)) {
        return "a cluster of short options too long to read";
      }
      // Only a letter the shell sees: `'.mcp.json~old'` is a name.
      const globbed = /[~^]/.test(
        (written?.[index + 1] ?? "").replace(/'[^']*'|"[^"]*"/g, ""),
      );
      const paths = refPathsIn(word, globbed);
      if (
        paths.some((path) => keptPath(path)) ||
        rootRelative(word).some(
          (path) => keptPath(path) || keptPath(path, place.root),
        )
      ) {
        return "a path that goes to a person";
      }
      // `-nF../../x`: the common check cuts only two letters off a cluster.
      if (
        paths.some(
          (path) =>
            path !== "" && !path.startsWith("~") && plainlyOutside(place, path),
        )
      ) {
        return "a path outside the workspace";
      }
    }
  }
  if (name === "git") {
    // Only options that change how it prints may come before the command:
    // others take a value (`--namespace x`) or change what runs.
    const at = words.findIndex(
      (word, index) => index > 0 && !word.startsWith("-"),
    );
    const globals = words.slice(1, at === -1 ? words.length : at);
    if (globals.some((word) => !GIT_PLAIN_GLOBALS.includes(word))) {
      return "a git option before its command";
    }
    const verb = words[at];
    // A patch names the paths it writes in its text, not in the line.
    if (verb === "apply" || verb === "am") {
      return "a patch the line does not show";
    }
    if (verb === "config" && !configReads(words.slice(at + 1))) {
      return "a git setting the workspace policy keeps for a person";
    }
    const rest = at === -1 ? [] : words.slice(at + 1);
    const short = GIT_RUNNING_SHORT[verb ?? ""];
    if (
      (short !== undefined && rest.some((word) => clusterSets(word, short))) ||
      GIT_RUNNING_VERBS.includes(verb ?? "") ||
      (verb === "bisect" && rest.includes("run")) ||
      // `git submodule--helper foreach` is what `git submodule foreach` runs.
      ((verb ?? "").startsWith("submodule") && rest.includes("foreach"))
    ) {
      return "a git option that runs a program";
    }
    // Files git leaves out by .gitignore are where secrets live; a search
    // that takes them in reads every one (`git grep --untracked
    // --no-exclude-standard KEY`).
    if (
      verb === "grep" &&
      rest.some(
        (word) =>
          word.length >= "--no-exc".length &&
          "--no-exclude-standard".startsWith(word.split("=")[0] as string),
      )
    ) {
      return "a search of the workspace or a kept path";
    }
    if (!wide && verb !== undefined) {
      const kept = workTreeKept(verb, rest, place);
      if (kept !== null) return kept;
    }
  }
  if (name === "grep") {
    const { recurses, files, lists } = grepOperands(words);
    for (const file of [...files, ...lists]) {
      if (keptPath(file)) return "a path that goes to a person";
    }
    if (recurses) {
      // A tree searched is read whole, secrets in it as well: the search
      // must name where it starts, and that may not be the workspace itself.
      if (files.length === 0)
        return "a search of a tree the line does not name";
      for (const file of files) {
        const located = locate(place, file);
        if (located === undefined) return "a path outside the workspace";
        if (located.spelled === "" || located.real === "") {
          return "a search of the workspace or a kept path";
        }
      }
    }
  }
  return null;
}

/**
 * The wrappers this reads, each with its options: short ones alone, short
 * ones that take a value, long ones alone, long ones that take a value. Each
 * runs the command after its options with the words given. An option not
 * here is not read: one may change where the command runs or what it is
 * (`env -C`, `env -P`, `exec -a`, `time -o`, `ionice -p`).
 */
const WRAPPERS: Readonly<
  Record<
    string,
    readonly [string, string, readonly string[], readonly string[]]
  >
> = {
  env: [
    "i0v",
    "uS",
    ["--ignore-environment", "--null", "--debug"],
    ["--unset", "--split-string"],
  ],
  command: ["pvV", "", [], []],
  builtin: ["", "", [], []],
  exec: ["cl", "", [], []],
  nohup: ["", "", [], []],
  time: ["p", "", [], []],
  nice: ["", "n", [], ["--adjustment"]],
  timeout: [
    "v",
    "ks",
    ["--foreground", "--preserve-status", "--verbose"],
    ["--kill-after", "--signal"],
  ],
  stdbuf: ["", "ioe", [], ["--input", "--output", "--error"]],
  ionice: ["t", "cn", ["--ignore"], ["--class", "--classdata"]],
  setsid: ["cfw", "", ["--ctty", "--fork", "--wait"], []],
  chrt: [
    "bdfiorRv",
    "TPD",
    [
      "--batch",
      "--deadline",
      "--fifo",
      "--idle",
      "--other",
      "--rr",
      "--reset-on-fork",
      "--verbose",
    ],
    ["--sched-runtime", "--sched-period", "--sched-deadline"],
  ],
  taskset: ["ac", "", ["--all-tasks", "--cpu-list"], []],
  unbuffer: ["p", "", [], []],
  flock: [
    "sexnoF",
    "wE",
    ["--shared", "--exclusive", "--nonblock", "--nb", "--close", "--no-fork"],
    ["--wait", "--timeout", "--conflict-exit-code"],
  ],
  // `watch` gives its words to `sh -c`, `script` its `-c`.
  watch: [
    "bcCdegprtwx",
    "nq",
    [
      "--beep",
      "--color",
      "--no-color",
      "--differences",
      "--errexit",
      "--chgexit",
      "--precise",
      "--no-rerun",
      "--no-title",
      "--no-wrap",
      "--exec",
    ],
    ["--interval", "--equexit"],
  ],
  script: [
    "aefq",
    "cE",
    ["--append", "--return", "--flush", "--quiet"],
    ["--command", "--echo"],
  ],
};
const DURATION = /^(\d+\.?\d*|\.\d+)[smhd]?$/;
/** The word some wrappers take before the command, by its shape: a duration, a priority, a CPU mask or list, a lock file. */
const LEADS: Readonly<Record<string, RegExp>> = {
  timeout: DURATION,
  chrt: /^\d+$/,
  taskset: /^(0x)?[\da-f,:-]+$/i,
  flock: /^[^-]/,
};
/**
 * These act as another user, which the wide reading leaves to a person
 * whatever follows them.
 */
const ELEVATORS = [
  "sudo",
  "sudoedit",
  "doas",
  "su",
  "pkexec",
  "runuser",
  "run0",
];
/** These give their command to a shell. */
const SHELLED = ["script", "flock", "watch"];
/** They look a name up and run nothing. */
const LOOKUPS = ["which", "whereis", "type"];
/**
 * Commands that run none of the words they are given, by the name as
 * written: one by its path may be a script of that name (`./cat egrep`). Any other command
 * not read here may (`setsid egrep`, `find -exec git`), so a tool named
 * after it is not read either. `rg --pre` and `rg --hostname-bin` run a
 * program.
 */
const RUN_NOTHING = (word: string, rest: readonly string[]) => {
  const name = word.toLowerCase();
  return name === "rg"
    ? !rest.some((later) =>
        ["--pre", "--hostname-bin"].some(
          (runs) => later === runs || later.startsWith(`${runs}=`),
        ),
      )
    : [...PRINTERS, ...READ_ONLY, ...policy.fs.allow, ...LOOKUPS].includes(
        name,
      );
};
/** More wrappers than this, `env -S` splits among them, are not read. */
const WRAPPERS_READ = 16;
const NICENESS = /^[+-]?\d+$/;
/**
 * What `env -S` reads as more than a blank (a quote, an escape, a variable,
 * a comment), and what a shell it runs would (`env -S'sh -c :;pgrep'`).
 */
const SPLIT_SPECIAL = /[\\'"$#;&|<>()`]/;
/** What a shell reads as more than words between blanks: those, a glob, a tilde, a brace, a history mark, a line break. */
const SHELL_SPECIAL = /[\\'"$#;&|<>()`*?[\]~{}!\n\r\v\f]/;
/** A git trace is written to a file its value names, unless the value is a switch or a descriptor. */
const TRACE_ENV = /^GIT_TRACE\w*$/;
const TRACE_SWITCH = /^(\d?|true|false)$/i;
/** Whether a word names one of {@link TOOLS}, or a grep this does not know (`mygrep2`, `pgrep`). */
const namesTool = (word: string) => {
  const name = nameOf(word).toLowerCase();
  return TOOLS.includes(name) || name.includes("grep");
};
const elevates = (word: string) =>
  ELEVATORS.includes(nameOf(word).toLowerCase());
/** What the shell computes in a name: a `${…}`, which may hold another, a `$[…]`, a parameter. */
const COMPUTED =
  /(?:\$\{(?:[^{}]|\{[^{}]*\})*\}?|\$\[[^\]]*\]|\$(?:[A-Za-z_]\w*|[@*#?!$\d-]))+/g;
/**
 * Whether a command's name the shell computes a part of may come out as one
 * of {@link ELEVATORS} (`s$x`, `${x}do`, `run$[0]`): the letters it spells
 * stand in one, in their order, a `*` among them as any. A name with no
 * letter of its own (`$x`) shows nothing, and passes as before. The word is
 * taken as written where that is known: a `$` before a quote starts the quote
 * (`s$'u'do`), it computes nothing.
 */
const mayElevate = (word: string) => {
  const name = nameOf(
    word.replace(/\$(?=['"])/g, "").replace(/['"\\]/g, ""),
  ).toLowerCase();
  const shape = name.replace(COMPUTED, "*");
  if (shape === name || !/[^*]/.test(shape)) return false;
  const fits = new RegExp(`^${globOf(shape.replace(/\*+/g, "*"), ".*")}$`);
  return ELEVATORS.some((elevator) => fits.test(elevator));
};
const MAY_ELEVATE = "a name that may run a command as another user";
/** Off while a line is read again with {@link mayElevate} left out, by {@link namesFitted}. */
let fitNames = true;
/** A tool, or a command that runs another as another user. */
const namesRunner = (word: string) => namesTool(word) || elevates(word);
/** Whether a word or any piece of it may name a tool or a command run as another user (`-S'x egrep'`, `-u/x/grep`, `-u/x/sudo`). */
const mentionsTool = (word: string) =>
  namesRunner(word) || word.split(/[\s/='"\\$`]+/).some(namesRunner);

/** The command behind its settings and wrappers, and the settings it runs with. */
type Unwrapped = {
  words: string[];
  written: string[] | undefined;
  settings: string[];
  /** The words `env -S` split on the way. */
  split: string[];
};

/**
 * The command these words run, read past the settings and wrappers before it
 * as the shell and each wrapper read them: its words from its name on, and
 * the settings. Null when nothing runs (`command -v git`) or what a wrapper
 * is given is not read and names no tool; a string says why a person reads
 * the line. `xargs` adds words from its input, so a tool behind it is not
 * read.
 */
function unwrapped(
  input: readonly string[],
  spelled?: readonly string[],
): Unwrapped | string | null {
  let words = [...input];
  let written = spelled === undefined ? undefined : [...spelled];
  const settings: string[] = [];
  /** The words `env -S` split, read from here on as the words they hold. */
  const consumed: string[] = [];
  let wrapper: string | undefined;
  let read = 0;
  let at = 0;
  const unread = (from: number) =>
    words.slice(from).some(mentionsTool)
      ? "a wrapper the line does not read"
      : null;
  while (at < words.length) {
    const word = words[at] as string;
    const name = nameOf(word).toLowerCase();
    // The shell and `env` take a `NAME=VALUE` before the command as a
    // setting (`env` any word with `=`: `env '>X=1' grep`). After another
    // wrapper the word is a program; read as a setting it only parks more,
    // unless it names a tool (`command tools=/egrep`).
    const setting =
      ASSIGNMENT.test(word) || (wrapper === "env" && word.includes("="));
    const surely = wrapper === undefined || wrapper === "env";
    if (setting && (surely || !namesRunner(word))) {
      settings.push(word);
      at += 1;
      continue;
    }
    // A tool's path that starts with `-` (`env X=1 -tools/grep`) and an
    // option with its value glued on (`env -u/x/grep`) look alike.
    if (wrapper !== undefined && word.startsWith("-") && namesRunner(word)) {
      return "a wrapper the line does not read";
    }
    if (elevates(word)) return "a command run as another user";
    if (fitNames && mayElevate(written?.[at] ?? word)) return MAY_ELEVATE;
    if (namesTool(word)) {
      return {
        words: words.slice(at),
        written: written?.slice(at),
        settings,
        split: consumed,
      };
    }
    if (name === "xargs") {
      return words.slice(at + 1).some(mentionsTool)
        ? "a command given words the line does not show"
        : {
            words: words.slice(at),
            written: written?.slice(at),
            settings,
            split: consumed,
          };
    }
    const options = Object.hasOwn(WRAPPERS, name) ? WRAPPERS[name] : undefined;
    if (options === undefined) {
      // A word with blanks is read as a script of its own (`sh -c '…'`).
      if (
        !RUN_NOTHING(word, words.slice(at + 1)) &&
        words
          .slice(at + 1)
          .some((later) => !/\s/.test(later) && mentionsTool(later))
      ) {
        return "a wrapper the line does not read";
      }
      return {
        words: words.slice(at),
        written: written?.slice(at),
        settings,
        split: consumed,
      };
    }
    read += 1;
    if (read > WRAPPERS_READ) return "wrappers deeper than the line is read";
    const [flags, valued, longs, valuedLongs] = options;
    // A shell runs what these are given, a builtin as well (`script -c cd`),
    // so what is not read goes to a person whatever it names.
    const notRead = () =>
      SHELLED.includes(name)
        ? "a wrapper the line does not read"
        : unread(at + 1);
    let lookup = false;
    /** Where a command a shell runs as one string is given: its first word, how many words, the string. */
    let shell: [number, number, string] | undefined;
    let next = at + 1;
    while (next < words.length) {
      const option = words[next] as string;
      if (option === "--") {
        next += 1;
        break;
      }
      // `env -` is `env -i`.
      if (name === "env" && option === "-") {
        next += 1;
        continue;
      }
      if (!option.startsWith("-") || option === "-") break;
      if (option.includes("/") && namesRunner(option)) {
        return "a wrapper the line does not read";
      }
      // `nice -5` and `nice --5` are the old way to give an adjustment.
      if (name === "nice" && /^--?\d+$/.test(option)) {
        next += 1;
        continue;
      }
      let key: string;
      let value: string | undefined;
      let taken: number;
      if (option.startsWith("--")) {
        const cut = option.indexOf("=");
        const named = cut === -1 ? option : option.slice(0, cut);
        // A long option may be cut short to any prefix only it has.
        const known = [...longs, ...valuedLongs];
        const matches = known.includes(named)
          ? [named]
          : known.filter((long) => long.startsWith(named));
        if (matches.length !== 1) return notRead();
        key = matches[0] as string;
        if (cut === -1 && longs.includes(key)) {
          next += 1;
          continue;
        }
        if (cut !== -1) {
          value = option.slice(cut + 1);
          taken = 1;
        } else {
          value = words[next + 1];
          taken = 2;
        }
      } else {
        let letter = 1;
        while (letter < option.length && flags.includes(option[letter] ?? "")) {
          letter += 1;
        }
        if (name === "command" && /[vV]/.test(option.slice(1, letter))) {
          lookup = true;
        }
        if (letter === option.length) {
          next += 1;
          continue;
        }
        key = option[letter] as string;
        if (!valued.includes(key)) return notRead();
        value = option.slice(letter + 1) || words[next + 1];
        taken = letter + 1 < option.length ? 1 : 2;
      }
      if (
        value === undefined ||
        (name === "nice" && !NICENESS.test(value)) ||
        (name === "timeout" &&
          (key === "k" || key === "--kill-after") &&
          !DURATION.test(value))
      ) {
        return notRead();
      }
      // script takes the last of its commands; more than one is not read.
      if (name === "script" && (key === "c" || key === "--command")) {
        if (shell !== undefined) return notRead();
        shell = [next, taken, value];
        next += taken;
        continue;
      }
      if (key === "S" || key === "--split-string") {
        // `env -S` splits its value at blanks into more of env's words.
        read += 1;
        if (read > WRAPPERS_READ)
          return "wrappers deeper than the line is read";
        // What it would expand (`${X}`) may name any command. A line read
        // as text has lost its quotes, so a quote or a backslash there means
        // the value is not known.
        if (
          SPLIT_SPECIAL.test(value) ||
          (written !== undefined &&
            /[\\'"]/.test(written.slice(next, next + taken).join(" ")))
        ) {
          return "a wrapper the line does not read";
        }
        consumed.push(...words.slice(next, next + taken));
        const split = value
          .split(/[ \t\n\v\f\r]+/)
          .filter((part) => part !== "");
        words = [
          ...words.slice(0, next),
          ...split,
          ...words.slice(next + taken),
        ];
        written =
          written === undefined
            ? undefined
            : [
                ...written.slice(0, next),
                ...split,
                ...written.slice(next + taken),
              ];
        continue;
      }
      next += taken;
    }
    if (name === "command") {
      // `command -v git` only looks names up. Only `command` as the line's
      // first word is surely the builtin (`env command`, `time command` and
      // `./command` run a program of that name).
      const builtin = at === 0 && word === "command";
      if (builtin && lookup) return null;
      if (!builtin && next > at + 1) return notRead();
    }
    // script reads its options among its words, and a file then a command
    // elsewhere: past one file nothing is read.
    if (name === "script") {
      if (words.length > next + 1) return notRead();
      if (shell === undefined) return null;
    }
    const lead = Object.hasOwn(LEADS, name) ? LEADS[name] : undefined;
    if (lead !== undefined) {
      if (!lead.test(words[next] ?? "")) return notRead();
      next += 1;
    }
    if (
      name === "flock" &&
      (words[next] === "-c" || words[next] === "--command")
    ) {
      if (words.length !== next + 2) return notRead();
      shell = [next, 2, words[next + 1] as string];
    }
    // `watch` joins its words for `sh -c`: read only what that shell
    // would split the same way.
    if (
      name === "watch" &&
      [...words.slice(next), ...(written?.slice(next) ?? [])].some(
        (word) => SHELL_SPECIAL.test(word) || /\s/.test(word),
      )
    ) {
      return "a wrapper the line does not read";
    }
    if (shell !== undefined) {
      const [from, taken, value] = shell;
      if (
        SHELL_SPECIAL.test(value) ||
        (written !== undefined &&
          /[\\'"]/.test(written.slice(from, from + taken).join(" ")))
      ) {
        return "a wrapper the line does not read";
      }
      // The shell reads the string as its command; nothing after it is.
      consumed.push(...words.slice(from, from + taken));
      const split = value.split(/[ \t]+/).filter((part) => part !== "");
      words = [...words.slice(0, from), ...split];
      written =
        written === undefined
          ? undefined
          : [...written.slice(0, from), ...split];
      wrapper = undefined;
      at = from;
      continue;
    }
    wrapper = name;
    at = next;
  }
  return null;
}
/** Settings of a git or gh environment that run nothing. */
const QUIET_ENV =
  /^(LC_\w+|LANG|LANGUAGE|TZ|TERM|COLUMNS|NO_COLOR|FORCE_COLOR|CLICOLOR(_FORCE)?|CI|GIT_OPTIONAL_LOCKS|GIT_CONFIG_NOSYSTEM|GIT_TERMINAL_PROMPT|GIT_(AUTHOR|COMMITTER)_(NAME|EMAIL|DATE)|GH_REPO|GH_HOST|GH_PROMPT_DISABLED|GH_NO_UPDATE_NOTIFIER|GH_FORCE_TTY)$/;
/** A pager or an editor, and the values of one that run nothing. */
const PROGRAM_ENV =
  /^(GIT_PAGER|GH_PAGER|PAGER|GIT_EDITOR|GH_EDITOR|EDITOR|VISUAL|GIT_SEQUENCE_EDITOR)$/;
const QUIET_PROGRAMS = ["", "cat", "true", ":"];
/** A redirect before a command: `2>/dev/null`, `&>`, `<in`, not `<<` or `<(`. */
const REDIRECT = /^(?:\d+|&)?(?:>&|<&|<>|>>?\|?|<(?![<(]))/;
const SHELL_KEYWORDS = [
  "if",
  "then",
  "elif",
  "else",
  "while",
  "until",
  "do",
  "!",
  "{",
];

/**
 * The wide reading of git, gh and grep: {@link narrowKept} but the work-tree
 * checks, on the command behind any wrapper or setting (`env X=1 git`,
 * `nice -n 5 egrep`, `/usr/bin/egrep`). A name that holds `grep` and is not
 * known to be grep goes to a person. A setting of git's or gh's environment may name a program
 * (`GIT_PAGER=sh`, `GIT_DIR=.claude`), so only those known to run nothing pass.
 */
function wideKept(
  words: readonly string[],
  place: Place,
  written?: readonly string[],
): string | null {
  // The command is read without what the shell takes away before it runs:
  // a keyword that starts a compound command (`if grep -r x .; then`) and
  // a redirect anywhere (`2>/dev/null grep`, `grep -r x dir &> /dev/null`).
  const read: number[] = [];
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i] as string;
    if (read.length === 0 && SHELL_KEYWORDS.includes(word)) continue;
    // Only in a line read as text: a split one has its redirects taken out,
    // and a quoted `'>'` is an argument.
    const raw = written?.[i];
    const redirect = raw === undefined ? null : REDIRECT.exec(raw);
    if (redirect !== null) {
      if (redirect[0] === raw) i += 1;
      continue;
    }
    read.push(i);
  }
  if (read.length < words.length) {
    return wideKept(
      read.map((i) => words[i] as string),
      place,
      written === undefined ? undefined : read.map((i) => written[i] as string),
    );
  }
  const inner = unwrapped(words, written);
  if (inner === null || typeof inner === "string") return inner;
  const [head = ""] = inner.words;
  if (!namesTool(head)) return null;
  const tool = toolOf(head);
  if (!TOOLS.includes(tool)) return "a grep by a name the line does not read";
  if (tool !== "grep") {
    for (const word of inner.settings) {
      const cut = word.indexOf("=");
      const key = word.slice(0, cut);
      const value = word.slice(cut + 1);
      if (
        !QUIET_ENV.test(key) &&
        !(TRACE_ENV.test(key) && TRACE_SWITCH.test(value)) &&
        !(PROGRAM_ENV.test(key) && QUIET_PROGRAMS.includes(value))
      ) {
        return "a setting that may make git or gh run a program";
      }
    }
  }
  return narrowKept(
    [tool, ...inner.words.slice(1)],
    place,
    true,
    inner.written,
  );
}

/** The files gh reads as a body: `--body-file x`, `--body-file=x`, `-F x`, `-Fx`, `-dF x`. */
function ghBodyFiles(words: readonly string[]): string[] {
  const files: string[] = [];
  words.forEach((word, index) => {
    const next = words[index + 1] ?? "";
    if (word === "--body-file") files.push(next);
    else if (word.startsWith("--body-file=")) files.push(word.slice(12));
    else if (/^-[^-]/.test(word) && word.includes("F")) {
      // pflag takes `-F=x` as `x`.
      files.push(word.slice(word.indexOf("F") + 1).replace(/^=/, "") || next);
    }
  });
  return files.filter((file) => file !== "");
}

/** One letter of a pathspec pattern, or `*`, which stands for any run of letters, `/` among them. */
type GlobPiece = "*" | ((letter: string) => boolean);

/** POSIX classes git takes inside brackets. */
const POSIX_CLASSES: Readonly<Record<string, RegExp>> = {
  alpha: /[a-z]/i,
  digit: /[0-9]/,
  alnum: /[a-z0-9]/i,
  lower: /[a-z]/,
  upper: /[A-Z]/,
  xdigit: /[0-9a-f]/i,
  space: /\s/,
  blank: /[ \t]/,
  punct: /[!-/:-@[-`{-~]/,
};

/**
 * A git pathspec pattern as letters: `*` and `?` cross `/`, a backslash
 * keeps the letter after it as it is, `[!a]` and `[[:alpha:]]` are classes,
 * and a range backwards (`[z-a]`) is left out of its class as git leaves it.
 * A class git knows and this does not is any one letter. Case is aside.
 */
function globPieces(glob: string): GlobPiece[] {
  const same = (letter: string) => (other: string) =>
    other.toLowerCase() === letter.toLowerCase();
  const pieces: GlobPiece[] = [];
  const closing = glob.lastIndexOf("]");
  for (let at = 0; at < glob.length; at += 1) {
    const char = glob[at] as string;
    if (char === "*") {
      if (pieces.at(-1) !== "*") pieces.push("*");
    } else if (char === "?") pieces.push(() => true);
    else if (char === "\\" && at + 1 < glob.length) {
      at += 1;
      pieces.push(same(glob[at] as string));
    } else if (char === "[" && closing > at + 1) {
      let end = at + 1;
      const negated = glob[end] === "!" || glob[end] === "^";
      if (negated) end += 1;
      const tests: ((letter: string) => boolean)[] = [];
      let known = true;
      // One letter of the class, a backslash keeping the next as it is.
      const letter = () => {
        const next = glob[end] as string;
        if (next === "\\" && end + 1 < glob.length) {
          end += 2;
          return glob[end - 1] as string;
        }
        end += 1;
        return next;
      };
      for (let first = true; end < glob.length; first = false) {
        if (glob[end] === "]" && !first) break;
        const posix = /^\[:(\w+):\]/.exec(glob.slice(end));
        if (posix !== null) {
          const range = POSIX_CLASSES[posix[1] as string];
          if (range === undefined) known = false;
          else tests.push((other) => range.test(other));
          end += posix[0].length;
          continue;
        }
        const from = letter();
        if (
          glob[end] === "-" &&
          end + 1 < glob.length &&
          glob[end + 1] !== "]"
        ) {
          end += 1;
          const to = letter();
          tests.push((other) => from <= other && other <= to);
        } else tests.push((other) => other === from);
      }
      if (end >= glob.length) pieces.push(same(char));
      else {
        pieces.push(
          // Either case in or out of the class, so the pattern is read as
          // matching whenever git might match it.
          known
            ? (other) =>
                [other.toLowerCase(), other.toUpperCase()].some(
                  (cased) => tests.some((test) => test(cased)) !== negated,
                )
            : () => true,
        );
        at = end;
      }
    } else pieces.push(same(char));
  }
  return pieces;
}

/** Whether pattern letters match a name, going back only to the last `*`. */
function globMatches(pieces: readonly GlobPiece[], name: string): boolean {
  let piece = 0;
  let at = 0;
  let star = -1;
  let mark = 0;
  while (at < name.length) {
    const next = pieces[piece];
    if (next === "*") {
      star = piece;
      mark = at;
      piece += 1;
    } else if (next?.(name[at] as string)) {
      piece += 1;
      at += 1;
    } else if (star !== -1) {
      piece = star + 1;
      mark += 1;
      at = mark;
    } else return false;
  }
  while (pieces[piece] === "*") piece += 1;
  return piece === pieces.length;
}

/** Kept names a pattern may reach: the kept entries at the top and what is below them, but not `.git`. */
function keptNames(root: string): string[] {
  const names: string[] = [];
  const walk = (folder: string, depth: number) => {
    let entries: string[];
    try {
      entries = readdirSync(resolve(root, folder || "."));
    } catch {
      return;
    }
    for (const entry of entries) {
      const name = folder === "" ? entry : `${folder}/${entry}`;
      if (name === ".git" || names.length >= KEPT_NAMES_READ) continue;
      const located = locate({ root, base: root }, name);
      const kept = located !== undefined && sensitive(located);
      if (kept) names.push(name);
      if ((kept || depth > 0) && depth < 3) walk(name, depth + 1);
    }
  };
  walk("", 0);
  return names;
}
// Names for each kept rule but those of `.git`, its `*` filled a few ways:
// `.claude/**` gives `.claude/settings.json`, `**/credentials*` gives
// `credentials.json`.
const keptSamples = (rule: string) =>
  ["", "x", ".json", "-x"].map((fill) =>
    rule
      .replace(/^\*\*\//, "")
      .replace(/\/\*\*$/, "/settings.json")
      .replaceAll("*", fill),
  );
const KEPT_SAMPLES = policy.sensitiveEditPaths
  .filter((rule) => !rule.startsWith(".git/"))
  .flatMap(keptSamples);
/** The names kept in any folder, and how long the longest is. */
const KEPT_ANYWHERE = policy.sensitiveEditPaths
  .filter((rule) => rule.startsWith("**/"))
  .flatMap(keptSamples);
const KEPT_ANYWHERE_LONGEST = Math.max(
  ...KEPT_ANYWHERE.map((name) => name.length),
);
/** The kept folders at the top but `.git`. */
const KEPT_FOLDERS = policy.sensitiveEditPaths
  .filter((rule) => rule.endsWith("/**") && !rule.startsWith("**/"))
  .map((rule) => rule.slice(0, -3))
  .filter((folder) => folder !== ".git");
/** More kept names than this are not read for a pattern. */
const KEPT_NAMES_READ = 500;

/** More letters than this in one cluster of short options is not a cluster. */
const CLUSTER_LETTERS = 32;

/** A word quoted this deep is not read further. */
const NESTED_SCRIPTS = 3;

function partKept(
  part: Part,
  place: Place,
  narrow: boolean,
  depth = 0,
): string | null {
  const name = part.words[0];
  if (narrow) {
    if (name === undefined) return "a redirect without a command";
    if (!NARROW.some((command) => startsWith(part.words, command))) {
      return `${name} is not a command the workspace policy allows`;
    }
    // A heredoc's body is not read here, and a git command may take it as
    // names, paths or directives (`git update-index --stdin`,
    // `git cat-file --batch`, `git apply`): only text and a commit
    // message read one.
    if (part.heredoc && !readsHeredocAsText(part.words)) {
      return `${name} is not a command the workspace policy lets read a heredoc`;
    }
    // A command fed by a pipe may take what flows in as names, paths or
    // directives the line never shows (`git cat-file --batch`,
    // `git update-index --stdin`), so only filters of text read a pipe.
    if (part.piped && !filterReadsText(part.words)) {
      return `${name} is not a command the workspace policy lets read a pipe`;
    }
    // Only git has revisions; elsewhere the letter stays unread.
    if (part.revision !== undefined && name !== "git") {
      return `a ${part.revision} outside a quote`;
    }
  }
  const redirect = part.redirect;
  const tail =
    redirect === undefined ? "" : ` ${redirect.op} ${redirect.target}`;
  // The rules were written for the line as typed; a quote taken off must not
  // hide a shape one of them names, nor a quote put on.
  if (
    namesAsked(part.words, tail, !narrow) ||
    namesAsked(part.written, tail, !narrow)
  ) {
    return "a part an ask rule names";
  }
  // `> /dev/null` writes nothing.
  if (redirect !== undefined && redirect.target !== "/dev/null") {
    const kept = writeKept(place, redirect.target, narrow);
    if (kept !== null) return kept;
  }
  // gh sends the file it is given as a body: a secret there leaves the
  // workspace, in either reading (`gh pr create --body-file .env`).
  if (toolOf(name ?? "") === "gh") {
    for (const path of ghBodyFiles(part.words)) {
      const located = locate(place, path);
      if (located !== undefined && sensitive(located)) {
        return "a path that goes to a person";
      }
    }
  }
  const tools = narrow
    ? narrowKept(part.words, place, false, part.written)
    : wideKept(part.words, place);
  if (tools !== null) return tools;
  const inner = narrow ? null : unwrapped(part.words);
  const splitWords =
    inner !== null && typeof inner !== "string" ? inner.split : [];
  if (name === undefined) return null;
  // The command's own path is not judged: a program found by PATH lives
  // outside the workspace as well, and running one is not a path the policy
  // keeps.
  const command = toolOf(name);
  if (PRINTERS.includes(command)) return null;
  const writes = policy.fs.allow.includes(command);
  const refs = REF_COMMANDS.includes(command);
  const mayWrite = !refs && !READ_ONLY.includes(command);
  // The operands of these are known to be paths; any other command's word is
  // kept only when it plainly names a kept place.
  const pathed = !refs && (narrow || writes || READERS.includes(command));
  // What git or gh is given as a message is text. Which flag takes a value
  // is not known here (`git grep -e -m` gives `-m` as a pattern), so any
  // `--` ends that reading, one given as a message as well: past it every
  // word is judged.
  let options = refs;
  let message = false;
  for (const word of part.words.slice(1)) {
    if (word === "--") options = false;
    if (options) {
      const text =
        message || MESSAGE_FLAGS.some((flag) => word.startsWith(`${flag}=`));
      message = !message && MESSAGE_FLAGS.includes(word);
      if (text) continue;
    }
    if (writes && !word.startsWith("-")) {
      const kept = writeKept(place, word, narrow);
      if (kept !== null) return kept;
    } else if (pathed) {
      if (
        pathsIn(word).some(
          (path) => path !== "" && locate(place, path) === undefined,
        )
      ) {
        return "a path outside the workspace";
      }
    } else {
      // A ref (`origin/main`, `a..b`) is not a path the policy keeps, so
      // git and gh are held to the workspace only. A name may hold blanks.
      const kept = wordKept(place, word, mayWrite);
      if (kept !== null) return kept;
      // A quoted word with blanks in it may also be a script (`sh -c '…'`,
      // `eval "…"`, `ssh host '…'`). What `env -S` splits is read as words
      // of the command behind it instead.
      if (!refs && /\s/.test(word) && !splitWords.includes(word)) {
        const nested =
          depth >= NESTED_SCRIPTS
            ? "a script quoted too deep to read"
            : keptIn(word, place.root, [place.base], depth + 1);
        if (nested !== null) return nested;
      }
    }
  }
  // The command behind a wrapper is judged as well, as if it stood alone
  // (`nice cat ../x` as `cat ../x`), where it moves the shell as well
  // (`script -c 'cd -'`). The move ends with the wrapper.
  if (
    inner !== null &&
    typeof inner !== "string" &&
    inner.words.join("\0") !== part.words.join("\0")
  ) {
    const moved = movedTo([...inner.settings, ...inner.words], place.root, [
      place.base,
    ]);
    if (typeof moved === "string") return moved;
    const { redirect: _redirect, ...alone } = part;
    return partKept(
      { ...alone, words: inner.words, written: inner.written ?? inner.words },
      place,
      false,
      depth,
    );
  }
  return null;
}

const MESSAGE_FLAGS = ["-m", "--message", "--title", "--body"];
/** git verbs whose `-m` is a message, with the options of each that take a value. */
const GIT_MESSAGE_VALUES: Readonly<
  Record<string, readonly [string, readonly string[]]>
> = {
  commit: [
    "FCct",
    [
      "--file",
      "--author",
      "--date",
      "--template",
      "--reuse-message",
      "--reedit-message",
      "--fixup",
      "--squash",
      "--trailer",
      "--cleanup",
      "--pathspec-from-file",
    ],
  ],
  tag: ["Fu", ["--file", "--local-user", "--cleanup", "--format"]],
  notes: ["FCc", ["--file", "--reuse-message", "--reedit-message", "--ref"]],
  stash: ["", ["--pathspec-from-file"]],
  merge: [
    "FsX",
    ["--file", "--strategy", "--strategy-option", "--into-name", "--cleanup"],
  ],
};
const GIT_MESSAGE_VERBS = Object.keys(GIT_MESSAGE_VALUES);

/** Whether an option takes the next word as its value, by the options that take one. */
function takesValue(
  word: string,
  valued: readonly [string, readonly string[]] | undefined,
): boolean {
  if (valued === undefined || !word.startsWith("-") || word.includes("=")) {
    return false;
  }
  const [letters, longs] = valued;
  if (word.startsWith("--")) {
    return word.length > 2 && longs.some((full) => full.startsWith(word));
  }
  const at = [...word.slice(1)].findIndex((letter) => letters.includes(letter));
  return at !== -1 && at + 2 === word.length;
}
/** More places than this for one line's shell is not a line to answer for. */
const PLACES_FOLLOWED = 8;

/** The places a shell may stand in after a move, each once, or why not. */
function placesAfter(
  bases: readonly string[],
  moved: readonly string[],
): string[] | string {
  const next = [...new Set([...bases, ...moved])];
  return next.length > PLACES_FOLLOWED
    ? "a shell moved more often than the line is followed"
    : next;
}

const MOVERS = ["cd", "pushd", "popd", "chdir"];
/** Words a command may stand behind and still move the shell. */
const MOVER_PREFIXES = [
  "command",
  "builtin",
  "then",
  "do",
  "else",
  "elif",
  "{",
  "!",
  "time",
];
const ASSIGNMENT = /^[A-Za-z_]\w*=/;

/**
 * Where a part moves the shell: the directories it may stand in afterwards,
 * undefined when the part moves nothing, or why the line goes to a person.
 */
function movedTo(
  words: readonly string[],
  root: string,
  bases: readonly string[],
): string[] | string | undefined {
  const at = words.findIndex(
    (word) => !MOVER_PREFIXES.includes(word) && !ASSIGNMENT.test(word),
  );
  const name = words[at];
  if (name === undefined || !MOVERS.includes(name)) return undefined;
  const operands = words.slice(at + 1);
  const [to, ...more] = operands[0] === "--" ? operands.slice(1) : operands;
  if (
    name !== "cd" ||
    // `CDPATH=x cd y` goes where the variable says.
    words
      .slice(0, at)
      .some((word) => ASSIGNMENT.test(word)) ||
    to === undefined ||
    more.length > 0 ||
    to.startsWith("-") ||
    /[$`~*?]/.test(to)
  ) {
    return "a shell moved to a place the line does not say";
  }
  const next: string[] = [];
  for (const base of bases) {
    if (locate({ root, base }, to) === undefined) {
      return "a path outside the workspace";
    }
    next.push(resolve(base, to));
  }
  return next;
}

/**
 * Commands with no way to write a path they are given: a kept name there is
 * not a write. `find`, `sort`, `tree`, `diff`, `uniq` and `file` each have one
 * (`-fprint`, `-o`, an output operand), so they are not here.
 */
const READ_ONLY = [...READERS, "rg", "du", "stat", "test", "[", "cd"];

const HEREDOC_START =
  /^[\w./:=@+,%\- \t>|&;]*<<(-?)[ \t]*(['"]?)([A-Za-z_]\w*)\2(?![\w./:=@+,%-])[\w./:=@+,%\- \t>|&;]*$/;

/**
 * The line without the heredoc bodies that are data. A body is taken out
 * only where the shell cannot read it otherwise: no line outside the bodies
 * holds a quote, a backslash or a comment, every `<<` starts a heredoc in
 * plain words, each body ends at its delimiter, and a body the shell expands
 * (an unquoted delimiter) holds no command substitution. Anything else is
 * read whole, bodies included.
 */
function withoutHeredocBodies(command: string): string {
  const kept: string[] = [];
  const lines = command.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] as string;
    kept.push(line);
    if (!line.includes("<<")) {
      if (/['"\\#]/.test(line)) return command;
      continue;
    }
    const start = HEREDOC_START.exec(line);
    if (start === null) return command;
    const [, dash, quote, delimiter] = start;
    const ends = (candidate: string) =>
      (dash === "-" ? candidate.replace(/^\t+/, "") : candidate) === delimiter;
    const end = lines.findIndex((candidate, at) => at > i && ends(candidate));
    if (end === -1) return command;
    const body = lines.slice(i + 1, end).join("\n");
    if (quote === "" && /\$\(|`/.test(body)) return command;
    i = end;
  }
  return kept.join("\n");
}

/**
 * The text without the bodies of `$(cat <<'EOF'` … `EOF` `)` the shell runs:
 * under a quoted delimiter the body is printed as written, and it ends at
 * the first line that is the delimiter alone. The text before each is read
 * as the shell does (quotes, a backslash, a comment), so a start inside a
 * comment or a single quote is left in place.
 */
function withoutCatBodies(text: string): string {
  const start =
    /\$\(cat <<(['"])([A-Za-z_]\w*)\1\n(?:(?!\2\n)[^\n]*\n)*\2\n\)/g;
  let out = "";
  let read = 0;
  // A `$( )` opens quotes and comments of its own, inside a double quote
  // too; `parens` counts the `( )` it holds and `cases` the `case` whose
  // patterns end in `)`, so only its own `)` ends it.
  const frames: { quote: "" | "'" | '"'; parens: number; cases: number }[] = [
    { quote: "", parens: 0, cases: 0 },
  ];
  // `case` and `esac` as a command's first word, not an argument.
  const word = (name: string) =>
    text.startsWith(name, read) &&
    /(^|[\n;&|(])[ \t]*(?:(?:if|then|elif|else|while|until|do|time|time[ \t]+-p|!|\{)[ \t]+)*$/.test(
      text.slice(Math.max(0, read - 80), read),
    ) &&
    /^$|[\s;&|)]/.test(text[read + name.length] ?? "");
  let comment = false;
  let escaped = false;
  const scan = (to: number) => {
    for (; read < to; read += 1) {
      const char = text[read] as string;
      const frame = frames[frames.length - 1] as (typeof frames)[number];
      out += char;
      if (comment) {
        if (char === "\n") comment = false;
      } else if (escaped) {
        escaped = false;
      } else if (frame.quote === "'") {
        if (char === "'") frame.quote = "";
      } else if (char === "\\") {
        escaped = true;
      } else if (char === "$" && text[read + 1] === "(") {
        out += "(";
        read += 1;
        frames.push({ quote: "", parens: 0, cases: 0 });
      } else if (frame.quote === '"') {
        if (char === '"') frame.quote = "";
      } else if (char === "'" || char === '"') {
        frame.quote = char;
      } else if (char === "#" && /^$|[\s;&|()]/.test(text[read - 1] ?? "")) {
        comment = true;
      } else if (char === "(") {
        frame.parens += 1;
      } else if (char === ")") {
        if (frame.parens > 0) frame.parens -= 1;
        else if (frame.cases === 0 && frames.length > 1) frames.pop();
      } else if (word("case")) {
        frame.cases += 1;
      } else if (word("esac") && frame.cases > 0) {
        frame.cases -= 1;
      }
    }
  };
  for (const match of text.matchAll(start)) {
    const at = match.index;
    if (at < read) continue;
    scan(at);
    const frame = frames[frames.length - 1] as (typeof frames)[number];
    if (comment || escaped || frame.quote === "'") continue;
    out += "$()";
    read = at + match[0].length;
  }
  scan(text.length);
  return out;
}

const spelledOut = (words: readonly string[]) =>
  words
    .join(" ")
    .replace(/[{},]|\$\{?IFS\}?/g, " ")
    .split(/\s+/)
    .filter((word) => word !== "");

/** The part of a word the shell does not compute, when that part alone can be judged. */
function literalOf(word: string, written: string): string | undefined {
  const cut = word.indexOf("$");
  // In single quotes a dollar sign is a character of the name.
  if (cut === -1 || /^'[^']*'$/.test(written)) return word;
  // Only the spelled start is judged: `.git/$name` starts under `.git`,
  // `$DIR/x` starts nowhere yet.
  return cut === 0 ? undefined : word.slice(0, cut);
}

/** The word a redirect is glued to, with the `&` of an `&>`. */
const GLUED = /[^\s;&|()<>`]*&?$/;

/** A `'…'` after a `$`, where a backslash escapes the next character. */
const ANSI_C = /'((?:\\[\s\S]|[^'\\])*)'/y;
const ANSI_C_LETTERS: Readonly<Record<string, string>> = {
  a: "\x07",
  b: "\b",
  e: "\x1b",
  E: "\x1b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
  "\\": "\\",
  "'": "'",
  '"': '"',
};

/**
 * A letter whose escape names nothing: one shell keeps the backslash and
 * another may drop it, and that is all (`\%`, `\d`). Not one that starts a
 * control or meta character (`\c`, `\C-`, `\M-`), a number (`\x{…}`,
 * `\u`, a digit) or a blank.
 */
const UNKNOWN_LETTER = /^[^\scCMxuU\d]$/;

/**
 * The text a `$'…'` gives, where bash and zsh read its escapes alike: a
 * letter, a quote, a backslash, a character by its number in octal or hex
 * (one above ASCII is kept as that character, not as bytes). Null when an
 * escape is read another way by one of them, or by neither: a control
 * character (`\cx`), `\x{…}`, a `\0` before three more digits, a number
 * that gives a NUL or more than a byte, an ASCII character by its code
 * point (a bash before 4.2 keeps that escape as written), a letter that
 * names nothing. Given `unknown`, a letter that names nothing (one of
 * {@link UNKNOWN_LETTER}) is read with its backslash dropped, or left out.
 */
function ansiC(quoted: string, unknown?: "drop" | "omit"): string | null {
  let read = true;
  const text = quoted.replace(
    /\\(?:x([\da-fA-F]{1,2})|(?!0[0-7]{3})([0-7]{1,3})|u([\da-fA-F]{1,4})|U([\da-fA-F]{1,8})|([\s\S]))/g,
    (_, hex, octal, short, long, letter) => {
      const byte = hex !== undefined || octal !== undefined;
      const point = Number.parseInt(
        octal ?? hex ?? short ?? long ?? "",
        octal === undefined ? 16 : 8,
      );
      const given =
        letter !== undefined
          ? (ANSI_C_LETTERS[letter] ??
            (unknown !== undefined && UNKNOWN_LETTER.test(letter)
              ? { drop: letter, omit: "" }[unknown]
              : undefined))
          : point >= (byte ? 1 : 0x80) && point <= (byte ? 0xff : 0x10ffff)
            ? String.fromCodePoint(point)
            : undefined;
      read &&= given !== undefined;
      return given ?? "";
    },
  );
  return read ? text : null;
}

/**
 * The `'…'` that opens at `at` in a double-quoted script, as the script's
 * shell reads it once the line's shell has taken its own backslashes, and
 * where it ends in the line. Undefined when it is not followed to its end:
 * the double quote ends first, or the line's shell computes a part of it.
 */
function quotedInScript(
  line: string,
  at: number,
): [text: string, end: number] | undefined {
  let text = "";
  let escaped = false;
  for (let i = at + 1; i < line.length; i += 1) {
    let c = line[i] as string;
    if (c === '"' || c === "$" || c === "`") return undefined;
    if (c === "\\" && /[$`"\\\n]/.test(line[i + 1] ?? "")) {
      i += 1;
      c = line[i] as string;
      if (c === "\n") continue;
    } else if (c === "'" && !escaped) {
      return [text, i + 1];
    }
    text += c;
    escaped = !escaped && c === "\\";
  }
  return undefined;
}

/**
 * What a shell reads of a line that hides a command from a split on blanks:
 * a redirect glued to a word is read as the redirect it is, a blank is put
 * before it (`run0>/dev/null ls` as `run0 >/dev/null ls`), and `$'…'` is a
 * quoted name. Quotes, `$( )` and comments are followed, so what is only
 * text stays as written. A redirect that starts a word (`2>&1`, `&>> out`)
 * is left alone. With `hereStrings`, a here-string, which only gives the
 * command its input, is taken out with its word (`git<<<x -c …` as
 * `git -c …`). With `quotes`, what stands in or beside a quote is read
 * as well: a redirect glued to a word in a quote, where the text may be a
 * script (`sh -c 'run0>/dev/null ls'`), a `$'…'` with what its escapes give
 * (`$'su\x64o'` as `'sudo'`), in a double-quoted script as well, a `$"…"` in a
 * single-quoted one as the quote it is, and `$$` as the shell's own number,
 * not the start of a `$'…'`; null then when a `$'…'` holds an escape
 * {@link ansiC} does not read, or one in a double quote is not followed to
 * its end. A `$'…'` beside a heredoc, whose body may be text, is left as
 * written. Undefined when the line reads as it is written, null when a
 * here-string's word is not plain text (a quote, a `$`, a backslash, a
 * backtick, a `#` first, an extended glob's `(` after it, a blank other than
 * a space or a tab) or is missing, when the line also holds a `<<`, a `${`,
 * a `<<<` cut by quotes or backslashes, the word `case` (quoted or not) or
 * a blank other than a space, a tab or a line break, when a number before it
 * is a redirect's target (`2>&1<<<x`, `>& 1<<<x`, `>| 1<<<x`), when the line
 * holds a comment, when a `$'…'` holds an escape or a quote is left open, and
 * where the next word starts is not certain. `unknown` is handed to
 * {@link ansiC}.
 */
function shellReading(
  line: string,
  hereStrings = false,
  quotes = false,
  unknown?: "drop" | "omit",
): string | null | undefined {
  let out = "";
  /** What each open quote, `$(` (a depth) or backtick expects next. */
  const open: ("'" | '"' | "`" | number)[] = [];
  // A heredoc body is text, which this does not tell from commands, and a
  // `case` pattern's `)` or one in `${…}` reads here as the end of a `$( )`,
  // so a here-string beside a `<<` of any delimiter (`<<.END`), a `${` or a
  // `case` is not read.
  if (hereStrings && /(?<!<)<<(?!<)|\$\{/.test(line)) return null;
  // A `<<<` put together from quoted or escaped pieces (`'git<'"<<"'x'`) is
  // one in a script's text that this does not take out.
  if (hereStrings && /<['"\\]+<['"\\]*<|<['"\\]*<['"\\]+</.test(line)) {
    return null;
  }
  if (hereStrings && /(?<![\w-])case(?![\w-])/.test(line)) return null;
  // The shell splits words on a space, a tab and a line break only; another
  // blank (`true\v#`) is read here as one, as where a comment starts.
  if (hereStrings && /[^\S \t\n]/.test(line)) return null;
  const heredoc = !hereStrings && /<<-?\s*['"\\]?\w/.test(line);
  // The line as it is read on: a `$'…'` with an escape is written out in it.
  let written = line;
  /** Puts a blank before the redirect a word is glued to; a number there is its descriptor. */
  const apart = () => {
    const glued = GLUED.exec(out.slice(-256))?.[0] ?? "";
    const name = glued.replace(/&$/, "");
    if (name !== "" && !/^\d+$/.test(name)) {
      out = `${out.slice(0, out.length - glued.length)}${name} ${glued.slice(name.length)}`;
    }
  };
  for (let i = 0; i < written.length; i += 1) {
    const c = written[i] as string;
    const top = open.at(-1);
    if (hereStrings && written.startsWith("<<<", i)) {
      // A number or a `{name}` glued before it is its descriptor
      // (`git 3<<<x -c …`, `egrep {fd}<<<x -r x`).
      const word = /[^\s;&|()<>`]*$/.exec(out.slice(-256))?.[0] ?? "";
      if (word.length === 256) return null;
      if (/^(\d+|\{\w+\})$/.test(word)) {
        // After a `>`, a `<`, an `&` or a `>|` it is a redirect's target
        // (`2>&1<<<x`, `>| 1<<<x`).
        if (
          /(?:[<>&]|>\|)[ \t]*$/.test(out.slice(0, out.length - word.length))
        ) {
          return null;
        }
        out = out.slice(0, out.length - word.length);
      }
      // The shell ends the word only at a space, a tab, a line break or an
      // operator, which other readers here do not follow.
      const operand = /^[ \t]*([^ \t\n;&|()<>]*)/.exec(written.slice(i + 3));
      let text = operand?.[1] ?? "";
      let end = i + 3 + (operand?.[0].length ?? 0);
      // In quotes it is the text of a script (`sh -c 'git<<<x …'`), read the
      // same way, and the quote ends its word.
      const close = top === "'" || top === '"' ? text.indexOf(top) : -1;
      if (close !== -1) {
        end -= text.length - close;
        text = text.slice(0, close);
      }
      // An extended glob (`@(x)`) goes on past its `(`; a `#` after a
      // blank starts a comment, not the word; another blank inside it is split
      // on by the text reading.
      if (text === "" || /^#|['"\\$`\s]/.test(text) || written[end] === "(") {
        return null;
      }
      out += " ";
      i = end - 1;
    } else if (top === "'") {
      if (quotes && (c === "<" || c === ">")) apart();
      // In a script a `$"…"` is a quote (`sh -c 's$"u"do ls'`), and so is a
      // `$'…'` whose quotes are written between two pieces of the script
      // (`'s$'\''u'\''do ls'`): the `$` is left out.
      if (!(quotes && /^\$(?:"|'\\')/.test(written.slice(i, i + 4)))) out += c;
      if (c === "'") open.pop();
    } else if (quotes && c === "$" && written[i + 1] === "$") {
      // The shell's own number: a quote after it (`$$'x'`) is a plain one.
      out += "$$";
      i += 1;
    } else if (
      quotes &&
      !heredoc &&
      top === '"' &&
      /^\\?\$'/.test(written.slice(i, i + 3))
    ) {
      // In a script it is a quote as well (`sh -c "$'su\x64o' ls"`), with
      // its `$` kept from the line's shell or not: it is written out there.
      const inner = quotedInScript(written, written.indexOf("'", i));
      const text = inner === undefined ? null : ansiC(inner[0], unknown);
      if (inner === undefined || text === null) return null;
      // What the line's shell would take is kept from it.
      const plain = text.replaceAll("'", "'\\''").replace(/[$`"\\]/g, "\\$&");
      out += `'${plain}'`;
      i = inner[1] - 1;
    } else if (c === "\\") {
      out += c + (written[i + 1] ?? "");
      i += 1;
    } else if (top === '"') {
      if (quotes && (c === "<" || c === ">")) apart();
      out += c;
      if (c === '"') open.pop();
      else if (c === "`") open.push(c);
      else if (c === "$" && written[i + 1] === "(") {
        out += "(";
        open.push(0);
        i += 1;
      }
    } else if (
      hereStrings &&
      c === "$" &&
      written[i + 1] === "'" &&
      /^[^']*\\/.test(written.slice(i + 2))
    ) {
      // An escape in `$'…'` (`$'a\'b'`) is not followed here.
      return null;
    } else if (c === "'" || c === '"') {
      out += c;
      open.push(c);
    } else if (c === "`") {
      out += c;
      if (top === "`") open.pop();
      else open.push(c);
    } else if (c === "$" && written[i + 1] === "(") {
      out += "$(";
      open.push(0);
      i += 1;
    } else if (
      c === "$" &&
      !heredoc &&
      (written[i + 1] === "'" || written[i + 1] === '"')
    ) {
      // The name is quoted; the `$` is left out. With `quotes`, what a `$'…'`
      // escapes is written out first, as the plain quotes that give the same
      // text (`$'a\'b'` as `'a'\''b'`).
      ANSI_C.lastIndex = i + 1;
      const quoted = quotes ? ANSI_C.exec(written)?.[1] : undefined;
      const text = quoted?.includes("\\") ? ansiC(quoted, unknown) : undefined;
      if (text === null) return null;
      if (text !== undefined) {
        written = `${written.slice(0, i + 1)}'${text.replaceAll("'", "'\\''")}'${written.slice(ANSI_C.lastIndex)}`;
      }
    } else if (c === "#" && /(^|[\s;&|(])$/.test(out)) {
      // Where a comment starts (`a\\ #`, `@(#|y)`) is not followed with care.
      if (hereStrings) return null;
      const end = written.indexOf("\n", i);
      out += written.slice(i, end === -1 ? undefined : end);
      i = end === -1 ? written.length : end - 1;
    } else if (typeof top === "number" && c === "(") {
      open[open.length - 1] = top + 1;
      out += c;
    } else if (typeof top === "number" && c === ")") {
      if (top === 0) open.pop();
      else open[open.length - 1] = top - 1;
      out += c;
    } else if (c === "<" || c === ">") {
      apart();
      out += c;
    } else {
      out += c;
    }
  }
  // A quote left open (an apostrophe in a heredoc body, which this reads as
  // a quote) may hold a here-string that is not text.
  if (hereStrings && open.length > 0) return null;
  return out === line ? undefined : out;
}

const unquoted = (word: string) => word.replace(/['"\\]/g, "");

/**
 * A line that does not split: what the policy keeps for a person is looked
 * for in its text, and what cannot be seen passes. The text is cut at the
 * separators this knows, quoted or not, so a script inside a quote is read
 * as well. A line continuation joins the words around it, so the text is
 * read with and without it.
 */
function unsplitKept(
  command: string,
  root: string,
  from: readonly string[],
): string | null {
  const text = withoutHeredocBodies(command);
  const joined = text.replace(/\\\n/g, "");
  return (
    unsplitScan(text, root, from) ??
    (joined === text ? null : unsplitScan(joined, root, from))
  );
}

/** What ends a command in a line read as text. A redirect's `&` and `|` (`2>&1`, `&>`, `>|`) do not. */
const COMMAND_ENDS = /&&|\|\||(?<!(?<!\\)[<>])&(?!>)|(?<!(?<!\\)>)\||[;\n()`]/;

/**
 * bash and zsh read `&>` as a redirect; sh ends the command at the `&` and
 * runs the words after the target as a command of their own (`ls &>/dev/null
 * sudo ls`, `ls 1&>/dev/null sudo ls`). Which shell runs the line is not
 * known, so a tool or a command run as another user named after it goes to a
 * person: up to the end of the command after a plain target, and up to the
 * end of the line after a target that is not plain text or when that command
 * holds a quote, a `$`, a backslash or a backtick.
 */
function runAfterAmpersand(command: string): string | null {
  const text = withoutCatBodies(withoutHeredocBodies(command));
  const ends = [...text.matchAll(new RegExp(COMMAND_ENDS.source, "g"))].map(
    (end) => end.index ?? 0,
  );
  let next = 0;
  let looked = -1;
  for (const match of text.matchAll(/&>[>|&]?[ \t]*([^\s;&|()<>]*)/g)) {
    const target = match[1] ?? "";
    const start = (match.index ?? 0) + match[0].length;
    while (next < ends.length && (ends[next] as number) < start) next += 1;
    const stop = ends[next] ?? text.length;
    // A plain target in a command already looked at adds no words.
    if (stop === looked && !/['"\\$`]/.test(target)) continue;
    looked = stop;
    // What is not plain text may hold what ends a command here (`&>"a;b"`,
    // `&>$(…)`, `env "A=;ls"`), so every word after it is looked at.
    const unsure =
      target === "" ||
      /['"\\$`]/.test(target) ||
      text[start] === "(" ||
      /['"\\$`]/.test(text.slice(start, stop + 1));
    if (
      (unsure ? text.slice(start) : text.slice(start, stop))
        .split(/[\s;&|()<>`]+/)
        .map(unquoted)
        // Short options glued to a value (`env -iSsudo`) are looked past.
        .some(
          (word) =>
            mentionsTool(word) ||
            (/^-[^-]/.test(word) &&
              [...word].some(
                (_, at) => at > 1 && mentionsTool(word.slice(at)),
              )),
        )
    ) {
      return "a command sh runs after &>";
    }
    // Every later `&>` is in the text just looked at.
    if (unsure) return null;
  }
  return null;
}

function unsplitScan(
  text: string,
  root: string,
  from: readonly string[],
): string | null {
  let bases = [...from];
  for (const piece of text.split(/&&|\|\||[;|&\n()`]/)) {
    const pairs = piece
      .trim()
      .split(/\s+/)
      .map((word) => ({ written: word, word: unquoted(word) }))
      .filter((pair) => pair.word !== "");
    const written = pairs.map((pair) => pair.written);
    const words = pairs.map((pair) => pair.word);
    if (words.length === 0) continue;
    if (
      namesAsked(words) ||
      namesAsked(written) ||
      // A brace expansion or `$IFS` spells the blanks between words.
      namesAsked(spelledOut(words))
    ) {
      return "a part an ask rule names";
    }
    // Once the text is cut, what a printer is given in its piece is text.
    // The redirect targets the scan below matches are read wherever they
    // stand, inside a printed quote as well: a substitution in double
    // quotes runs.
    if (PRINTERS.includes(nameOf(words[0] as string))) continue;
    const moved = movedTo(words, root, bases);
    if (typeof moved === "string") return moved;
    const lead = words.find(
      (word) => !MOVER_PREFIXES.includes(word) && !ASSIGNMENT.test(word),
    );
    const mayWrite = !READ_ONLY.includes(nameOf(lead ?? ""));
    for (const pair of pairs) {
      const literal = literalOf(pair.word, pair.written);
      if (literal === undefined) continue;
      for (const base of bases) {
        const kept = wordKept({ root, base }, literal, mayWrite);
        if (kept !== null) return kept;
      }
    }
    if (moved !== undefined) {
      const next = placesAfter(bases, moved);
      if (typeof next === "string") return next;
      bases = next;
    }
  }
  // git, gh and grep are looked for outside the bodies `$(cat <<'EOF' …)`
  // gives as text: a pull request's body may show a command it does not run.
  for (const piece of withoutCatBodies(text).split(COMMAND_ENDS)) {
    const written = piece
      .trim()
      .split(/\s+/)
      .filter((word) => unquoted(word) !== "");
    const words = written.map(unquoted);
    for (const base of bases) {
      const kept = wideKept(words, { root, base }, written);
      if (kept !== null) return kept;
    }
  }
  // Every base the line may have reached is tried for a redirect's target.
  for (const [, quoted] of text.matchAll(
    />>?\|?[ \t]*((?:"[^"]*"|'[^']*'|[^\s;&|<>()'"])+)/g,
  )) {
    const target = literalOf(
      (quoted as string).replace(/['"\\]/g, ""),
      quoted as string,
    );
    if (target === undefined || target === "/dev/null") continue;
    for (const base of bases) {
      const kept = writeKept({ root, base }, target, false);
      if (kept !== null) return kept;
    }
  }
  return null;
}

/** What ends a word the shell reads, outside a quote. */
const WORD_ENDS = " \t\n;&|<>()";
/** How many redirects after a target are followed. */
const REDIRECTS_READ = 16;
/** How deep substitutions are followed before a word is taken as not followed. */
const SCAN_DEPTH = 32;
/** A redirect where a command's token starts: a descriptor or a `{name}` before it, a here-string or a heredoc. */
const REDIRECT_OP =
  /(?:\d+|\{\w+\})?(?:&>\||&>>?|<<<|<<-?|>>|>\||>&|<&|<>|>(?!\()|<(?!\())/y;

type ShellToken = {
  kind: "word" | "redirect" | "end" | "comment";
  start: number;
  end: number;
  /** A redirect's target or a heredoc's delimiter. */
  target?: true;
  /** The `$( )`, backtick pairs and `<( )` in the word, as spans of the line. */
  substitutions?: [number, number][];
};

/** Where a backtick pair that opens before `at` ends, or -1. */
function backtickEnd(text: string, at: number): number {
  for (let i = at; i < text.length; i += 1) {
    if (text[i] === "\\") i += 1;
    else if (text[i] === "`") return i + 1;
  }
  return -1;
}

/**
 * Where an arithmetic `$((…))` or `((…))` whose text starts at `at` ends,
 * or -1: its `<<` and `>` are operators, not redirects. The `$( )` and
 * backtick pairs in it are put in `substitutions`; one that holds a quote is
 * not followed.
 */
function arithmeticEnd(
  text: string,
  at: number,
  depth: number,
  substitutions: [number, number][],
): number {
  let parens = 2;
  for (let i = at; i < text.length; i += 1) {
    const c = text[i];
    if (c === "\\") i += 1;
    else if (c === "'" || c === '"') return -1;
    else if (
      c === "`" ||
      (c === "$" && text[i + 1] === "(" && text[i + 2] !== "(")
    ) {
      const end =
        c === "`"
          ? backtickEnd(text, i + 1)
          : scan(text, i + 2, ")", depth + 1);
      if (end === -1) return -1;
      substitutions.push([i, end]);
      i = end - 1;
    } else if (c === "(") parens += 1;
    else if (c === ")") {
      parens -= 1;
      // Bash and zsh read it as arithmetic only where the `)` that closes
      // its second `(` is followed by one more; else (`((cd x); ls)`) as
      // commands in subshells.
      if (parens === 1) return text[i + 1] === ")" ? i + 2 : -1;
    }
  }
  return -1;
}

/** Where a `$'…'` whose text starts at `at` ends, or -1. */
function ansiEnd(text: string, at: number): number {
  for (let i = at; i < text.length; i += 1) {
    if (text[i] === "\\") i += 1;
    else if (text[i] === "'") return i + 1;
  }
  return -1;
}

/**
 * The word that starts at `at`, followed as the shell reads it: where it
 * ends (-1 when that is not certain: a quote or a substitution left open, a
 * quote left open in a `${…}`, a single quote or `$'` in a `${…}` inside a
 * double quote, one of the cases {@link scan} does not follow), the
 * substitutions it holds outside single quotes, and whether one started in
 * it, followed to its end or not.
 */
function wordRead(
  text: string,
  at: number,
  depth: number,
  to?: number,
): { end: number; substitutions: [number, number][]; computes: boolean } {
  const substitutions: [number, number][] = [];
  let computes = false;
  /** Past the quote, escape or substitution at `i`; -1 when it is left open, undefined when none starts there. */
  const part = (i: number, quoted: boolean): number | undefined => {
    const c = text[i];
    const next = text[i + 1];
    if (c === "\\") return i + 1 < text.length ? i + 2 : -1;
    // `$[…]`, arithmetic of old, is not followed.
    if (c === "$" && next === "[") return -1;
    // `$$` is a parameter: a quote after it is a quote of its own. Before
    // a `(`, which bash refuses, it is read as `$` and a `$( )`.
    if (c === "$" && next === "$" && text[i + 2] !== "(") return i + 2;
    if (c === "`" || (c === "$" && next === "(")) {
      computes = true;
      const end =
        c === "`"
          ? backtickEnd(text, i + 1)
          : text[i + 2] === "("
            ? arithmeticEnd(text, i + 3, depth, substitutions)
            : scan(text, i + 2, ")", depth + 1);
      if (end !== -1) substitutions.push([i, end]);
      return end;
    }
    if (c === "$" && next === "{") {
      const before = computes;
      computes = false;
      let braces = 1;
      let j = i + 2;
      for (; j < text.length && braces > 0; ) {
        const d = text[j] as string;
        if (d === "'" || (d === "$" && text[j + 1] === "'")) {
          // In a double quote shells pair it differently (bash as a quote,
          // zsh as a character).
          if (quoted) return -1;
          const end =
            d === "'" ? text.indexOf("'", j + 1) + 1 : ansiEnd(text, j + 2);
          if (end <= 0) return -1;
          j = end;
          continue;
        }
        // A double quote in it (`${x:-"$(date)"}`) is followed as one.
        if (d === '"') {
          for (j += 1; text[j] !== '"'; ) {
            if (j >= text.length) return -1;
            const end = part(j, true);
            if (end === -1) return -1;
            j = end ?? j + 1;
          }
          j += 1;
          continue;
        }
        if (d === "}") braces -= 1;
        if (d === "{") braces += 1;
        const end = d === "{" || d === "}" ? undefined : part(j, true);
        if (end === -1) return -1;
        j = end ?? j + 1;
      }
      if (braces > 0) return -1;
      // A parameter that runs a command is a substitution as a whole.
      if (computes) substitutions.push([i, j]);
      computes ||= before;
      return j;
    }
    if (quoted) return undefined;
    if (c === "'") {
      const close = text.indexOf("'", i + 1);
      return close === -1 ? -1 : close + 1;
    }
    if (c === "$" && next === "'") return ansiEnd(text, i + 2);
    if (c === '"') {
      for (let j = i + 1; j < text.length; ) {
        if (text[j] === '"') return j + 1;
        const end = part(j, true);
        if (end === -1) return -1;
        j = end ?? j + 1;
      }
      return -1;
    }
    return undefined;
  };
  let i = at;
  // Text read as in a double quote, up to `to`: a heredoc's body.
  if (to !== undefined) {
    while (i < to) {
      const end = part(i, true);
      if (end === -1 || (end ?? 0) > to) {
        return { end: -1, substitutions, computes };
      }
      i = end ?? i + 1;
    }
    return { end: to, substitutions, computes };
  }
  if ((text[i] === "<" || text[i] === ">") && text[i + 1] === "(") {
    computes = true;
    i = scan(text, i + 2, ")", depth + 1);
    if (i === -1) return { end: -1, substitutions, computes };
    substitutions.push([at, i]);
  }
  while (i < text.length && !WORD_ENDS.includes(text[i] as string)) {
    const end = part(i, false);
    if (end === -1) return { end: -1, substitutions, computes };
    i = end ?? i + 1;
  }
  return { end: i, substitutions, computes };
}

/**
 * The commands starting at `at` as the shell splits them into tokens, up to the
 * `)` that closes a `$( )` or a `<( )` under `closer`, or to the end
 * of the line: where that is, or -1 when it is not certain. Quotes,
 * substitutions, arithmetic, comments and heredoc bodies are followed. A
 * `case` is counted where bash and zsh both start a command, so that the `)`
 * of its patterns does not close a substitution, up to its `esac`; one left
 * open is not followed. Both start one at the line's start, after an
 * operator, a `(` or a `)` (but not one of an extended glob, a `(` glued to
 * a word), after `if`, `then`, `elif`, `else`, `while`, `until`, `do`,
 * `time`, `coproc`, `!` or `{` that stand there themselves, and at the `{`
 * of `function name {`. Neither starts one inside `[[ … ]]`, a glob or an
 * array (`x=(…)`), nor at a pattern, where only `esac` (not past `|`) ends
 * the `case`; bash does not past a redirect. A `case`, `esac`, `[[` or `((` where either shell may start a
 * command and not both (past `fi`, `done`, `esac`, `}`, `]]`, `((…))`,
 * `time` options, a word past `function`, `coproc` or `repeat`, a
 * redirect where one would start, …) is
 * not followed, nor is a `case` whose word is not followed by `in`. Not
 * followed either are a `#` right after a `(` or anywhere in a glob, a
 * `$((` or `((` that does not end in `))`, a `$[…]`, a `)` that closes
 * nothing, and what is left open (a quote, a `(`, a heredoc). A `)` closes
 * the `(` it matches only where no `case` opened since; else it ends a
 * pattern. The tokens outside substitutions, comments among them, are put in
 * `tokens`.
 */
function scan(
  text: string,
  at: number,
  closer: ")" | undefined,
  depth: number,
  tokens?: ShellToken[],
): number {
  if (depth > SCAN_DEPTH) return -1;
  const heredocs: { delimiter: string; tabs: boolean; quoted: boolean }[] = [];
  // A `case` pattern ends in a `)` of its own.
  let cases = 0;
  // Each open `(`, with the `case`s open where it opened (a `)` past one
  // opened since ends a pattern), and whether it is glued to a word: an
  // extended glob, whose text holds no comment (`@(a #b)`).
  const parens: { cases: number; glued: boolean }[] = [];
  let afterParen = false;
  // Where bash and zsh both start a command: a `case` here is one.
  let first = true;
  // Where either may start one (a keyword anywhere, past `function`,
  // `coproc` or `repeat` and a word, past `time` options, past a redirect
  // where one would start). A `case`, `esac`, `[[` or `((` here and not at
  // `first` is a keyword to one reading and not the other: not followed.
  let loose = true;
  // At a `case` pattern, where only `esac` is a keyword, and not past `|`.
  let pattern = false;
  let barred = false;
  // Past `case`: 1 while its word is next, 2 while its `in` is.
  let expect = 0;
  // Past `function`: 1 while its name is next, 2 while a `{` would open it.
  let named = 0;
  // In `[[ … ]]` an operator joins words.
  let tested = false;
  let timed = false;
  // Past `|` (and newlines), bash reads `time` as a command, zsh as a keyword.
  let piped = false;
  let prior: string | undefined;
  let i = at;
  const inside = () => tested || parens.some((paren) => paren.glued);
  const end = (length: number) => {
    tokens?.push({ kind: "end", start: i, end: i + length });
    i += length;
    first = !inside() && !pattern;
    loose = true;
    timed = false;
    named = 0;
    prior = undefined;
  };
  while (i < text.length) {
    const c = text[i] as string;
    if (c === " " || c === "\t") {
      i += 1;
      afterParen = false;
      continue;
    }
    if (c === "\\" && text[i + 1] === "\n") {
      i += 2;
      continue;
    }
    // A `case` takes a word, then `in` past any newlines.
    if (
      expect !== 0 &&
      (expect === 1 || c !== "\n") &&
      /[\n#()<>;&|]/.test(c)
    ) {
      return -1;
    }
    const opened = afterParen;
    afterParen = false;
    if (c === "\n") {
      end(1);
      // Each body runs to the line that is its delimiter alone, compared as
      // written (a line continuation before it is not joined). The shell
      // substitutes in one whose delimiter is not quoted.
      for (const heredoc of heredocs.splice(0)) {
        const from = i;
        let to = i;
        for (;;) {
          if (i >= text.length) return -1;
          to = i;
          const stop = text.indexOf("\n", i);
          const line = text.slice(i, stop === -1 ? undefined : stop);
          i = stop === -1 ? text.length : stop + 1;
          const bare = heredoc.tabs ? line.replace(/^\t+/, "") : line;
          if (bare === heredoc.delimiter) break;
        }
        if (heredoc.quoted) continue;
        const body = wordRead(text, from, depth, to);
        if (body.end === -1) return -1;
        tokens?.push({
          kind: "word",
          start: from,
          end: to,
          target: true,
          substitutions: body.substitutions,
        });
      }
      continue;
    }
    if (c === "#") {
      if (opened || parens.some((paren) => paren.glued)) return -1;
      const stop = text.indexOf("\n", i);
      const to = stop === -1 ? text.length : stop;
      tokens?.push({ kind: "comment", start: i, end: to });
      i = to;
      continue;
    }
    if (c === "(" && text[i + 1] === "(" && loose && !first) return -1;
    if (first && c === "(" && text[i + 1] === "(") {
      const substitutions: [number, number][] = [];
      const close = arithmeticEnd(text, i + 2, depth, substitutions);
      if (close === -1) return -1;
      tokens?.push({ kind: "word", start: i, end: close, substitutions });
      i = close;
      first = false;
      loose = true;
      piped = false;
      prior = undefined;
      continue;
    }
    if (c === "(") {
      // An array (`x=(a b)`) is glued too: no command starts in it.
      const glued = i > at && !/[\s;&|()<>]/.test(text[i - 1] as string);
      parens.push({ cases, glued });
      end(1);
      piped = false;
      afterParen = true;
      continue;
    }
    if (c === ")") {
      const paren = parens.at(-1);
      // Past a glob a word goes on; past `name()` a function body starts.
      let starts = true;
      if (cases === (paren?.cases ?? 0)) {
        if (paren !== undefined) parens.pop();
        else if (closer === ")") return heredocs.length > 0 ? -1 : i + 1;
        else return -1;
        if (paren.glued) {
          starts =
            text[i - 1] === "(" && !/[?*+@!=]/.test(text[i - 2] as string);
        }
      }
      if (paren?.glued !== true || starts) pattern = false;
      end(1);
      piped = false;
      if (!starts) first = false;
      continue;
    }
    REDIRECT_OP.lastIndex = i;
    const op = REDIRECT_OP.exec(text)?.[0];
    if (op !== undefined) {
      if (expect !== 0) return -1;
      tokens?.push({ kind: "redirect", start: i, end: i + op.length });
      i += op.length;
      while (text[i] === " " || text[i] === "\t") i += 1;
      const target = wordRead(text, i, depth);
      if (target.end === -1 || target.end === i) return -1;
      if (/^(?:\d+|\{\w+\})?<<-?$/.test(op)) {
        heredocs.push({
          delimiter: text.slice(i, target.end).replace(/['"\\]/g, ""),
          tabs: op.endsWith("-"),
          quoted: /['"\\]/.test(text.slice(i, target.end)),
        });
      }
      tokens?.push({
        kind: "word",
        start: i,
        end: target.end,
        target: true,
        substitutions: target.substitutions,
      });
      i = target.end;
      // A word past a redirect is no keyword to bash (`>x case`).
      first = false;
      named = 0;
      piped = false;
      prior = undefined;
      continue;
    }
    const ends = /&&|\|\||;;&?|;&|\|&|[;&|]/y;
    ends.lastIndex = i;
    const ended = ends.exec(text)?.[0];
    if (ended !== undefined) {
      if (cases > 0 && /^;[;&]/.test(ended)) pattern = true;
      const bar = pattern && ended === "|";
      end(ended.length);
      barred = bar;
      piped = !pattern && (ended === "|" || ended === "|&");
      continue;
    }
    const word = wordRead(text, i, depth);
    if (word.end === -1 || word.end === i) return -1;
    const written = text.slice(i, word.end);
    let sure: boolean =
      (first && !(piped && written === "time")) ||
      (named === 2 && written === "{");
    piped = false;
    if (pattern) sure = written === "esac" && !barred;
    if (expect === 1) {
      expect = 2;
      sure = false;
    } else if (expect === 2) {
      if (written !== "in") return -1;
      expect = 0;
      pattern = true;
      sure = false;
    } else if (
      !sure &&
      (loose || pattern) &&
      /^(?:case|esac|\[\[)$/.test(written)
    ) {
      return -1;
    }
    if (sure && written === "case") {
      cases += 1;
      expect = 1;
    }
    if (sure && written === "esac") {
      if (cases > 0) cases -= 1;
      pattern = false;
    }
    if (sure && written === "[[") tested = true;
    if (tested && written === "]]") tested = false;
    const timing: boolean = timed && written.startsWith("-");
    timed = written === "time" || timing;
    named = sure && written === "function" ? 1 : named === 1 ? 2 : 0;
    first =
      sure &&
      /^(?:if|then|elif|else|while|until|do|time|coproc|!|\{)$/.test(written);
    loose =
      first ||
      pattern ||
      timing ||
      /^(?:if|then|elif|else|fi|while|until|do|done|time|coproc|!|\{|\}|\]\]|esac|in|nocorrect|noglob|always|end)$/.test(
        written,
      ) ||
      (prior !== undefined && /^(?:function|coproc|repeat)$/.test(prior));
    if (pattern) first = false;
    barred = false;
    prior = written;
    tokens?.push({
      kind: "word",
      start: i,
      end: word.end,
      substitutions: word.substitutions,
    });
    i = word.end;
  }
  return closer === undefined &&
    heredocs.length === 0 &&
    cases === 0 &&
    parens.length === 0
    ? i
    : -1;
}

/**
 * Whether a word of the command follows `at`, past the redirects between
 * (`2>&1`, `>/dev/null`), the line continuations and a comment that ends
 * it: undefined when one of those redirects is not followed.
 */
function wordAfter(text: string, at: number): boolean | undefined {
  let i = at;
  for (let read = 0; read <= REDIRECTS_READ; read += 1) {
    for (;;) {
      if (text[i] === " " || text[i] === "\t") i += 1;
      else if (text[i] === "\\" && text[i + 1] === "\n") i += 2;
      else break;
    }
    if (i >= text.length || text[i] === "#") return false;
    // A `{name}` before a redirect is its descriptor, with a blank between
    // as well, as {@link shellReading} writes a glued one apart.
    const named = /\{\w+\}[ \t]+(?=[<>]|&>)/y;
    named.lastIndex = i;
    if (named.test(text)) i = named.lastIndex;
    REDIRECT_OP.lastIndex = i;
    const op = REDIRECT_OP.exec(text)?.[0];
    if (op === undefined) return !/[;&|\n)]/.test(text[i] as string);
    if (read === REDIRECTS_READ) return undefined;
    i += op.length;
    while (text[i] === " " || text[i] === "\t") i += 1;
    const target = wordRead(text, i, 0);
    if (target.end === -1 || target.end === i) return undefined;
    i = target.end;
  }
  return undefined;
}

/**
 * Why a redirect's target that holds a substitution (`>$(…)`, `2>\`…\``,
 * `> >(…)`, `&>$(…)`) leaves the line unread: the text reading cuts the
 * words around it apart, so a word after it (`egrep >$(echo a) -r x`) is not
 * read with its command. Where nothing but a redirect or the end of the
 * command follows (`ls >$(mktemp)`, `bun test > out-$(date +%s).log 2>&1`),
 * no word is hidden. Every redirect the text holds is looked at, in a quote
 * or a comment as well: where its target or what follows is not followed
 * to its end, the line is not read.
 */
function targetUnread(text: string): string | null {
  for (const match of text.matchAll(
    /(?<![<>])(?:&>[>|]?|>>|>\||[<>]&|<>|>(?!\()|<(?![<(]))/g,
  )) {
    let start = (match.index ?? 0) + match[0].length;
    while (text[start] === " " || text[start] === "\t") start += 1;
    const target = wordRead(text, start, 0);
    if (!target.computes) continue;
    if (target.end === -1 || wordAfter(text, target.end) !== false) {
      return match[0].startsWith("&>")
        ? "an &> target the line does not read"
        : "a redirect target the line does not read";
    }
  }
  return null;
}

/**
 * The line with each `{name}` before a redirect, which may name the
 * descriptor it opens (`egrep {fd}>/dev/null -r x`), as a blank: a reading
 * added to the others. One glued to a word, or one bash takes as text
 * (`{1}>x`), is read so as well.
 */
const descriptorsNamed = (line: string) =>
  line.replace(/(?<!\$)\{\w+\}(?=[<>]|&>)/g, " ");

/** What {@link wordsApart} would take out of a line it does not follow to its end. */
const APART_UNSURE =
  /(?:[<>]|&>)[ \t]*[^\s;&|()<>]*['"\\$`]|[<>]\(|\$\(|`|\{\w+\}[<>]/;

/**
 * The line with what cuts its words apart in the text reading taken out, as
 * the shell splits it: a redirect whose target holds a blank, an operator or
 * a substitution, with its target (`egrep 2>"a;b" -r x` as `egrep -r x`), and
 * a substitution in a word another word of its command follows, as the
 * nothing it may give (`egrep $(echo) -r x` as `egrep -r x`), a `<( )`
 * as the one word it gives and arithmetic as a number; comments go. A
 * reading added to the others: what it takes out may be text the shell
 * keeps. Undefined when nothing is taken out, null when the line is not
 * followed to its end.
 */
function wordsApart(line: string): string | null | undefined {
  const tokens: ShellToken[] = [];
  if (scan(line, 0, undefined, 0, tokens) === -1) return null;
  const cuts: [number, number, string][] = [];
  let command: ShellToken[] = [];
  for (const token of [
    ...tokens,
    { kind: "end", start: 0, end: 0 } as ShellToken,
  ]) {
    if (token.kind !== "end") {
      command.push(token);
      continue;
    }
    const words = command.filter((t) => t.kind === "word" && !t.target);
    for (const [k, t] of command.entries()) {
      const target = command[k + 1];
      if (
        t.kind === "redirect" &&
        target !== undefined &&
        /[\s;&|()<>`]/.test(line.slice(target.start, target.end))
      ) {
        cuts.push([t.start, target.end, " "]);
      } else if (t.kind === "comment") {
        cuts.push([t.start, t.end, ""]);
      } else if (t.substitutions?.length && !t.target && words.at(-1) !== t) {
        for (const [from, to] of t.substitutions) {
          // A `<( )` gives a path, a word of its own; arithmetic a number.
          const put = /[<>]/.test(line[from] as string)
            ? "_"
            : line.startsWith("$((", from)
              ? "0"
              : "";
          cuts.push([from, to, put]);
        }
      }
    }
    command = [];
  }
  // A substitution inside another goes with it.
  let out = "";
  let read = 0;
  for (const [from, to, put] of cuts.sort(
    (a, b) => a[0] - b[0] || b[1] - a[1],
  )) {
    if (from < read) continue;
    out += line.slice(read, from) + put;
    read = to;
  }
  out += line.slice(read);
  return out === line ? undefined : out;
}

/**
 * The commands the substitutions of a line run, outside single quotes: the
 * text of each `$( )`, backtick pair and `<( )` (one in a `${…}` is among
 * them). Null when the line is not followed to its end.
 */
function bodiesOf(line: string): string[] | null {
  const tokens: ShellToken[] = [];
  if (scan(line, 0, undefined, 0, tokens) === -1) return null;
  const bodies: string[] = [];
  for (const token of tokens) {
    for (const [from, to] of token.substitutions ?? []) {
      if (line.startsWith("$((", from) || line.startsWith("${", from)) continue;
      if (line[from] !== "`") {
        bodies.push(line.slice(from + 2, to - 1));
        continue;
      }
      // In backticks the shell first drops the backslash before `$`, a
      // backtick and a backslash, and before `"` when they stand in a double
      // quote.
      const body = line
        .slice(from + 1, to - 1)
        .replace(/\\([$`\\])/g, (_, c: string) => c);
      bodies.push(body);
      // Read so only where it is followed: outside a double quote the
      // backslash stays.
      const quoted = body.replace(/\\"/g, '"');
      if (quoted !== body && scan(quoted, 0, undefined, 0) !== -1) {
        bodies.push(quoted);
      }
    }
  }
  return bodies;
}

/**
 * The readings {@link wordsApart} adds for a line and for each command its
 * substitutions run (`x=$(egrep $(echo) -r x)`), which the shell runs as
 * a line of its own, with its `{name}` taken out. Null when the line, or a
 * command in it that holds what would be taken out, is not followed to its
 * end.
 */
function apartReadings(line: string, depth = 0): string[] | null {
  const apart = wordsApart(line);
  if (apart === null) return null;
  const readings = typeof apart === "string" ? [apart] : [];
  for (const body of bodiesOf(line) ?? []) {
    if (depth >= SCAN_DEPTH) return null;
    const named = descriptorsNamed(body);
    const inner = apartReadings(named, depth + 1);
    if (inner === null) {
      if (APART_UNSURE.test(named)) return null;
      continue;
    }
    readings.push(...inner);
  }
  return readings;
}

/** More spellings of one name than this, or braces more than this deep in it, are not read. */
const SPELLINGS_READ = 64;
/**
 * The innermost brace a comma parts into choices, wherever it opens: the
 * quote around it may hold a script (`sh -c 'su{,}do'`), so one opened in
 * a quote or after a backslash is expanded as well. Inside it, a comma, a
 * brace or a blank in a quote or after a backslash is a character.
 */
const BRACE =
  /\{((?:[^{},'"\\]|\\.|'[^']*'|"(?:\\.|[^"\\])*")*,(?:[^{}'"\\]|\\.|'[^']*'|"(?:\\.|[^"\\])*")*)\}/;
/** A `$( )`, which may hold one `( )`. */
const DOLLAR_PARENS = String.raw`\$\((?:[^()]|\([^()]*\))*\)`;
const BACKTICKS = "`[^`]*`";
/** A `${…}`, which may hold another or a brace. */
const PARAMETER = String.raw`\$\{(?:[^{}]|\{[^{}]*\})*\}`;
/** A brace, with the blanks its quotes hold or a backslash keeps. */
const BRACED = String.raw`\{(?:[^{}\s'"\\]|\\.|'[^']*'|"(?:\\.|[^"\\])*")*\}`;
const SUBSTITUTION = new RegExp(`${DOLLAR_PARENS}|${BACKTICKS}`, "g");

/**
 * What a name may spell when what the shell computes in it gives nothing: a
 * `$( )` or a backtick pair, a parameter (`s$@udo`, `${x}sudo`), or else the
 * word a `${x:-…}` falls back to, a blank for `$IFS`, and each choice of a
 * brace (`su{,}do`), each spelling once. A name with more spellings than are
 * read, or with braces deeper than that, has none here: it is not spelled
 * out.
 */
function spellings(name: string): string[] {
  let all = new Set([
    name
      .replace(SUBSTITUTION, "")
      .replace(/\$\{IFS\}|\$IFS\b/g, " ")
      .replace(/\$\{\w+:?[-=+]([^{}]*)\}/g, "{,$1}")
      .replace(/\$\{\w+:?[-=+]((?:[^{}]|\{[^{}]*\})*)\}/g, "{,$1}")
      .replace(
        /\$\{(?:[^{}]|\{[^{}]*\})*\}|\$\[[^\]]*\]|\$(?:[A-Za-z_]\w*|[@*#?!$\d-])/g,
        "",
      ),
  ]);
  for (let deep = 0; deep <= SPELLINGS_READ; deep += 1) {
    const next = new Set<string>();
    let braced = false;
    for (const text of all) {
      const brace = BRACE.exec(text);
      if (brace === null) {
        next.add(text);
        continue;
      }
      braced = true;
      // A comma in a quote or after a backslash is a character of its choice.
      const choices = (brace[1] as string)
        .replace(/'[^']*'|"(?:\\.|[^"\\])*"|\\.|,/g, (part) =>
          part === "," ? "\0" : part,
        )
        .split("\0");
      for (const choice of choices) {
        next.add(
          text.slice(0, brace.index) +
            choice +
            text.slice(brace.index + brace[0].length),
        );
      }
    }
    if (!braced) return [...all];
    if (next.size > SPELLINGS_READ) return [];
    all = next;
  }
  return [];
}

/**
 * The words of a line read as text, by what stays glued in a word: a `$( )`,
 * then a backtick pair (a name inside the other is a word each time), then
 * neither. A `${…}` stays whole with the blanks it holds, a brace with those
 * its quotes hold or a backslash keeps.
 */
const WORDS = [[DOLLAR_PARENS], [BACKTICKS], []].map(
  (glued) =>
    new RegExp(
      `(?:${[...glued, PARAMETER, BRACED, "[^\\s;&|()<>`]"].join("|")})+`,
      "g",
    ),
);
const HOLDS_NO_NAME = new RegExp(
  `${DOLLAR_PARENS}|${BACKTICKS}|${PARAMETER}|${BRACED}`,
  "g",
);

/**
 * The line with each name that may spell a command run as another user
 * written as that command (`s$@udo ls` as `sudo ls`, `sh -c 'su{,}do ls'` as
 * `sh -c 'sudo ls'`), for the whole reading to say where the name stands.
 * A name a `$( )` or a backtick pair gives letters to is written with a
 * parameter in its place (`sud$(echo o)` as `sud$@`) when it may come out as
 * one. Only the name after the last `/` is spelled out: what the folders
 * before it compute stays, so no path is read as another. Undefined when no
 * name spells one.
 */
function elevatorsSpelled(line: string): string | undefined {
  const spelled = (word: string, at: number, text: string) => {
    const cut =
      word
        .replace(HOLDS_NO_NAME, (computed) => "_".repeat(computed.length))
        .lastIndexOf("/") + 1;
    const name = word.slice(cut);
    // A `$(` cut from its word holds more than is followed here.
    const opens = word.endsWith("$") && text[at + word.length] === "(";
    const computed =
      name.replace(SUBSTITUTION, () => "$@") + (opens ? "@" : "");
    const found =
      spellings(name).find((plain) =>
        unquoted(plain)
          .split(/[\s=]+/)
          .some(elevates),
      ) ?? (computed !== name && mayElevate(computed) ? computed : undefined);
    return found === undefined ? word : `${word.slice(0, cut)}${found}`;
  };
  const read = WORDS.reduce(
    (text, words) => text.replace(words, spelled),
    line,
  );
  return read === line ? undefined : read;
}

/**
 * The wide reading of a line whose shell may stand in any of the places
 * given: the line as it is written, then with what stands in or beside a
 * quote read as the shell reads it, each of the two also with its line
 * continuations joined, then each of these with the names
 * that may spell a command run as another user spelled out, and each
 * with a `{name}` before a redirect taken out and with a redirect whose
 * target the text reading cuts, or a substitution between words, taken out
 * as the shell would leave it. Each reading is added to the ones before it:
 * none of them reads a line as less than they did.
 */
function keptIn(
  command: string,
  root: string,
  from: readonly string[],
  depth: number,
): string | null {
  const kept = keptAsWritten(command, root, from, depth);
  if (kept !== null) return kept;
  let quoted = shellReading(command, false, true);
  if (quoted === null) {
    // An escape that only keeps or drops its backslash (`$'50\% done'`) is
    // read with the backslash dropped, which the text reading does to a kept
    // one as well, and with the escape left out; what either way keeps for a
    // person stays unread.
    const ways = (["drop", "omit"] as const).map((unknown) =>
      shellReading(command, false, true, unknown),
    );
    for (const way of ways) {
      if (typeof way !== "string" || keptIn(way, root, from, depth) !== null) {
        return "an escape the line does not read";
      }
    }
    quoted = undefined;
  }
  const read = new Set([command]);
  const lines: string[] = [];
  const add = (line: string | null | undefined) => {
    if (typeof line === "string" && !read.has(line)) {
      read.add(line);
      lines.push(line);
    }
  };
  const written = quoted === undefined ? [command] : [command, quoted];
  // The shell joins a line continuation before it splits words
  // (`egrep {fd}\⏎>/dev/null -r x`).
  for (const line of [...written]) {
    const joined = line.replace(/\\\n/g, "");
    if (joined !== line) written.push(joined);
  }
  add(quoted);
  for (const line of written) add(elevatorsSpelled(line));
  for (const line of written) {
    const named = descriptorsNamed(line);
    add(named);
    const apart = apartReadings(named);
    if (apart === null && APART_UNSURE.test(line)) unfollowed = true;
    for (const reading of apart ?? []) add(reading);
  }
  for (const line of lines) {
    const kept = keptAsWritten(line, root, from, depth);
    if (kept !== null) return kept;
  }
  return null;
}

function keptAsWritten(
  command: string,
  root: string,
  from: readonly string[],
  depth: number,
): string | null {
  const parts = partsOf(command);
  if (typeof parts === "string") {
    const kept = unsplitKept(command, root, from);
    if (kept !== null) return kept;
    // The line as the shell reads it (a glued redirect, a `$'…'` name, a
    // line continuation, then without its here-strings) is judged by the
    // whole reading, and may split.
    for (const hereStrings of [false, true]) {
      for (const source of new Set([command, command.replace(/\\\n/g, "")])) {
        if (hereStrings && !/<(?:['"\\]*<){2}/.test(source)) continue;
        const reading = shellReading(source, hereStrings);
        if (reading === null) {
          return "a here-string whose word the line does not read";
        }
        const shell = reading ?? (source === command ? undefined : source);
        if (shell === undefined) continue;
        if (shellReading(shell, hereStrings) === undefined) {
          const read = keptIn(shell, root, from, depth);
          if (read !== null) return read;
        } else if (hereStrings) {
          // A second reading would change it again (`$$'x'`), so the line
          // without its here-strings is not certain.
          return "a here-string whose word the line does not read";
        }
      }
    }
    // A quoted `&>` target (`&>"a;b"`) cuts the words around it apart in the
    // text reading, so the line is read without it as well; one that also
    // holds a `$`, a backtick or a backslash with a blank or an operator in a
    // quote or after a backslash (`&>"$v;b"`) is not read. `>&"a;b"` is read so
    // in bash too. A substitution in the target (`&>$(echo a)`, `&> >(cat)`)
    // cuts the words apart the same way: where a word follows it or its end
    // is not followed, the line is not read ({@link targetUnread}, which looks
    // at the other redirects' targets as well).
    for (const match of command.matchAll(
      /&>[>|]?[ \t]*((?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^\s;&|()<>'"\\])+)/g,
    )) {
      const target = match[1] ?? "";
      if (/["'\\][^"']*[\s;&|()<>]/.test(target) && /[$`\\]/.test(target)) {
        return "an &> target the line does not read";
      }
    }
    const after = runAfterAmpersand(command);
    const target =
      after ?? targetUnread(withoutCatBodies(withoutHeredocBodies(command)));
    if (after === null && target !== null) return target;
    const bare = command.replace(
      /(?:&>[>|]?|>&)[ \t]*(?:"[^"$`\\]*"|'[^']*'|[^\s;&|()<>'"$`\\])*(?:"[^"$`\\]*"|'[^']*')(?:"[^"$`\\]*"|'[^']*'|[^\s;&|()<>'"$`\\])*/g,
      " ",
    );
    if (bare !== command) {
      const read = keptIn(bare, root, from, depth);
      if (read !== null) return read;
    }
    return after;
  }
  let bases = [...from];
  for (const part of parts) {
    const moved = movedTo(part.words, root, bases);
    if (typeof moved === "string") return moved;
    for (const base of bases) {
      const kept = partKept(part, { root, base }, false, depth);
      if (kept !== null) return kept;
    }
    // A `cd` may not have run (`false && cd x`), so both places stay.
    if (moved !== undefined) {
      const next = placesAfter(bases, moved);
      if (typeof next === "string") return next;
      bases = next;
    }
  }
  return null;
}

/**
 * The wide reading: why the line still goes to a person, or null when the
 * adapter answers for it.
 */
export function keptForPerson(command: string, at: LinePlace): string | null {
  const place = placeOf(at);
  if (typeof place === "string") return place;
  resolved = new Map();
  unfollowed = false;
  try {
    return widelyKept(command, place);
  } finally {
    resolved = undefined;
  }
}

function widelyKept(command: string, place: Place): string | null {
  const kept = keptIn(command, place.root, [place.base], 0);
  const read = kept === MAY_ELEVATE ? namesFitted(command, place) : kept;
  if (read !== null) return read;
  return unfollowed ? "a line whose words the reading does not follow" : null;
}

/**
 * A line kept for a name that may run a command as another user, read with
 * each such name written as the commands it fits (`s$x` as `su`, `sudo`
 * and `sudoedit`): where every one of those lines passes, the name stands
 * where the plain one passes as well (`echo "x; d$y"`), and the line is read
 * without that check. A name whose computed parts are not found as written,
 * or more lines than {@link SPELLINGS_READ}, keep the line for a person.
 */
function namesFitted(command: string, place: Place): string | null {
  let lines = [command];
  const words = [...command.matchAll(/[^\s;&|()`]+/g)].reverse();
  for (const { 0: word, index = 0 } of words) {
    if (!mayElevate(word)) continue;
    const name = nameOf(
      word.replace(/\$(?=['"])/g, "").replace(/['"\\]/g, ""),
    ).toLowerCase();
    const shape = name.replace(COMPUTED, "*").replace(/\*+/g, "*");
    const fits = new RegExp(`^${globOf(shape, "(.*)")}$`);
    const computed = [...word.matchAll(COMPUTED)];
    const spelled: string[] = [];
    for (const elevator of ELEVATORS) {
      const letters = fits.exec(elevator)?.slice(1);
      if (letters === undefined) continue;
      if (letters.length !== computed.length) return MAY_ELEVATE;
      let out = word;
      for (const [k, part] of [...computed.entries()].reverse()) {
        const at = part.index ?? 0;
        out = `${out.slice(0, at)}${letters[k]}${out.slice(at + part[0].length)}`;
      }
      spelled.push(out);
    }
    lines = lines.flatMap((line) =>
      spelled.map(
        (out) =>
          `${line.slice(0, index)}${out}${line.slice(index + word.length)}`,
      ),
    );
    if (lines.length > SPELLINGS_READ) return MAY_ELEVATE;
  }
  if (lines.length === 1 && lines[0] === command) return MAY_ELEVATE;
  for (const line of lines) {
    if (keptIn(line, place.root, [place.base], 0) !== null) return MAY_ELEVATE;
  }
  fitNames = false;
  try {
    return keptIn(command, place.root, [place.base], 0);
  } finally {
    fitNames = true;
  }
}

/**
 * The narrow reading: null when the line splits with certainty and every
 * part is a command the workspace policy allows, else why it is left to the
 * person the engine asked.
 */
export function askedLineRefusal(
  command: string,
  at: LinePlace,
): string | null {
  const parts = partsOf(command, true, true);
  if (typeof parts === "string") return parts;
  const place = placeOf(at);
  if (typeof place === "string") return place;
  for (const part of parts) {
    const kept = partKept(part, place, true);
    if (kept !== null) return kept;
  }
  return null;
}

/**
 * A file tool's write, by the wide reading: why it goes to a person, or
 * null. The path is taken from the workspace root.
 */
export function writeKeptForPerson(
  path: string,
  workspace: string,
): string | null {
  const place = placeOf({ workspace, shell: workspace });
  return typeof place === "string" ? place : writeKept(place, path, false);
}
