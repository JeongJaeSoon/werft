import { refusedReadNames, WORKSPACE_POLICY } from "@werft-ai/runtime-core";
import { TELL_PLAINLY } from "./classifier-grants.ts";
import { refusedByRule } from "./workspace-permissions.ts";

/**
 * Why a rule refuses a command, what does the same work here, and what is
 * left to a person where that does not serve. The engine's refusal says none
 * of it. The texts are fixed: nothing of the command goes into them.
 */
type RuleRefusal = {
  patterns: readonly string[];
  why: string;
  instead: string;
  person: string;
};

const RULE_REFUSALS: readonly RuleRefusal[] = [
  {
    patterns: ["git -c*", "git -* -c*"],
    why: "`git -c` changes git's settings for one command, and one of those settings can run a program.",
    instead:
      "Run the same git command without `-c`. The commit's author is set already, so `git commit` needs none.",
    person:
      "run the command with that setting in their own copy of the repository",
  },
  {
    patterns: [
      "git config -f*",
      "git config * -f*",
      "git * config -f*",
      "git * config * -f*",
      "git * --file*",
      "git * --global*",
      "git * --system*",
    ],
    why: "git's settings outside the repository, or in a file named with `--file`, are not changed here.",
    instead:
      "For a setting of this repository, use `git config <name> <value>` with no `--global`, `--system` or `--file`. For a commit message kept in a file, use `git commit -F <file>`.",
    person: "change that setting on their own computer",
  },
  {
    patterns: [
      "git config alias.*",
      "git config * alias.*",
      "git * config alias.*",
      "git * config * alias.*",
    ],
    why: "a git alias can run any program under another name.",
    instead: "Write the git command out in full each time.",
    person: "set the alias in their own copy of the repository",
  },
  {
    patterns: ["gh *clone*"],
    why: "`gh` does not clone here, and any `gh` command with the word `clone` in it counts.",
    instead:
      "Get the repository with `attach_repository`, after `list_repositories` shows it. To read something of it, use `gh api` with no such word in the command.",
    person:
      "have the repository added to the ones this agent may use, when the list does not show it",
  },
  {
    patterns: ["gh *download*"],
    why: "`gh` does not download files here, and any `gh` command with the word `download` in it counts.",
    instead:
      "Read a failed CI job's log with `read_ci_log` when that tool is listed. Read a release's notes or a file of the repository with `gh api`, leaving that word out of the command.",
    person: "download the file and add it to this conversation",
  },
  {
    patterns: ["gh auth *"],
    why: "`gh`'s sign-in is not shown or changed here.",
    instead:
      "Leave it out: where GitHub is on for this session, `gh api` reads with the access it has already.",
    person: "check in the agent's settings that GitHub is on",
  },
  {
    patterns: ["gh alias *", "gh extension *"],
    why: "a `gh` alias or extension can run any program under another name.",
    instead: "Use `gh`'s own commands, written out in full.",
    person: "run it on their own computer",
  },
  {
    patterns: ["gh api *@*", "gh api *--input*"],
    why: "`gh api` can send a file's content with `@` or `--input`, so a command with either in it is refused, whatever it stands for.",
    instead:
      'To read, leave it out: in an address write `%40` for the `@`; in place of a `--jq` filter such as `@base64d`, ask for a file\'s own text with `-H "Accept: application/vnd.github.raw+json"`; in place of `@tsv` or `@csv`, take the JSON as it is. To write to GitHub, use the `github` tools.',
    person: "do it on GitHub themselves",
  },
  {
    patterns: WORKSPACE_POLICY.shellWrappers,
    why: "a command handed to another shell (`bash -c`, `sh` reading from a pipe, `eval`) cannot be checked.",
    instead:
      "Run the inner command itself, without the shell around it. What is refused on its own stays refused.",
    person: "run it on their own computer",
  },
];

/** For a line that names a secret file in a way that shows no whole name. */
const SECRET_NAMED: Omit<RuleRefusal, "patterns"> = {
  why: "it names, or could come to name, a file that holds secrets, and no tool opens or writes one here.",
  instead:
    "Do the rest of the work without that file, with each other file's name written out in full. Do not try to reach it or its contents in any other way.",
  person: "open the file themselves and say what in it is no secret",
};

