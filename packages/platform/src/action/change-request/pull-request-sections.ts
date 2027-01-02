import {
  BOLD_LEVEL,
  type MarkdownLine,
  markdownLines,
} from "./markdown-lines.ts";
import { closeOpenBlocks, holdsWholeElements } from "./pull-request-tail.ts";
import {
  type PreparedTemplate,
  SECTION_NAMES,
  type SectionBlocks,
  type SectionName,
  sectionOfHeading,
} from "./pull-request-template.ts";

/** A section: its heading or slot is the line `at`; its text, `first` to `end`. */
type Place = { name: SectionName; at: number; first: number; end: number };

/** What the platform writes a section under. */
export type SectionHeadings = {
  /** Its own headings, in every language. */
  own: ReadonlyMap<string, SectionName>;
  template: PreparedTemplate | null;
};

const SLOT = /^<!--\s*werft:slot\s+([a-z]+)\s*-->$/;

const slotOf = ({ comment, text }: MarkdownLine): string | undefined =>
  comment ? SLOT.exec(text.trim())?.[1] : undefined;
const keyOf = ({ level, title }: { level: number; title: string }) =>
  `${level} ${title}`;

const templateLinesOf = (template: PreparedTemplate | null) =>
  markdownLines(template?.rows.map((row) => row.text).join("\n") ?? "").lines;

/**
 * Where each section is: at its slot, or else under the heading the platform
 * or the repository's template gives it, in the very words. A heading a person
 * wrote is theirs, whatever words it holds.
 */
function placesOf(
  lines: readonly MarkdownLine[],
  { own, template }: SectionHeadings,
): Place[] {
  const named = new Map<string, SectionName | null>();
  for (const { heading } of templateLinesOf(template)) {
    if (heading && !named.has(keyOf(heading))) {
      named.set(keyOf(heading), sectionOfHeading(heading.title));
    }
  }
  // A section goes on to the next heading at its level or above it, or one
  // of the template's.
  const placeOf = (name: SectionName, at: number): Place => {
    const { level, lines: taken } = lines[at]?.heading ?? {
      level: BOLD_LEVEL,
      lines: 1,
    };
    const next = lines.findIndex(
      (line, i) =>
        i > at &&
        (slotOf(line) !== undefined ||
          (line.heading !== undefined &&
            (line.heading.level <= level || named.has(keyOf(line.heading))))),
    );
    return {
      name,
      at,
      first: at + taken,
      end: next === -1 ? lines.length : next,
    };
  };
  const found = new Map<SectionName, Place>();
  const claim = (
    nameOf: (line: MarkdownLine) => SectionName | null | undefined,
  ) => {
    lines.forEach((line, at) => {
      const name = nameOf(line);
      if (name != null && !found.has(name)) found.set(name, placeOf(name, at));
    });
  };
  claim((line) => SECTION_NAMES.find((name) => name === slotOf(line)));
  claim(({ heading }) =>
    heading?.level === 2 ? own.get(heading.title) : undefined,
  );
  claim(({ heading }) => heading && named.get(keyOf(heading)));
  return [...found.values()].sort((a, b) => a.at - b.at);
}

/**
 * Whether each of `names` that `body` has can be told from the text around it:
 * a fence or a comment that nothing closes, or an element that begins on one
 * side and ends on the other, leaves where it ends to a guess.
 */
export function sectionsEndSurely(
  body: string,
  names: readonly SectionName[],
  headings: SectionHeadings,
): boolean {
  const { lines, unclosed } = markdownLines(body);
  return placesOf(lines, headings)
    .filter(({ name }) => names.includes(name))
    .every(
      ({ at, end }) =>
        !(unclosed !== null && unclosed.at >= at && unclosed.at < end) &&
        !lines.slice(at, end).some(({ reopens }) => reopens) &&
        holdsWholeElements(lines.slice(at, end)),
    );
}

/**
 * `body` with the sections in `blocks` written anew and every other character
 * as it was. An empty block takes its section out. One the body does not have
 * goes after the section that comes before it in the platform's order. What a
 * repository's template has under a heading (its comments, its checklist)
 * stays there.
 */
export function withSections(
  body: string,
  blocks: SectionBlocks,
  titles: Record<SectionName, string>,
  headings: SectionHeadings,
): string {
  const templateLines = templateLinesOf(headings.template);
  const templatePlaces = placesOf(templateLines, headings);
  let text = body;
  for (const name of SECTION_NAMES) {
    const block = blocks[name];
    if (block === undefined) continue;
    const { lines } = markdownLines(text);
    const places = placesOf(lines, headings);
    const place = places.find((one) => one.name === name);
    const offset = (at: number) => lines[at]?.from ?? text.length;
    if (place === undefined) {
      if (block === "") continue;
      const order = SECTION_NAMES.indexOf(name);
      const before = places
        .filter((one) => SECTION_NAMES.indexOf(one.name) < order)
        .at(-1);
      // Not inside an element that stands around the section before it.
      const at =
        before && holdsWholeElements(lines.slice(0, before.end))
          ? offset(before.end)
          : text.length;
      const head = closeOpenBlocks(text.slice(0, at));
      const rest = text.slice(at);
      text = [head, `## ${titles[name]}\n${block}`, rest]
        .filter((part) => part !== "")
        .join("\n\n");
      continue;
    }
    const inTemplate = templatePlaces.find((one) => one.name === name);
    if (block === "" && inTemplate === undefined) {
      const rest = text.slice(offset(place.end));
      text = `${text.slice(0, offset(place.at))}${rest}`;
      if (rest === "") text = text.replace(/(?:\r?\n)+$/, "");
      continue;
    }
    let { first, end: last } = place;
    const trim = () => {
      while (last > first && lines[last - 1]?.blank) last -= 1;
    };
    trim();
    while (first < last && (lines[first]?.blank || lines[first]?.comment)) {
      first += 1;
    }
    if (inTemplate !== undefined) {
      const rows = templateLines
        .slice(inTemplate.first, inTemplate.end)
        .map((line) => line.text);
      while (rows.at(-1)?.trim() === "") rows.pop();
      while (last > first && rows.at(-1) === lines[last - 1]?.text) {
        rows.pop();
        last -= 1;
      }
      trim();
    }
    const opening = text.slice(0, offset(first));
    const after = text.slice(offset(last));
    const gap =
      after === "" ? "" : last > first || /^\r?\n/.test(after) ? "\n" : "\n\n";
    // A heading that ends the body may have no line break after it.
    text = `${opening}${opening.endsWith("\n") ? "" : "\n"}${block}${gap}${after}`;
  }
  return text;
}
