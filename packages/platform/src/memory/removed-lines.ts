const LIST_MARK = /^(?:[-*+]|\d+[.)])\s+/;
const SAYS_SOMETHING = /[\p{L}\p{N}]/u;

/**
 * What a line says, however it is indented and whatever marks it in a list;
 * null for one that says nothing, a rule or the end of a code block.
 */
export function memoryLineText(line: string): string | null {
  const text = line.trim().replace(LIST_MARK, "");
  return SAYS_SOMETHING.test(text) ? text : null;
}

export const memoryLineTexts = (body: string): Set<string> =>
  new Set(body.split("\n").flatMap((line) => memoryLineText(line) ?? []));

/** The numbers in `after` of the lines numbered `lines` in `before`. */
export function memoryLinesIn(
  after: string,
  before: string,
  lines: readonly number[],
): number[] {
  const numbered = before.split("\n");
  const said = new Set(
    lines.map((line) => memoryLineText(numbered[line - 1] ?? "")),
  );
  return after.split("\n").flatMap((line, at) => {
    const text = memoryLineText(line);
    return text !== null && said.has(text) ? [at + 1] : [];
  });
}

/**
 * A session's copy of a file a person has deleted lines from since: without
 * the lines `isRemoved` says are deleted, and with those `current` still has
 * as they stand there, so that the two line up and only what the session wrote
 * itself is new.
 */
export function withoutRemovedLines(input: {
  mine: string;
  current: string;
  isRemoved: (text: string) => boolean;
}): string {
  const standing = new Map<string, string>();
  for (const line of input.current.split("\n")) {
    const text = memoryLineText(line);
    if (text !== null && !standing.has(text)) standing.set(text, line);
  }
  return input.mine
    .split("\n")
    .flatMap((line) => {
      const text = memoryLineText(line);
      if (text === null) return [line];
      const there = standing.get(text);
      if (there !== undefined) return [there];
      return input.isRemoved(text) ? [] : [line];
    })
    .join("\n");
}
