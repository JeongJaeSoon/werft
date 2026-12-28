import {
  heldEnvWords,
  refusedReadNames,
  WORKSPACE_POLICY,
  workspaceAskGroups,
} from "@werft-ai/runtime-core";
import { tryRealpath } from "./working-folder.ts";

/**
 * The shared workspace policy (`WORKSPACE_POLICY` in runtime-core) as this
 * engine's permission rules, handed to it as flag settings, which a
 * repository's `.claude/settings.json` cannot widen or drop.
 *
 * The engine judges deny, then ask, then allow, and the first match wins, so
 * `deny` and `ask` carve the paths and flags the policy keeps out of the
 * broad `allow`. `deny` (the policy's `refused` part: keys, secrets read by
 * name, git config, `gh` credentials, and a shell wrapped in another) is
 * refused at the rule stage in every mode, before any prompt, `canUseTool` or
 * auto classifier. An `ask` goes to a person even in auto. The rest of the
 * policy's shell list is judged: outside auto it is an `ask`; in auto it gets
 * no rule and the allow of its program is left out, so the classifier decides
 * it. File writes have no such switch (an Edit rule cannot hand a path to the
 * classifier without dropping the workspace allow, which would also let a
 * shell redirect run unjudged), so every edit path the policy keeps stays an
 * `ask` or a `deny`; in auto a sample of the secret env file is taken out of
 * its ask and the workspace allow covers it. A compound command (`a && b`, `a; b`, `a | b`, `$(b)`) is split
 * by the engine and every part has to match an allow rule; one part outside
 * asks for the whole, and one part a deny rule names refuses the whole. The engine resolves symlinks before it matches a
 * path rule, so a link inside the workspace that points out is judged by where
 * it leads, and it checks a redirect target the same way.
 *
 * These are text rules, a safety net and not a boundary. Code the session
 * writes into its workspace and then runs (a test, a package script, a git
 * hook the repository ships) is not inspected; the container and its egress
 * proxy are what hold that.
 */

const policy = WORKSPACE_POLICY;

/**
 * Where a shell wrapped in another goes: refused in every mode, or judged
 * like the rest (the classifier in auto, a person elsewhere, since no allow
 * covers it). Only this switch picks between the two.
 */
const WRAPPED_SHELLS = "refused" as "refused" | "judged";

export type WorkspaceRules = { allow: string[]; ask: string[]; deny: string[] };

/**
 * A path the rule syntax cannot carry literally is left out, so the file
 * rules vanish and the engine asks, rather than a glob or a bracket widening
 * the rule past the workspace.
 */
const LITERAL_PATH = /^\/[\w./@+,:=-]*$/;

function workspaceRoots(cwd: string): string[] {
  const roots = new Set<string>();
  for (const candidate of [cwd, tryRealpath(cwd)]) {
    const trimmed = candidate.replace(/\/+$/, "");
    if (trimmed !== "" && LITERAL_PATH.test(trimmed)) roots.add(trimmed);
  }
  return [...roots];
}

const refused = policy.refused;
/** The file rule a sample of the secret env file is taken out of in auto. */
const ENV_EDIT_PATH = `**/${refused.envFile}.*`;
for (const [list, within, name] of [
  [refused.gitShapes, policy.git.ask, "git.ask"],
  [refused.editPaths, policy.sensitiveEditPaths, "sensitiveEditPaths"],
  [[refused.envFile], policy.secretNameParts, "secretNameParts"],
  [[ENV_EDIT_PATH], policy.sensitiveEditPaths, "sensitiveEditPaths"],
] as const) {
  const missing = list.filter((entry) => !within.includes(entry));
  if (missing.length > 0) {
    throw new Error(`workspace policy names ${missing} not in ${name}`);
  }
}

const allowedPrograms = [
  ...policy.git.allow,
  ...policy.read.allow,
  ...policy.fs.allow,
  ...policy.dev.commands,
];

/** The shell lines a person or, in auto, the classifier judges. */
function judgedShellPatterns(): string[] {
  const groups = workspaceAskGroups();
  return [
    ...groups.gitShapes.filter((shape) => !refused.gitShapes.includes(shape)),
    ...groups.sed,
    ...groups.fsPaths,
    ...groups.rgHidden,
    ...groups.devPaths,
  ];
}

