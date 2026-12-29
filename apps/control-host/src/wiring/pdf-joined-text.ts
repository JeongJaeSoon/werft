/** A piece of a page's text, drawn at once, and where it is. */
export type PlacedText = {
  str: string;
  /** From its own space to the page's: its last two are where it starts. */
  transform: readonly number[];
  width: number;
  height: number;
  vertical: boolean;
};

/**
 * In the order they are drawn. A marked part goes from what it starts with to
 * its `end`, and may have others inside; `actualText` is what it says instead
 * of what is drawn, if it does.
 */
export type PagePiece = PlacedText | { actualText: string | null } | "end";

type Placed = {
  str: string;
  /** Along the way it is written, and across it. */
  from: number;
  to: number;
  across: number;
  size: number;
  angle: number;
};

const cleaned = (text: string) =>
  text
    // biome-ignore lint/suspicious/noControlCharactersInRegex: some PDFs have one for a space.
    .replace(/[\0-\x1f\x7f]/g, " ")
    // The parts of Chinese characters some have for the characters.
    .replace(/[\u2e80-\u2fd5\uf900-\ufaff]/g, (part) => part.normalize("NFKC"));

function placed(piece: PlacedText): Placed {
  const [a = 0, b = 0, c = 0, d = 0, x = 0, y = 0] = piece.transform;
  // Vertical text goes down its own page.
  const angle = piece.vertical ? Math.atan2(-d, -c) : Math.atan2(b, a);
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const from = x * cos + y * sin;
  return {
    str: cleaned(piece.str),
    from,
    to: from + (piece.vertical ? piece.height : piece.width),
    across: y * cos - x * sin,
    size: Math.hypot(c, d) || 1,
    angle,
  };
}

/** Each marked part that says its own text as one piece of that text. */
function withActualTexts(pieces: readonly PagePiece[]): Placed[] {
  const shown: Placed[] = [];
  /** How deep in a part that says its text; 0 outside of any. */
  let depth = 0;
  let said = "";
  let first: Placed | undefined;
  let last: Placed | undefined;
  for (const piece of pieces) {
    if (piece === "end") {
      if (depth === 0) continue;
      depth -= 1;
      if (depth > 0) continue;
      const at = first ?? shown.at(-1);
      shown.push({
        ...(at ?? { across: 0, size: 1, angle: 0 }),
        from: first?.from ?? at?.to ?? 0,
        to: last?.to ?? at?.to ?? 0,
        str: cleaned(said),
      });
    } else if ("str" in piece) {
      const drawn = placed(piece);
      if (depth === 0) shown.push(drawn);
      // The library puts the space before the part inside it.
      else if (piece.str !== " ") {
        first ??= drawn;
        last = drawn;
      }
    } else if (depth > 0) depth += 1;
    else if (piece.actualText !== null) {
      depth = 1;
      said = piece.actualText;
      first = undefined;
      last = undefined;
    }
  }
  return shown;
}

const sameLine = (a: Placed, b: Placed) =>
  Math.abs(a.angle - b.angle) < 0.01 &&
  Math.abs(a.across - b.across) < 0.3 * Math.min(a.size, b.size);

function joined(pieces: readonly Placed[]): string {
  let text = "";
  let before: Placed | undefined;
  for (const piece of pieces) {
    if (before !== undefined) {
      const gap = (piece.from - before.to) / Math.min(before.size, piece.size);
      if (!sameLine(before, piece)) text += "\n";
      else if (Math.abs(gap) > 0.1) text += " ";
    }
    text += piece.str;
    before = piece;
  }
  return text;
}

function inLines(pieces: readonly Placed[]): string {
  const lines: Placed[][] = [];
  for (const piece of [...pieces].sort(
    (a, b) => a.angle - b.angle || b.across - a.across,
  )) {
    const line = lines.at(-1);
    if (line?.[0] !== undefined && sameLine(line[0], piece)) line.push(piece);
    else lines.push([piece]);
  }
  return lines
    .map((line) => joined(line.sort((a, b) => a.from - b.from)))
    .join("\n");
}

/**
 * The text of a page, in every way it may be read: as it was drawn and as it
 * stands on its lines, since a word's parts may be drawn far apart, and with
 * and without what its marked parts say of themselves. Pieces that touch are
 * one word, whatever they are drawn in.
 */
export function joinedText(pieces: readonly PagePiece[]): string {
  const drawn = pieces.flatMap((piece) =>
    typeof piece === "object" && "str" in piece ? [placed(piece)] : [],
  );
  const said = withActualTexts(pieces);
  return [
    ...new Set([joined(said), inLines(said), joined(drawn), inLines(drawn)]),
  ].join("\n");
}
