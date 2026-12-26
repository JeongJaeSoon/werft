import { realpathSync } from "node:fs";
import {
  heldEnvWords,
  refusedReadNames,
  WORKSPACE_POLICY,
  workspaceAskGroups,
} from "@werft-ai/runtime-core";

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

function tryRealpath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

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
/** A shell line up to the name it reads, copies or commits. */
const ENV_LINES_IN_AUTO = [
  ...[...policy.secretRead.readers, ...policy.fs.askWhenSecretNamed].map(
    (command) => `${command} *`,
  ),
  "git *",
];
/** A refused name's word at the end of a longer name, joined to the rest. */
const heldEnds = (word: string) =>
  envFiles.joiners.map((joiner) => `${refused.envFile}*${joiner}${word}`);
/** The other ends that ask: one list for a shell line and the Read tool. */
const OTHER_ENDS = envFiles.ends.map((end) => `${refused.envFile}*${end}`);
/**
 * What auto asks of a name written out: one rule for a line and a name, not
 * one for each way a name may start, so that all the rules together stay
 * within a set size (`judged-groups.integration.test.ts` holds it).
 */
const ENV_NAME_ASKS_IN_AUTO = [
  ...envFiles.starts.map((start) => `${start}*`),
  ...[
    ...heldEnvWords().flatMap((word) => [
      ...heldEnds(word),
      ...heldEnds(`${word.charAt(0).toUpperCase()}${word.slice(1)}`),
      `${refused.envFile}.*${word.toUpperCase()}`,
    ]),
    ...OTHER_ENDS,
  ].flatMap((name) => [name, ...NAME_ENDS.map((after) => `${name}${after}*`)]),
].flatMap((name) => ENV_LINES_IN_AUTO.map((line) => `${line}${name}`));

const GIT_READ = new RegExp(
  `^git \\*(?:${policy.secretRead.gitReaders.join("|")})\\*+`,
);

/** A name written onto an option (`-nf.env`). */
const ON_AN_OPTION = /-\w*f$/;

/**
 * A pattern that asks outside auto, kept in auto for the lines the shell
 * completes: with an expansion where any of its stars stands, so whether it
 * comes before the name or after. The git readers share one rule, and a name
 * on an option, which no sample is, asks as it stands.
 */
function expansionAsks(pattern: string): string[] {
  const shared = pattern.replace(GIT_READ, "git *");
  if (ON_AN_OPTION.test(shared.slice(0, -ENV_NAME.length))) return [shared];
  const parts = shared.split("*");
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
  const named = patterns.filter((pattern) => pattern.includes(ENV_NAME));
  deny.push(
    ...patterns.filter((pattern) => !pattern.includes(ENV_NAME)),
    ...named.flatMap((pattern) =>
      ENV_REFUSED.map((name) => pattern.replace(ENV_NAME, name)),
    ),
  );
  ask.push(
    ...(auto
      ? new Set([...ENV_NAME_ASKS_IN_AUTO, ...named.flatMap(expansionAsks)])
      : named),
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
 * The Read tool on a name that ends as one a shell line asks for. Relative to
 * the session's directory too, so that no rule repeats its path.
 */
const ENV_READ_ASKS = [...heldEnvWords().flatMap(heldEnds), ...OTHER_ENDS].map(
  (name) => `Read(**/${name})`,
);

/** The secrets the read patterns name, as paths under a root for `Read`. */
function secretReadPaths(root: string): string[] {
  return refusedReadNames().map((name) => `Read(/${root}/**/${name})`);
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
    ask.push(...ENV_READ_ASKS, ...(mode.auto ? ENV_EDIT_ASKS_IN_AUTO : []));
  }
  for (const root of roots) {
    allow.push(`Edit(/${root}/**)`);
    for (const path of policy.sensitiveEditPaths) {
      if (mode.auto && path === ENV_EDIT_PATH) continue;
      (refused.editPaths.includes(path) ? deny : ask).push(
        `Edit(/${root}/${path})`,
      );
    }
    deny.push(...secretReadPaths(root));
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