// A program kept allowed in auto with a judged shape would run that shape
// unjudged. This catches a judged pattern that names the program first; one
// that starts with a wildcard or a prefix the engine strips is not caught.
for (const program of policy.autoShellAllow) {
  if (!allowedPrograms.includes(program)) {
    throw new Error(`workspace policy allows ${program} in auto only`);
  }
  const judged = judgedShellPatterns().filter(
    (pattern) => pattern === program || pattern.startsWith(`${program} `),
  );
  if (judged.length > 0) {
    throw new Error(`workspace policy judges ${judged} of ${program}`);
  }
}

/**
 * A secret read or copied by a name: `.env` and the known names, each exactly,
 * so that `.env.local.example` stays a sample. A name ends the line or is
 * followed by a blank: the engine unquotes words and reads a tab as a blank.
 */
const ENV_NAME = `${refused.envFile}*`;
const NAME_ENDS = [" "];
const ENV_REFUSED = [refused.envFile, ...refused.envSecretNames].flatMap(
  (name) => [name, ...NAME_ENDS.map((end) => `${name}${end}*`)],
);

const envFiles = policy.autoEnvFiles;
const { openers, readers } = policy.secretRead;
/** A line up to the name it opens or copies, where every operand is a file. */
const FILE_LINES = [...openers, ...policy.fs.askWhenSecretNamed].map(
  (command) => `${command} *`,
);
/** The same where an operand may be a text, a script or a message. */
const TEXT_LINES = [
  ...readers
    .filter((command) => !openers.includes(command))
    .map((command) => `${command} *`),
  "git *",
];
/** Where a file and no code starts in those: `process.env.CI` asks nobody. */
const FILES_IN_TEXT_LINES = TEXT_LINES.flatMap((line) =>
  [" ", "/", ...(line === "git *" ? [":"] : [])].map(
    (start) => `${line}${start}`,
  ),
);
/** A name that ends in a word, joined to the rest. */
const joinedEnds = (word: string) =>
  envFiles.joiners.map((joiner) => `${refused.envFile}*${joiner}${word}`);
const capitalized = (word: string) =>
  `${word.charAt(0).toUpperCase()}${word.slice(1)}`;
/** The words of `autoEnvFiles.ends`, and its ends that are no word (`~`). */
const OTHER_WORDS = envFiles.ends
  .filter((end) => end.startsWith("."))
  .map((end) => end.slice(1));
const OTHER_ENDS = envFiles.ends
  .filter((end) => !end.startsWith("."))
  .map((end) => `${refused.envFile}*${end}`);

/**
 * What auto asks of a name written out: one rule for a line and a name, not
 * one for each way a name may start, so that all the rules together stay
 * within `RULES_SIZE`. A shell rule minds case, so capitals are spelled out.
 */
const ENV_NAME_ASKS_IN_AUTO = (() => {
  const under = (lines: string[], names: string[]) =>
    names.flatMap((name) => lines.map((line) => `${line}${name}`));
  const ended = (names: string[]) =>
    names.flatMap((name) => [
      name,
      ...NAME_ENDS.map((after) => `${name}${after}*`),
    ]);
  const inCapitals = (word: string) =>
    `${refused.envFile}.*${word.toUpperCase()}`;
  return [
    ...under(
      [...FILE_LINES, ...TEXT_LINES],
      [
        ...envFiles.starts.map((start) => `${start}*`),
        ...ended([
          ...heldEnvWords().flatMap((word) => [
            ...joinedEnds(word),
            ...joinedEnds(capitalized(word)),
            inCapitals(word),
          ]),
          ...OTHER_WORDS.map((word) => `${refused.envFile}*.${word}`),
          ...OTHER_ENDS,
        ]),
      ],
    ),
    ...under(
      [...FILE_LINES, ...FILES_IN_TEXT_LINES],
      ended(
        OTHER_WORDS.flatMap((word) => [
          ...joinedEnds(word).slice(1),
          `${refused.envFile}.*${capitalized(word)}`,
          inCapitals(word),
        ]),
      ),
    ),
  ];
})();

const GIT_READ = new RegExp(
  `^git \\*(?:${policy.secretRead.gitReaders.join("|")})\\*+`,
);

