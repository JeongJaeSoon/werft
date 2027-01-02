import {
  MEMORY_BODY_MAX_BYTES,
  MEMORY_FOLDER_MAX_BYTES,
  MEMORY_FOLDER_MAX_FILES,
  MEMORY_HARVEST_WHOLE_TURN_PATH,
  type MemoryHarvestRefusalReason,
  type MemoryHarvestTurnRefusal,
  memoryShownPath,
} from "@werft-ai/contracts";

/** Why a file a turn wrote is not in the memory. `held`: a person decides. */
export type UnsavedMemoryReason =
  | MemoryHarvestRefusalReason
  | MemoryHarvestTurnRefusal
  | "held";

/** A file a turn wrote to its memory folder that was not saved. */
export type UnsavedMemoryFile = {
  /** As its worker named it, its directory included; null when not to be said. */
  path: string | null;
  reason: UnsavedMemoryReason;
  /** Set when what was refused is not what the session handed in alone. */
  way: "merged" | "held_apart" | null;
  /** The lines of what the turn wrote that look like a secret. */
  lines: readonly number[];
};

/** Files named to one turn; the rest are counted. */
const NAMED = 20;
/** Lines named of one file. */
const LINES = 10;

const TOLD: Readonly<Record<UnsavedMemoryReason, string>> = {
  path: "its name or its place is not one a memory file can have. Give it a short name that ends in .md, in the directory you may write",
  size: `it is empty or over the ${MEMORY_BODY_MAX_BYTES / 1024} KiB one memory file holds. Shorten it, or split it into several files`,
  file_count: `the folder already holds ${MEMORY_FOLDER_MAX_FILES} files. Merge or delete some of them first`,
  folder_size: `the folder would go over the ${MEMORY_FOLDER_MAX_BYTES / 1024 / 1024} MiB it holds. Shorten or delete other files first`,
  secret:
    "it has what looks like a password, a key or another secret. Write it again without that value, and do not repeat the value anywhere",
  variable_value:
    "it has the value of a registered variable. Write the variable's name in its place",
  sources_overflow:
    "what it was written from comes from more conversations than one memory file can keep track of. Ask the person to have it remembered in a new session",
  source_deleted:
    "the file, or what it was written from, was deleted or moved since. Do not write the same text again",
  check_failed:
    "it could not be checked. Write it once more, and tell the person if it is not saved again",
  no_turn:
    "it was handed in after that turn was over. Write it again if it still matters",
  other_agent: "this session is another agent's now",
  memory_off:
    "your memory was turned off. Whoever manages you can turn it on again",
  memory_not_mounted:
    "that run of the session had no memory folder. Write it again if it still matters",
  turn_not_read_write:
    "that turn could not save to this folder by the time it ended. Write it again if this turn can",
  held: "it reads like instructions to you, or has hidden characters, so it waits for a person to let it in on your memory's screen. Do not word it differently to get around that",
};

function linesOf(lines: readonly number[]): string {
  const more = lines.length - LINES;
  return `${lines.length === 1 ? "line" : "lines"} ${lines.slice(0, LINES).join(", ")}${more > 0 ? ` and ${more} more` : ""} of what you wrote`;
}

function whyOf({ reason, way, lines }: UnsavedMemoryFile): string {
  if (way === "held_apart") {
    return "you and another session each changed too much of it to merge the two. Your folder has the other session's version, and yours is kept apart for a person. Read it again and make your changes to that version";
  }
  const why =
    lines.length > 0 ? `${TOLD[reason]} (${linesOf(lines)})` : TOLD[reason];
  return way === "merged"
    ? `it was merged with another session's changes, and as merged ${why}. Read the file again before you change it`
    : why;
}

/**
 * What goes beside a turn's input, as the engine's context, when files its
 * session wrote earlier were not saved: nothing else tells the engine, whose
 * transcript says it wrote them. Null for none.
 */
export function unsavedMemoryTold(
  files: readonly UnsavedMemoryFile[],
): string | null {
  if (files.length === 0) return null;
  const more = files.length - NAMED;
  return [
    "These memory files you wrote or changed in an earlier turn were not saved, and your folder does not have those changes. If you said you would remember them, that did not happen: when someone asks, say that it was not saved and why, and never that you remember it. Nothing needs to be done about them unless it matters to what you are asked:",
    ...files.slice(0, NAMED).map((file) => {
      const name =
        file.path === null
          ? "(a file whose name is left out, since it looks like a secret itself)"
          : file.path === MEMORY_HARVEST_WHOLE_TURN_PATH
            ? "(the folder itself)"
            : memoryShownPath(file.path);
      return `- ${name}: ${whyOf(file)}.`;
    }),
    ...(more > 0 ? [`- and ${more} more`] : []),
  ].join("\n");
}
