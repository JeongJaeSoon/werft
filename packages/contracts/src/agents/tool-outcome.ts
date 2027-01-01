/** Why a version a repository asks for could not be had. */
export const TOOL_UNAVAILABLE = [
  "no_such_version",
  // Younger than the installation lets new releases in.
  "too_new",
  // The agent may not download packages.
  "address_closed",
  "too_slow",
  // Its maker publishes neither a checksum nor a signature.
  "no_checksum",
  // Werft's own package check, such as for a malicious version.
  "refused",
  "failed",
] as const;
export type ToolUnavailable = (typeof TOOL_UNAVAILABLE)[number];

/** Why what a file says was not acted on. */
export const TOOL_SKIPPED = [
  // A file that is not in its own format; the tool is the file's name.
  "unreadable",
  // Reading the version would run a command of the repository.
  "runs_code",
  // A range, an alias such as `lts/*`, or a path.
  "not_a_version",
  "second_version",
  "not_listed",
] as const;
export type ToolSkipped = (typeof TOOL_SKIPPED)[number];

/**
 * What came of one version a repository's file asks for. The agent's note and
 * the conversation's notice both read this.
 */
export type ToolOutcome = {
  readonly tool: string;
  readonly file: string;
  readonly asked: string;
} & (
  | {
      readonly kind: "used";
      readonly version: string;
      readonly from: "image" | "installed";
    }
  /** The image's own version runs; null when the image has none. */
  | {
      readonly kind: "kept";
      readonly version: string | null;
      readonly because: ToolUnavailable;
    }
  | { readonly kind: "skipped"; readonly because: ToolSkipped }
);

/** The subtype of the system event that carries a session's outcomes. */
export const TOOL_VERSIONS_SUBTYPE = "tool_versions";

const isOutcome = (value: unknown): value is ToolOutcome => {
  if (typeof value !== "object" || value === null) return false;
  const { tool, file, asked, kind, version, because } = value as Record<
    string,
    unknown
  >;
  if (![tool, file, asked].every((text) => typeof text === "string")) {
    return false;
  }
  const knows = (reasons: readonly unknown[]) => reasons.includes(because);
  return kind === "used"
    ? typeof version === "string"
    : kind === "kept"
      ? (version === null || typeof version === "string") &&
        knows(TOOL_UNAVAILABLE)
      : kind === "skipped" && knows(TOOL_SKIPPED);
};

/** The outcomes of a `tool_versions` event; empty for any other data. */
export function toolOutcomesOf(
  data: Readonly<Record<string, unknown>>,
): readonly ToolOutcome[] {
  return data.subtype === TOOL_VERSIONS_SUBTYPE && Array.isArray(data.outcomes)
    ? data.outcomes.filter(isOutcome)
    : [];
}
