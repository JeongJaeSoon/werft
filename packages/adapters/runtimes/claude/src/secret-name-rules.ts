import {
  heldEnvWords,
  refusedReadNames,
  WORKSPACE_POLICY,
} from "@werft-ai/runtime-core";

/**
 * The engine's shell rules on a secret's name. The engine reads a pattern as
 * text (`*` is any run of characters, blanks too), over each command of a line
 * and, where the shell completes the line, over the line as it was written.
 * A rule has no "or" and no "but not", so each is a place in a line and a name.
 *
 * The rules have a size to keep to (`RULES_SIZE`), so a name that rarely stands
 * in a line is held whatever the command, and only a common one by the commands
 * that open or copy it.
 */

const policy = WORKSPACE_POLICY;
const { envFile, envSecretNames } = policy.refused;
const { clusterLetters, extensions, gitReaders, openers, readers } =
  policy.secretRead;
const { ends, expansions, joiners, starts } = policy.autoEnvFiles;

/** The readers whose operand may be a text or a script. */
const texts = readers.filter((command) => !openers.includes(command));

const each = (places: string[], names: string[]) =>
  places.flatMap((place) => names.map((name) => `${place}${name}`));
/** A name ends the command, or a blank does: the engine unquotes a word. */
const ended = (names: string[]) => names.flatMap((name) => [name, `${name} *`]);

/** A line up to a name, where every operand is a file. */
const FILE_LINES = [...openers, ...policy.fs.askWhenSecretNamed].map(
  (command) => `${command} *`,
);
const GIT_FILE_LINES = policy.git.askWhenSecretNamed.map((command) =>
  command.replace("git ", "git *").concat(" *"),
);
const TEXT_LINES = [...texts, "git"].map((command) => `${command} *`);
const LINES = [...FILE_LINES, ...TEXT_LINES];
/** Of the git readers, the one that takes no text to look for. */
const CAT_FILE = "cat-file";
const gitRead = (verb: string) => `git *${verb}*`;
const READS = [
  ...readers.map((command) => `${command}*`),
  ...gitReaders.map(gitRead),
];
const TEXT_READS = [
  ...texts.map((command) => `${command}*`),
  ...gitReaders.filter((verb) => verb !== CAT_FILE).map(gitRead),
];
/** The same, a rare place being held whatever `git` does. */
const TEXT_COMMANDS = [...texts.map((command) => `${command}*`), "git *"];
/** `sed` opens a file right after `r` and `R` too; this one is held whatever the command. */
const AFTER_CAPITAL_R = "*R";
/** A name written onto an option (`grep -nf.env`), whatever the command. */
const ON_AN_OPTION = ["", ...clusterLetters].map((letter) => `*-${letter}f`);

const ENV_REFUSALS = each(
  [
    ...FILE_LINES,
    ...GIT_FILE_LINES,
    gitRead(CAT_FILE),
    ...each(TEXT_READS, [" ", "/", "=", "r"]),
    ...each(TEXT_COMMANDS, [":"]),
    AFTER_CAPITAL_R,
    `${gitRead("show")}HEAD:*`,
    ...ON_AN_OPTION,
  ],
  ended([envFile, ...envSecretNames]),
);

const OTHER_NAMES = refusedReadNames().filter(
  (name) => !name.startsWith(envFile) && !name.startsWith("*"),
);
const DOTTED = OTHER_NAMES.filter((name) => name.startsWith("."));
/** Names that may end a longer word, which is another file. */
const WORDS = OTHER_NAMES.filter((name) => !name.startsWith("."));
/** Right after what the shell completes. */
const COMPLETED = ["{", "{*,", "}", ")"];
const MAYBE_TEXT = ["`", "\\*"];
const READ_LINES = [...readers, "git"].map((command) => `${command} *`);

