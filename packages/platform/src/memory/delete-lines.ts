const FRONT_MATTER = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;
/** Whether a file's text starts with its name and description. */
export const hasFrontMatter = (body: string) => FRONT_MATTER.test(body);
/** How many lines of a file's text are its name and description. */
export const frontMatterLines = (body: string): number => {
  const head = FRONT_MATTER.exec(body)?.[0] ?? "";
  return head === "" ? 0 : head.replace(/\n$/, "").split("\n").length;
};

const TABLE_ROW = /^\s*\|/;
const TABLE_RULE = /^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/;
const FENCE = /^\s*(?:```|~~~)/;
const NUMBERED = /^(\s*)(\d+)([.)]\s)/;

/**
 * `body` without the lines numbered in `lines`, counted from 1, and in how
 * many separate places they were; null when one is not a line of the text
 * below its front matter. A table left with no row loses its head too, and a
 * numbered list a line was taken from is counted again from its first number.
 * `body` is null in the answer when nothing was left below the front matter.
 */
export function deleteMemoryLines(
  body: string,
  lines: readonly number[],
): { body: string | null; parts: number } | null {
  const above = frontMatterLines(body);
  const all = body.replace(/\n$/, "").split("\n");
  const gone = new Set(lines.map((line) => line - 1));
  for (const at of gone) if (at < above || at >= all.length) return null;
  const parts = [...gone].filter((at) => !gone.has(at - 1)).length;

  for (let at = above; at < all.length; at++) {
    if (!TABLE_RULE.test(all[at] as string) || at === above) continue;
    let end = at + 1;
    while (end < all.length && TABLE_ROW.test(all[end] as string)) end += 1;
    let left = false;
    for (let row = at + 1; row < end; row++) left ||= !gone.has(row);
    if (!left && end > at + 1) {
      gone.add(at - 1);
      gone.add(at);
    }
  }

  const kept: string[] = all.slice(0, above);
  // The next number of the list being counted again, by how far it is indented.
  const lists = new Map<string, number>();
  let cut = false;
  let code = false;
  for (let at = above; at < all.length; at++) {
    const line = all[at] as string;
    if (FENCE.test(line)) code = !code;
    const item = code ? null : NUMBERED.exec(line);
    if (item === null && line.trim() !== "" && !/^\s/.test(line)) {
      lists.clear();
      cut = false;
    }
    if (item === null) {
      if (!gone.has(at)) kept.push(line);
      continue;
    }
    const [marker, indent = "", number, after] = item;
    for (const deeper of lists.keys()) {
      if (deeper.length > indent.length) lists.delete(deeper);
    }
    const next = lists.get(indent) ?? Number(number);
    if (gone.has(at)) {
      cut = true;
      lists.set(indent, next);
      continue;
    }
    lists.set(indent, next + 1);
    kept.push(
      cut ? `${indent}${next}${after}${line.slice(marker.length)}` : line,
    );
  }
  const left = kept.slice(above).some((line) => line.trim() !== "");
  return { body: left ? `${kept.join("\n")}\n` : null, parts };
}
