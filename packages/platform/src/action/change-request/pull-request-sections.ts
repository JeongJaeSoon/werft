import { closeOpenBlocks } from "./pull-request-tail.ts";
import {
  type PreparedTemplate,
  SECTION_NAMES,
  type SectionBlocks,
  type SectionName,
  sectionOfHeading,
} from "./pull-request-template.ts";

type Line = {
  text: string;
  /** Where the line starts in the body, and where the next one does. */
  from: number;
  to: number;
  /** A heading's level and title; bold text on a line of its own is the lowest. */
  heading?: { level: number; title: string };
  slot?: string;
  /** Blank, or an HTML comment: what stands before a section's own text. */
  bare: boolean;
};

type Place = { name: SectionName; at: number; level: number };

const ATX = /^ {0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;
const BOLD = /^ {0,3}(?:\*\*|__)([^*_].*?)(?:\*\*|__)[ \t]*:?[ \t]*$/;
const SLOT = /^<!--\s*werft:slot\s+([a-z]+)\s*-->$/;
const BOLD_LEVEL = 7;

function linesOf(body: string): Line[] {
  const lines: Line[] = [];
  let fence: string | null = null;
  let inComment = false;
  for (let from = 0; from < body.length; ) {
    const newline = body.indexOf("\n", from);
    const to = newline === -1 ? body.length : newline + 1;
    const text = body.slice(from, to).replace(/\r?\n$/, "");
    const line: Line = { text, from, to, bare: false };
    lines.push(line);
    from = to;
    if (fence !== null) {
      const run = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(text)?.[1];
      if (run?.startsWith(fence)) fence = null;
      continue;
    }
    if (inComment || text.trimStart().startsWith("<!--")) {
      line.bare = true;
      const slot = inComment ? null : SLOT.exec(text.trim());
      if (slot?.[1] !== undefined) line.slot = slot[1];
      inComment = !text.includes("-->");
      continue;
    }
    fence = /^ {0,3}(`{3,}|~{3,})/.exec(text)?.[1] ?? null;
    if (fence !== null) continue;
    line.bare = text.trim() === "";
    const atx = ATX.exec(text);
    const title = atx?.[2] ?? BOLD.exec(text)?.[1];
    if (title !== undefined) {
      line.heading = { level: atx?.[1]?.length ?? BOLD_LEVEL, title };
    }
  }
  return lines;
}

/**
 * Where each section is. The platform's own headings count first, so a word
 * such as "Testing" in a heading inside another section does not stand for
 * that section; then whatever a template's headings name, or its slots.
 */
function placesOf(
  lines: readonly Line[],
  own: ReadonlyMap<string, SectionName>,
): Place[] {
  const found = new Map<SectionName, Place>();
  const claim = (name: SectionName | null | undefined, at: number) => {
    if (name == null || found.has(name)) return;
    const level = lines[at]?.heading?.level ?? BOLD_LEVEL;
    found.set(name, { name, at, level });
  };
  lines.forEach(({ slot }, at) => {
    claim(
      SECTION_NAMES.find((name) => name === slot),
      at,
    );
  });
  lines.forEach(({ heading }, at) => {
    if (heading?.level === 2) claim(own.get(heading.title), at);
  });
  const taken = [...found.values()];
  lines.forEach(({ heading }, at) => {
    if (heading === undefined) return;
    const inside = taken.some(
      (place) => place.at < at && at < endOf(lines, place),
    );
    if (!inside) claim(sectionOfHeading(heading.title), at);
  });
  return [...found.values()].sort((a, b) => a.at - b.at);
}

/** The line after a section: the next heading at its level or above it. */
function endOf(lines: readonly Line[], place: Place): number {
  const next = lines.findIndex(
    ({ slot, heading }, at) =>
      at > place.at &&
      (slot !== undefined ||
        (heading !== undefined && heading.level <= place.level)),
  );
  return next === -1 ? lines.length : next;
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
  headings: Record<SectionName, string>,
  own: ReadonlyMap<string, SectionName>,
  template: PreparedTemplate | null,
): string {
  const templateText = template?.rows.map((row) => row.text).join("\n") ?? "";
  const templateLines = linesOf(templateText);
  const templatePlaces = placesOf(templateLines, own);
  let text = body;
  for (const name of SECTION_NAMES) {
    const block = blocks[name];
    if (block === undefined) continue;
    const lines = linesOf(text);
    const places = placesOf(lines, own);
    const place = places.find((one) => one.name === name);
    const offset = (at: number) => lines[at]?.from ?? text.length;
    if (place === undefined) {
      if (block === "") continue;
      const order = SECTION_NAMES.indexOf(name);
      const before = places
        .filter((one) => SECTION_NAMES.indexOf(one.name) < order)
        .at(-1);
      const at = offset(before ? endOf(lines, before) : lines.length);
      const head = closeOpenBlocks(text.slice(0, at));
      const rest = text.slice(at);
      text = [head, `## ${headings[name]}\n${block}`, rest]
        .filter((part) => part !== "")
        .join("\n\n");
      continue;
    }
    const until = endOf(lines, place);
    const inTemplate = templatePlaces.find((one) => one.name === name);
    if (block === "" && inTemplate === undefined) {
      const rest = text.slice(offset(until));
      text = `${text.slice(0, offset(place.at))}${rest}`;
      if (rest === "") text = text.replace(/(?:\r?\n)+$/, "");
      continue;
    }
    let first = place.at + 1;
    let last = until;
    while (last > first && lines[last - 1]?.text.trim() === "") last -= 1;
    while (first < last && lines[first]?.bare) first += 1;
    if (inTemplate !== undefined) {
      const rows = templateLines
        .slice(inTemplate.at + 1, endOf(templateLines, inTemplate))
        .map((line) => line.text);
      while (rows.at(-1)?.trim() === "") rows.pop();
      while (last > first && rows.at(-1) === lines[last - 1]?.text) {
        rows.pop();
        last -= 1;
      }
      while (last > first && lines[last - 1]?.text.trim() === "") last -= 1;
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
