/**
 * A name a repository gives (a path, a tool, a version, a skill), to stand in
 * a line of Werft's own: one line, with no character that shows as none, and
 * at most `longest` long. Only a plain space stays one. Any other blank is
 * seen to be there: made a space, it would part words nothing parted. What is
 * cut is its middle, as a path's end says the most.
 */
export function repositoryWord(text: string, longest: number): string {
  // A name can be as long as the file it is in.
  const some =
    text.length > 8 * longest
      ? `${text.slice(0, 4 * longest)} ${text.slice(-4 * longest)}`
      : text;
  const line = some
    .replace(/[\p{C}\s]+/gu, (blank) => (/^ +$/.test(blank) ? " " : "\ufffd"))
    .trim();
  if (line.length <= longest) return line;
  const end = Math.floor(longest / 2);
  // A letter of two units that was cut through is none.
  return `${line.slice(0, longest - end - 1)}…${line.slice(-end)}`.replace(
    /\p{Cs}/gu,
    "",
  );
}
