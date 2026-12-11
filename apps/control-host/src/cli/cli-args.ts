import { type ParseArgsOptionsConfig, parseArgs } from "node:util";

// The commands' one argument reader. Each command keeps its own usage, words
// and exit codes: cli-usage.test.ts holds them byte for byte.

/** The refusal of the commands that neither quote the parser nor tell its cases apart. */
export const UNREADABLE_ARGS =
  "unknown option or argument, or an option without its value";

/** `message` above the usage, or the usage alone. */
export function withUsage(usage: string, message?: string): string {
  return message ? `${message}\n${usage}` : usage;
}

/**
 * The parser quotes what was typed, which may be a pasted token, so only its
 * error code is turned into words.
 */
export function unreadableByCode(error: unknown): string {
  return (error as { code?: unknown }).code ===
    "ERR_PARSE_ARGS_INVALID_OPTION_VALUE"
    ? "an option is missing its value"
    : "unknown option or argument";
}

/**
 * `argv` read strictly: an unknown option, an option without its value, or a
 * positional where none is taken is thrown as `refuse(error)`.
 */
export function readArgs<const O extends ParseArgsOptionsConfig>(
  argv: readonly string[],
  options: O,
  refuse: (error: unknown) => Error,
  { positionals = true }: { positionals?: boolean } = {},
) {
  try {
    return parseArgs({
      args: [...argv],
      options,
      allowPositionals: positionals,
      strict: true,
    });
  } catch (error) {
    throw refuse(error);
  }
}
