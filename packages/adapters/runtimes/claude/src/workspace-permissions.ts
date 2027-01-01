import {
  refusedReadNames,
  WORKSPACE_POLICY,
  workspaceAskGroups,
} from "@werft-ai/runtime-core";
import { sentSize } from "./auto-mode.ts";
import {
  ENV_WORDS,
  OTHER_ENV_ENDS,
  SECRET_NAME_REFUSALS,
  secretNameAsks,
} from "./secret-name-rules.ts";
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
 * no rule and no program has an allow, so the classifier decides it. File
 * writes have no such switch (an Edit rule cannot hand a path to the
 * classifier without dropping the workspace allow, which would also let a
 * shell redirect run unjudged), so every edit path the policy keeps stays an
 * `ask` or a `deny`; in auto a sample of the secret env file is taken out of
 * its ask and the workspace allow covers it. A compound command (`a && b`,
 * `a; b`, `a | b`, `$(b)`) is split by the engine and every part has to match
 * an allow rule; one part outside asks for the whole, and one part a deny rule
 * names refuses the whole. The engine resolves symlinks before it matches a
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

const envFiles = policy.autoEnvFiles;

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
// A hyphen between two others would be a range.
const ANY_JOINER = `[${envFiles.joiners.filter((joiner) => joiner !== "-").join("")}-]`;
const ASKED_FILE_NAMES = [
  ...envFiles.starts.map((start) => `${start.replace("/", "/*")}*`),
  ...[
    ...ENV_WORDS.map((word) => `${ANY_JOINER}${word}`),
    ...OTHER_ENV_ENDS,
  ].map((end) => `*${refused.envFile}*${end}`),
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
 * What the ask and deny rules, auto mode's own and what always goes beside
 * them may take, in bytes, of the request that carries them in auto. A session
 * whose rules take more runs no tool, so that none runs without them. The
 * engine sends 3,850 more, which are for what the git state and the calls
 * before grow by. Raising it is no way to fit another name.
 */
export const RULES_SIZE = 252_150;

/** What the engine writes around one rule there, rounded up. */
const AROUND_A_RULE = 34;
const AROUND_A_SHELL_REFUSAL = 28;
/**
 * And beside them all, with the git state and one call before as they are
 * where there is no repository. It holds however short the two folders are.
 */
const BESIDE_THE_RULES = 6_600;
/** How often it writes the session's two folders beside the rules given. */
const TIMES_THE_CWD = 14;
const TIMES_THE_CONFIG_DIR = 18;
/** And around each other folder it may read, which it writes once. */
const AROUND_A_FOLDER = 44;
/** A file rule is written a second time, as a root and a pattern. */
const AROUND_A_PATTERN = 25;

/**
 * The size of the rules as the engine sends them, never less than it: auto
 * mode's hold the name of each tool a rule allows.
 */
export function rulesSize(
  rules: { ask: string[]; deny: string[] },
  autoMode: object,
  folders: {
    cwd: string;
    claudeConfigDir: string;
    readableDirectories?: readonly string[];
  },
): number {
  const sizeOf = (list: string[], aroundShellRule: number) =>
    list.reduce(
      (size, rule) =>
        size +
        sentSize(rule) +
        1 +
        (isShellRule(rule)
          ? aroundShellRule
          : AROUND_A_RULE + Buffer.byteLength(rule) + AROUND_A_PATTERN),
      0,
    );
  return (
    BESIDE_THE_RULES +
    TIMES_THE_CWD * Buffer.byteLength(folders.cwd) +
    TIMES_THE_CONFIG_DIR * Buffer.byteLength(folders.claudeConfigDir) +
    (folders.readableDirectories ?? []).reduce(
      (size, folder) => size + AROUND_A_FOLDER + Buffer.byteLength(folder),
      0,
    ) +
    sentSize(autoMode) +
    sizeOf(rules.ask, AROUND_A_RULE) +
    sizeOf(rules.deny, AROUND_A_SHELL_REFUSAL)
  );
}

/**
 * Auto's shell refusals go to the engine as `disallowedTools`: the judge is
 * sent where each rule came from, and that origin is the shorter one.
 */
export const isShellRule = (rule: string) => rule.startsWith("Bash(");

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
            .map((part) => part.replace(/[.+?^${}()|\\]/g, "\\$&"))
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
  if (!auto) {
    for (const command of allowedPrograms) {
      allow.push(`Bash(${command})`, `Bash(${command} *)`);
    }
  }
  const groups = workspaceAskGroups();
  const wide = [
    ...groups.gitSecretNamed,
    ...groups.fsSecretNamed,
    ...groups.secretReads,
    ...groups.gitSecretReads,
  ].filter((pattern) => pattern.endsWith(`${refused.envFile}*`));
  const bashAsk = secretNameAsks(wide, auto);
  if (!auto) bashAsk.push(...judgedShellPatterns());
  const bashDeny = [...refused.gitShapes, ...SECRET_NAME_REFUSALS];
  if (WRAPPED_SHELLS === "refused") bashDeny.push(...policy.shellWrappers);
  deny.push(...bashDeny.map((pattern) => `Bash(${pattern})`));
  ask.push(...bashAsk.map((pattern) => `Bash(${pattern})`));
}