/** A name written onto an option (`-nf.env`). */
const ON_AN_OPTION = /-\w*f$/;
const QUOTED = /["']/;

const FIRST_OR_LATER_OPERAND = new RegExp(
  `^(${readers.join("|")}) (?:\\* )?(?=[.\\w\\\\])`,
);
/** `cat <name>` and `cat <file> <name>` as one rule. */
const anyOperand = (pattern: string) =>
  pattern.replace(FIRST_OR_LATER_OPERAND, "$1* ");

/**
 * The same refusals in fewer rules. The engine unquotes a word before it
 * matches, but not in a line the shell completes, so only an env name, which
 * asks there, has no rule between quotes. A line of files is refused wherever
 * the env name stands in it, so a longer name that ends as one
 * (`web.env.prod`) is too. A name written onto an option is refused by the
 * option's letters: an env name whatever the command, any other by the last.
 */
function fewerRefusals(patterns: string[]): string[] {
  const opened = new RegExp(`^(${openers.join("|")}) `);
  return patterns
    .filter((pattern) => !(QUOTED.test(pattern) && pattern.endsWith(ENV_NAME)))
    .map((pattern) => {
      if (!pattern.endsWith(ENV_NAME)) {
        return anyOperand(pattern.replace(/\*-\w?f(?=\.|\w)/, "*f"));
      }
      const command = opened.exec(pattern)?.[1];
      if (command !== undefined) return `${command} *${ENV_NAME}`;
      return anyOperand(pattern)
        .replace(/^git \*cat-file\*.*$/, `git *cat-file*${ENV_NAME}`)
        .replace(/^.*\*(?=-\wf\.)/, "*");
    });
}

/** `git show HEAD:web.env.prod`: a file at a commit. */
const FILE_AT_A_COMMIT = `git *show HEAD:*${ENV_NAME}`;

/**
 * The other secrets where the shell completes the name: right after what it
 * completes, or around and after a file's extension. A letter after `$X`
 * belongs to the variable, so only a name that starts with none follows it.
 * A search for `\.key$` is none.
 */
const COMPLETED_NAMES = [
  ...refusedReadNames()
    .filter((name) => !name.startsWith(refused.envFile) && /^[^*]/.test(name))
    .flatMap((name) => [
      `*{${name}`,
      `*{*,${name}`,
      `*}${name}`,
      /^\w/.test(name) ? `*)${name}` : `*$*${name}`,
      `*\`${name}`,
      `*\\*${name}`,
    ]),
  ...policy.secretRead.extensions.flatMap((extension) => [
    `*${extension}\\**`,
    `*${extension}{*`,
    `*${extension}\${*`,
    `*${extension}$(*`,
    `*{*${extension},*`,
    `*{*,*${extension}}*`,
    `*$(*${extension})*`,
    `*\`*${extension}\`*`,
  ]),
];
const COMPLETED_REFUSALS = [...readers, "git"].flatMap((command) =>
  COMPLETED_NAMES.map((name) => `${command} ${name}`),
);

/**
 * Where a line's env name starts after what the shell completes, in a line
 * whose operand may be a text (`{ ...process.env }` is none).
 */
const COMPLETED_ENV_ASKS = [
  ...openers.map((command) => `${command} *`),
  ...TEXT_LINES,
].flatMap((line) =>
  ["{", ",", " \\*", "/\\*", "=\\*"].map((start) =>
    anyOperand(`${line}${start}${ENV_NAME}`),
  ),
);

/**
 * A pattern that asks outside auto, kept in auto for the lines the shell
 * completes: with an expansion where any of its stars stands, so whether it
 * comes before the name or after. The git readers share one rule, and a name
 * on an option, which no sample is, asks as it stands.
 */
function expansionAsks(pattern: string): string[] {
  const shared = anyOperand(pattern).replace(GIT_READ, "git *");
  if (ON_AN_OPTION.test(shared.slice(0, -ENV_NAME.length))) return [shared];
  const command = shared.split(" ")[0] as string;
  const parts = (
    openers.includes(command) ? `${command} *${ENV_NAME}` : shared
  ).split("*");
  return parts
    .slice(1)
    .flatMap((_, i) =>
      envFiles.expansions.map(
        (mark) =>
          `${parts.slice(0, i + 1).join("*")}*${mark}*${parts.slice(i + 1).join("*")}`,
      ),
    );
}

/**
 * A pattern on a secret's name: refused, except that a name that only starts
 * with `envFile` (a sample such as `.env.example`) still asks, since the
 * shell rule syntax cannot leave the samples out of a refusal. In auto a line
 * written out asks by its name's last word, so that a sample does not; one
 * the shell completes asks as outside auto.
 */
function splitSecretNamed(
  patterns: string[],
  deny: string[],
  ask: string[],
  auto: boolean,
): void {
  const named = (pattern: string) => pattern.endsWith(ENV_NAME);
  const refusals = [
    ...new Set([
      ...fewerRefusals(patterns),
      ...COMPLETED_REFUSALS,
      FILE_AT_A_COMMIT,
    ]),
  ];
  deny.push(
    ...refusals.filter((pattern) => !named(pattern)),
    ...refusals
      .filter(named)
      .flatMap((pattern) =>
        ENV_REFUSED.map((name) => pattern.replace(ENV_NAME, name)),
      ),
  );
  const asked = patterns.filter(named);
  ask.push(
    ...(auto
      ? new Set([...ENV_NAME_ASKS_IN_AUTO, ...asked.flatMap(expansionAsks)])
      : asked),
    ...COMPLETED_ENV_ASKS,
  );
}

/**
 * `ENV_EDIT_PATH` as auto asks it. A `!` rule takes the samples out of the
 * ask before it, and the engine honours one only beside a rule relative to
 * the session's directory.
 */
const ENV_EDIT_ASKS_IN_AUTO = [
  `Edit(${ENV_EDIT_PATH})`,
  ...envFiles.samples.flatMap((name) => [
    `Edit(!**/${name})`,
    `Edit(!**/${refused.envFile}.*${name.slice(refused.envFile.length)})`,
  ]),
];

/**
 * The names a shell line asks for, from the same lists, and the longer names
 * that end as one.
 */
const ASKED_FILE_NAMES = [
  ...envFiles.starts.map((start) => `${start.replace("/", "/*")}*`),
  ...[
    ...[...heldEnvWords(), ...OTHER_WORDS].flatMap(joinedEnds),
    ...OTHER_ENDS,
  ].map((name) => `*${name}`),
];

/**
 * The file tools on those. Relative to the session's directory too, so that
 * no rule repeats its path. These rules take no notice of case.
 */
const ENV_FILE_ASKS = ASKED_FILE_NAMES.flatMap((name) => [
  `Read(**/${name})`,
  `Edit(**/${name})`,
]);

/**
 * The secrets the read patterns name, refused to the file tools; an env name
 * also at the end of a longer one. The engine holds a command's operands
 * against these too, so code that reads as an env name is left out. A later
 * rule wins, so that code is refused by any other name (`process.env.key`).
 */
function secretFileRefusals(): string[] {
  const envNames = [refused.envFile, ...refused.envSecretNames];
  return [
    ...envNames.map((name) => `Read(**/*${name})`),
    ...envFiles.codeNames.flatMap((name) => [
      `Read(!**/${name})`,
      `Read(!**/${name}.*)`,
    ]),
    ...refusedReadNames()
      .filter((name) => !envNames.includes(name))
      .map((name) => `Read(**/${name})`),
  ];
}

/**
 * What the ask and deny rules together may take of the request that carries
 * them in auto. A session whose rules take more runs no tool, so that none
 * runs without them. Raising it is no way to fit another name.
 */
export const RULES_SIZE = 700_000;

/** What the engine writes around one rule there and beside them all, rounded up. */
const AROUND_A_RULE = 36;
const BESIDE_THE_RULES = 8_000;

/** The size of the rules as the engine sends them, never less than it. */
export function rulesSize(rules: { ask: string[]; deny: string[] }): number {
  return [...rules.ask, ...rules.deny].reduce(
    (size, rule) => size + JSON.stringify(rule).length + 1 + AROUND_A_RULE,
    BESIDE_THE_RULES,
  );
}

const REFUSED_BY_RULE =
  /denied by your permission settings|covered by a Read deny rule|^Permission to use Bash .*has been denied\.$/s;

/**
 * Whether the engine refused a call by a deny rule, of a call that neither ran
 * nor was refused by anything else: the caller leaves those out.
 */
export function refusedByRule(response: unknown): boolean {
  return (
    typeof response === "string" &&
    REFUSED_BY_RULE.test(response.replace(/<\/?tool_use_error>/g, ""))
  );
}

const REFUSED_FILE_NAMES = (() => {
  const { codeNames } = envFiles;
  const envNames = [refused.envFile, ...refused.envSecretNames];
  const matcher = (globs: string[]) =>
    new RegExp(
      `(?:^|/)(?:${globs
        .map((glob) =>
          glob
            .split("*")
            .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
            .join("[^/]*"),
        )
        .join("|")})$`,
      "i",
    );
  return {
    env: matcher(envNames.map((name) => `*${name}`)),
    other: matcher(
      refusedReadNames().filter((name) => !envNames.includes(name)),
    ),
    code: matcher(codeNames.flatMap((name) => [name, `${name}.*`])),
    asked: matcher(ASKED_FILE_NAMES),
  };
})();

/** Whether the engine's file tools refuse the file for its name. */
export const isRefusedFile = (path: string) =>
  REFUSED_FILE_NAMES.other.test(path) ||
  (REFUSED_FILE_NAMES.env.test(path) && !REFUSED_FILE_NAMES.code.test(path));

/**
 * Whether the file tools refuse the file or ask a person about it, for its
 * name or a folder's on the way to it: what reads a file for the agent with
 * nobody asked leaves it out.
 */
export const isHeldFile = (path: string) =>
  path
    .split("/")
    .map((_, at, parts) => parts.slice(0, at + 1).join("/"))
    .some((part) => isRefusedFile(part) || REFUSED_FILE_NAMES.asked.test(part));

/** What the names may take of the answer: so many, each cut at its start. */
const NAMES_TOLD = 5;
const NAME_TOLD_CHARS = 120;

/**
 * The file names a refused call was refused for. The engine's own words name
 * no file, or only the whole command.
 */
export function refusedFileNames(call: {
  tool_input: unknown;
  tool_response?: unknown;
}): string[] {
  if (!refusedByRule(call.tool_response)) return [];
  const { command, file_path: path } = (call.tool_input ?? {}) as Record<
    string,
    unknown
  >;
  const words =
    typeof path === "string"
      ? [path]
      : typeof command === "string"
        ? command.replace(/["'\\]/g, "").split(/[\s=:;|&<>(){}`,]+/)
        : [];
  return [
    ...new Set(
      words
        .filter(isRefusedFile)
        .map((word) => word.slice(word.lastIndexOf("/") + 1))
        .map((name) =>
          name.length > NAME_TOLD_CHARS
            ? `…${name.slice(-NAME_TOLD_CHARS)}`
            : name,
        ),
    ),
  ].slice(0, NAMES_TOLD);
}

/**
 * The rules for a session, whatever its tool surface. They are written for
 * every tool and widen nothing: a tool the release's tool list or the rules deny
 * is out of the model's list, and a deny beats an allow in every layer.
 */
export function workspaceRules(
  cwd: string,
  mode: { auto: boolean } = { auto: false },
): WorkspaceRules {
  const allow: string[] = [];
  const ask: string[] = [];
  const deny: string[] = [];
  // The engine applies an Edit rule to every file-writing tool.
  const roots = workspaceRoots(cwd);
  if (roots.length > 0) {
    ask.push(...(mode.auto ? ENV_EDIT_ASKS_IN_AUTO : []), ...ENV_FILE_ASKS);
    deny.push(...secretFileRefusals());
  }
  for (const root of roots) {
    allow.push(`Edit(/${root}/**)`);
    for (const path of policy.sensitiveEditPaths) {
      if (mode.auto && path === ENV_EDIT_PATH) continue;
      (refused.editPaths.includes(path) ? deny : ask).push(
        `Edit(/${root}/${path})`,
      );
    }
  }
  addBashRules(allow, ask, deny, mode.auto);
  return { allow, ask, deny };
}

function addBashRules(
  allow: string[],
  ask: string[],
  deny: string[],
  auto: boolean,
): void {
  for (const command of auto ? policy.autoShellAllow : allowedPrograms) {
    allow.push(`Bash(${command})`, `Bash(${command} *)`);
  }
  const groups = workspaceAskGroups();
  const bashDeny: string[] = [];
  const bashAsk: string[] = [];
  bashDeny.push(
    ...groups.gitShapes.filter((shape) => refused.gitShapes.includes(shape)),
  );
  splitSecretNamed(
    [
      ...groups.gitSecretNamed,
      ...groups.fsSecretNamed,
      ...groups.secretReads,
      ...groups.gitSecretReads,
    ],
    bashDeny,
    bashAsk,
    auto,
  );
  if (!auto) bashAsk.push(...judgedShellPatterns());
  if (WRAPPED_SHELLS === "refused") bashDeny.push(...policy.shellWrappers);
  deny.push(...bashDeny.map((pattern) => `Bash(${pattern})`));
  ask.push(...bashAsk.map((pattern) => `Bash(${pattern})`));
}