const OTHER_REFUSALS = [
  ...each(READS, DOTTED),
  ...each(
    [...COMPLETED, ...MAYBE_TEXT, "$*"].map((mark) => `git *${mark}`),
    DOTTED,
  ),
  ...each(
    [
      ...openers.map((command) => `${command} *`),
      gitRead(CAT_FILE),
      ...each(TEXT_READS, [" ", "/"]),
      ...each(TEXT_COMMANDS, ["=", ":", "r", "f"]),
      AFTER_CAPITAL_R,
      ...COMPLETED.map((mark) => `*${mark}`),
      ...each(TEXT_LINES, [...MAYBE_TEXT, '"', "'"]),
    ],
    WORDS,
  ),
  ...each(
    [
      ...policy.fs.askWhenSecretNamed.map((command) => `${command} *`),
      ...GIT_FILE_LINES,
    ],
    policy.secretNameParts
      .filter((part) => part !== envFile)
      .map((part) => `${part}*`),
  ),
  ...extensions.flatMap((extension) => [
    ...each(
      READS,
      ["", " *", '"*', "'*"].map((end) => `${extension}${end}`),
    ),
    // What the shell completes after or around it. `\.key$` in a search is
    // none.
    ...["{", "${", "$("].map((mark) => `*${extension}${mark}*`),
    ...each(READ_LINES, [
      `${extension}\\**`,
      `{*${extension},*`,
      `{*,*${extension}}*`,
      `$(*${extension})*`,
      `\`*${extension}\`*`,
    ]),
  ]),
];

export const SECRET_NAME_REFUSALS = [
  ...new Set([...ENV_REFUSALS, ...OTHER_REFUSALS]),
];

/** The words of `autoEnvFiles.ends`, and its ends that are no word (`~`). */
const OTHER_ENV_WORDS = ends
  .filter((end) => end.startsWith("."))
  .map((end) => end.slice(1));
export const OTHER_ENV_ENDS = ends.filter((end) => !end.startsWith("."));
export const ENV_WORDS = [...heldEnvWords(), ...OTHER_ENV_WORDS];
const capitalized = (word: string) =>
  `${word.charAt(0).toUpperCase()}${word.slice(1)}`;

/** An env name written out that asks by its last word, so no sample does. */
const WRITTEN_ENV_ASKS = [
  ...each(LINES, [
    ...starts.map((start) => `${start}*`),
    ...ended([
      ...OTHER_ENV_WORDS.map((word) => `${envFile}.${word}`),
      ...OTHER_ENV_ENDS.map((end) => `${envFile}.*${end}`),
    ]),
  ]),
  // Where every operand is a file these are refused.
  ...each(
    TEXT_LINES,
    ended(heldEnvWords().map((word) => `${envFile}.${word}`)),
  ),
  // A shell rule minds case, so capitals are spelled out.
  ...ended(
    ENV_WORDS.flatMap((word) => [
      ...joiners.map((joiner) => `*${envFile}.*${joiner}${word}`),
      `*${envFile}.*${capitalized(word)}`,
      // `process.env.CI` is code.
      ...[" ", "/", ":", "="].map(
        (start) => `*${start}${envFile}.*${word.toUpperCase()}`,
      ),
    ]),
  ),
  ...each(ON_AN_OPTION, [`${envFile}*`]),
];

/**
 * An env name the shell completes, whichever it is. Where an operand may be a
 * text, what the shell reads elsewhere in the line (`sed 's/a$/b/' <name>`)
 * leaves the name as it is written.
 */
const COMPLETED_ENV_ASKS = [
  ...expansions.flatMap((mark) => [
    ...FILE_LINES.map((line) => `${line}${mark}*${envFile}*`),
    // `.env` itself, which no word ends.
    ...each(
      [" ", "/", "r"].map((before) => `git *${mark}*${before}`),
      ended([envFile]),
    ),
    ...each(
      [
        ...FILE_LINES,
        "git *add *",
        ...each(TEXT_COMMANDS, [" ", "/", "=", ":", '"', "'", "r"]),
        AFTER_CAPITAL_R,
      ],
      [`${envFile}*${mark}*`],
    ),
  ]),
  ...each(TEXT_LINES, [
    ...["\\*", "?", "]", "}", ")", "`"].flatMap((mark) => [
      `${mark}${envFile}*`,
      `${mark}/${envFile}*`,
    ]),
    `{*${envFile}*}*`,
    `$(*${envFile}*)*`,
    `\`*${envFile}*\`*`,
    `$'*${envFile}*`,
  ]),
];

/**
 * The lines on an env name that a person is asked about, but for the refused
 * ones, which the engine reads first. Outside auto every name that starts as
 * one asks; `wide` is those patterns.
 */
export function secretNameAsks(wide: string[], auto: boolean): string[] {
  return [
    ...new Set([...(auto ? WRITTEN_ENV_ASKS : wide), ...COMPLETED_ENV_ASKS]),
  ];
}
