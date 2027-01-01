import type {
  ToolOutcome,
  ToolSkipped,
  ToolUnavailable,
} from "@werft-ai/contracts";

/** A folder's file that asks for another version than the one that runs. */
export type FolderAsks = {
  tool: string;
  file: string;
  asked: string;
  runs: string | null;
};

const UNAVAILABLE: Readonly<Record<ToolUnavailable, string>> = {
  no_such_version: "Werft knows no such version",
  too_new: "it came out too recently for this installation",
  address_closed: "this agent may not download packages",
  too_slow: "it did not arrive within a minute",
  no_checksum: "its maker publishes no checksum or signature for it",
  refused: "Werft's package check refused it",
  failed: "the download or the installation failed",
};
const SKIPPED: Readonly<Record<ToolSkipped, string>> = {
  unreadable: "the file is not in its own format",
  runs_code: "reading it would run a command",
  not_a_version: "it names no single version, such as 22 or 22.20.0",
  second_version: "only the first version of a line is used",
  not_listed: "it is not a tool Werft installs",
};

/**
 * What the agent is told of the versions its commands run with; null when
 * there is nothing it would not expect.
 */
export function outcomesNote(
  outcomes: readonly ToolOutcome[],
  folders: readonly FolderAsks[],
  changed: boolean,
): string | null {
  const lines = [
    ...outcomes.map((one) => {
      const name = [one.tool, one.asked].filter((word) => word !== "");
      const asked = `${name.join(" ")} (${one.file})`;
      if (one.kind === "used") return `- ${asked}: ${one.version} runs.`;
      if (one.kind === "skipped") {
        return `- ${asked}: not used, because ${SKIPPED[one.because]}.`;
      }
      const runs =
        one.version === null
          ? "There is none here."
          : `${one.version} runs instead.`;
      return `- ${asked}: not installed, because ${UNAVAILABLE[one.because]}. ${runs}`;
    }),
    ...folders.map(
      ({ tool, file, asked, runs }) =>
        `- ${tool} ${asked} (${file}): not used. One version runs in every folder, and that is ${runs ?? "none"}.`,
    ),
  ];
  if (lines.length === 0) {
    return changed
      ? "The repository checked out now asks for no other tool versions, so the image's own run."
      : null;
  }
  return [
    "Tool versions the repository's files ask for, and what your commands run with. When you check out a branch that asks for others, they change with the next message.",
    ...lines,
  ].join("\n");
}