/** For code whose file name only holds a secret file's: the rule reads text. */
const LIKE_SECRET_NAMED: Omit<RuleRefusal, "patterns"> = {
  why: "a shell command is matched as text, and a file's name in it holds the name of a file that keeps secrets.",
  instead:
    "Open that file with the file reading tool, which goes by the file's own name. Where that refuses it too, do the rest of the work without it.",
  person: SECRET_NAMED.person,
};

const UNKNOWN: Omit<RuleRefusal, "patterns"> = {
  why: "a part of it is of a kind that is always refused here. Which part is not known.",
  instead:
    "When it is several commands in one, run each by itself: the one refused again is the part.",
  person: "run that part themselves",
};

/** A rule's pattern as the engine reads it: `\*` is a star, `*` anything. */
function matcher(pattern: string): RegExp {
  const source = pattern
    .split(/(\\\*|\*)/)
    .map((part) =>
      part === "*"
        ? "[^]*"
        : part.replace(/^\\\*$/, "*").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    )
    .join("");
  return new RegExp(`^${source}$`);
}

const KINDS = RULE_REFUSALS.map((refusal) => ({
  refusal,
  matchers: refusal.patterns.map(matcher),
}));

// Of these a copy, an add and a commit are refused more than a read is.
const SECRET_WORDS = [
  ...refusedReadNames(),
  ...WORKSPACE_POLICY.secretNameParts,
].map((name) => new RegExp(matcher(`*${name}*`), "i"));
const holdsSecretWord = (text: string) =>
  SECRET_WORDS.some((name) => name.test(text));
/** A read whose files are written out, with nothing the shell completes. */
const PLAIN_READ = new RegExp(
  `^(?:${WORKSPACE_POLICY.secretRead.readers.join("|")}) [\\w./ -]+$`,
);
const CODE_FILE =
  /\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|kts?|swift|cs|php|c|cc|cpp|h|hpp|vue|svelte)$/i;

/** Whether each name in a read that holds a secret file's is a code file's. */
function readsOnlyCode(command: string): boolean {
  const names = command.split(" ").filter(holdsSecretWord);
  return (
    PLAIN_READ.test(command) &&
    names.length > 0 &&
    names.every((name) => CODE_FILE.test(name))
  );
}

/**
 * The line and the commands in it, each without what is set before it, and
 * once more without where it reads from or writes to.
 */
function commandsOf(line: string): string[] {
  return [line, ...line.split(/&&|\|\||[;|&\n]|\$\(|[`()]/)].flatMap((part) => {
    const command = part.trim().replace(/^(?:\w+=\S*\s+)+/, "");
    return [command, command.replace(/\s*[<>].*$/s, "")];
  });
}

function refusalsOf(
  command: string,
  fileNamed: boolean,
): Omit<RuleRefusal, "patterns">[] {
  const commands = commandsOf(command);
  const found = KINDS.filter(({ matchers }) =>
    matchers.some((rule) => commands.some((part) => rule.test(part))),
  ).map(({ refusal }) => refusal);
  if (found.length > 0 || fileNamed) return found;
  if (!holdsSecretWord(command)) return [UNKNOWN];
  return [readsOnlyCode(command) ? LIKE_SECRET_NAMED : SECRET_NAMED];
}

/**
 * What the model is told of a shell command a rule refused before anybody was
 * asked. Undefined for any other call, and for one refused for nothing but the
 * file names it was told of already (`fileNamed`).
 */
export function ruleRefusalNote(
  call: {
    tool_name: string;
    tool_use_id: string;
    tool_input: unknown;
    tool_response?: unknown;
  },
  fileNamed: boolean,
): string | undefined {
  const command = (call.tool_input as { command?: unknown } | null)?.command;
  if (
    call.tool_name !== "Bash" ||
    typeof command !== "string" ||
    !refusedByRule(call.tool_response)
  ) {
    return undefined;
  }
  const refusals = refusalsOf(command, fileNamed);
  if (refusals.length === 0) return undefined;
  return [
    `Bash (${call.tool_use_id}) was refused before it ran, and nobody was asked. None of it ran, the other commands on the same line included.`,
    ...refusals.map(
      ({ why, instead, person }) =>
        `Why: ${why} Instead: ${instead} If that does not serve, the user can: ${person}.`,
    ),
  ].join("\n");
}

/** Said once after the notes above, however many calls were refused. */
export const GO_ON_AFTER_A_RULE = `When what is said to use instead does the work the user asked for, go on with it now: do not stop to ask, and do not report the refusal. When it does not, do not try the refused command in other spellings: finish what you can, then say once what was not done, why, and what the user can do. ${TELL_PLAINLY}`;
