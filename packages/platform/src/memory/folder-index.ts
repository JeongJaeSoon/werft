import {
  MEMORY_INDEX_FILE,
  MEMORY_INDEX_LOADED_MAX_LENGTH,
  MEMORY_INDEX_LOADED_MAX_LINES,
  memoryShownPath,
} from "@werft-ai/contracts";
import type { MemoryFolderDirectory } from "./ports/memory-folders.ts";

type IndexedFolder = {
  directory: MemoryFolderDirectory;
  files: readonly { path: string; body: string }[];
};

/** What the agent calls each folder when it says where it wrote something. */
const FOLDER_NAMES: Record<MemoryFolderDirectory, string> = {
  everyone: "the memory shared with everyone",
  team: "the team's memory",
  me: "the memory used only in this person's own conversations with you",
  channel: "this channel's memory",
};

const FIELD_MAX_LENGTH = 150;

const FRONT_MATTER_FIELDS = {
  name: /^name:[ \t]*(.+?)[ \t]*$/m,
  description: /^description:[ \t]*(.+?)[ \t]*$/m,
};

/** A field of a memory file's front matter, on one line; null for none. */
export function memoryFrontMatter(
  body: string,
  field: keyof typeof FRONT_MATTER_FIELDS,
): string | null {
  const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(body)?.[1];
  const found = front && FRONT_MATTER_FIELDS[field].exec(front)?.[1];
  if (!found) return null;
  const points = [...memoryShownPath(found.replace(/^(["'])(.*)\1$/, "$2"))];
  return points.length > FIELD_MAX_LENGTH
    ? `${points.slice(0, FIELD_MAX_LENGTH).join("")}...`
    : points.join("");
}

const lengthOf = (lines: readonly string[]) =>
  lines.reduce((sum, line) => sum + line.length + 1, 0);

/**
 * The index the engine starts with: every file of the folders a turn is
 * handed, by path and description, and of no other. `folders` are widest
 * first, so the last is the one the readers' own memories go to, and is
 * listed first. It stays within what the engine loads: files past that are
 * counted, by folder.
 */
export function memoryIndexOf(folders: readonly IndexedFolder[]): string {
  const own = folders.at(-1);
  if (own === undefined) return "";
  const head = [
    "# Memory",
    "",
    `The server writes this list. Do not change ${MEMORY_INDEX_FILE}: it is written again, and a new file is listed by itself. Give each memory file a \`description\` in its front matter, which is what stands here.`,
    `When a turn lets you write memory, write only under \`${own.directory}/\`, never at the top or in another folder. Say that you saved something only after the file is written. To the person, call that folder ${FOLDER_NAMES[own.directory]}, never by its path, and name no folder that is not listed here. When an earlier part of this conversation shows memory files that are not listed here, say neither their names nor what they are about.`,
  ];
  const parts = [...folders].reverse().map(({ directory, files }) => ({
    title: ["", `## ${directory}/: ${FOLDER_NAMES[directory]}`],
    more: (count: number) =>
      `- and ${count} more: list \`${directory}/\` to see them`,
    entries: files.map(({ path, body }) => {
      const description = memoryFrontMatter(body, "description");
      const shown = `- ${directory}/${memoryShownPath(path)}`;
      return description === null ? shown : `${shown}: ${description}`;
    }),
  }));
  // Each folder's title and count stand whatever is left out of it.
  let lines =
    MEMORY_INDEX_LOADED_MAX_LINES -
    head.length -
    parts.reduce((sum, { title }) => sum + title.length + 1, 0);
  let length =
    MEMORY_INDEX_LOADED_MAX_LENGTH -
    lengthOf(head) -
    lengthOf(
      parts.flatMap(({ title, more, entries }) => [
        ...title,
        more(entries.length),
      ]),
    );
  const listed = parts.flatMap(({ title, more, entries }) => {
    let kept = 0;
    for (const entry of entries) {
      if (lines < 1 || length < entry.length + 1) break;
      lines -= 1;
      length -= entry.length + 1;
      kept += 1;
    }
    const left = entries.length - kept;
    return [
      ...title,
      ...(entries.length === 0 ? ["(empty)"] : entries.slice(0, kept)),
      ...(left > 0 ? [more(left)] : []),
    ];
  });
  return `${[...head, ...listed].join("\n")}\n`;
}
