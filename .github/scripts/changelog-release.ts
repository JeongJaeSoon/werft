// The changelog fragments (changelog.d/*.md) and the `## vX.Y.Z` section of
// CHANGELOG.md a release pull request (release-pr.ts) collects them into.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { newestFirst } from "../../apps/docs/src/lib/upgrade-notes.ts";

/**
 * The kinds of change, each a section, in the order a version lists them. The
 * first two are what to act on before an upgrade, and either makes the release
 * raise its middle number.
 */
export const TO_DO = ["맞지 않는 변경", "운영자가 꼭 할 일"] as const;
export const SECTIONS = [...TO_DO, "보안", "그 밖"] as const;
export type Sections = Map<string, string[]>;
/** The section before the kinds. Its entries need one now. */
const KINDLESS = "운영자가 할 일";

export const FRAGMENT_DIR = "changelog.d";
const README = "README.md";
/** What a version without an entry says. */
const NO_ENTRY = "올릴 때 따로 할 일은 없다.";

const FENCE = /^(\s*)(`{3,}|~{3,})(.*)$/;
const MARKERS = /^\s*((>|[-*+]|\d+[.)])\s*)*/;

/**
 * A fragment is held to a narrower form than Markdown, so that what passes
 * renders the same once the fragments are joined and nothing in it reads as a
 * version heading: every line is an entry (`- ` at the start), a line indented
 * under one, or blank; fences sit inside an entry; and the constructs that can
 * reach past their own entry (raw HTML, reference definitions, escapes,
 * relative links, line separators) are refused.
 */
function checkFragmentLine(
  line: string,
  where: string,
  fence: { indent: string } | null,
  marker: RegExpExecArray | null,
): void {
  const fail = (why: string) => {
    throw new Error(`${where}: ${why}`);
  };
  if (/[\p{Zl}\p{Zp}]/u.test(line) || /\p{Cc}/u.test(line)) {
    fail("a control character (a tab too) or line separator");
  }
  // Only ASCII spaces indent, so a line Markdown reads as blank is blank here.
  if (/[^ ]/.test(/^\s*/.exec(line)?.[0] ?? "")) {
    fail("an indent other than spaces");
  }
  if (line.trim() === "" || line.startsWith("#")) return;
  if (fence !== null) {
    if (!line.startsWith(fence.indent))
      fail("a line inside a code fence is less indented than the fence");
    return;
  }
  if (!line.startsWith("- ") && !line.startsWith("  ")) {
    fail(
      'a line that is neither an entry ("- " at the start) nor indented under one',
    );
  }
  // Where an entry's text starts sets how its later lines nest: one space after
  // every list marker, and a fence opens on its own line two spaces in.
  if (/^ *([-*+]|\d+[.)])(\s{2,}|[^\S ])/.test(line)) {
    fail("more than one space after a list marker");
  }
  if (marker !== null && fence === null && marker[1] !== "  ") {
    fail("a code fence opens on its own line, two spaces under an entry");
  }
  if (/^\s*(([-*+]|\d+[.)]|>)\s*)+(`{3,}|~{3,})/.test(line)) {
    fail("a code fence opens on its own line, two spaces under an entry");
  }
  // A quote can hide what a line starts with (a setext underline, say).
  if (/^ *(([-*+]|\d+[.)]) )*>/.test(line)) fail("a block quote");
  // A heading inside an entry would take the anchor of a version section.
  if (
    /^#{1,6}( |$)/.test(line.replace(MARKERS, "")) ||
    /^ *(=+|-+) *$/.test(line)
  ) {
    fail("a heading inside an entry");
  }
  // "- - -" is a rule, not an entry, and ends the section's list.
  if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) fail("a thematic break");
  if (marker !== null) {
    if (!/^[A-Za-z0-9_+.-]*$/.test((marker[3] ?? "").trim()))
      fail("a fence info string other than one language name");
    return;
  }
  if (/\\[`[\]]/.test(line))
    fail("an escaped backtick or bracket; reword or put it in a code span");
  // A code span closes on its own line: one backtick each side, paired here,
  // so the checks below see what Markdown sees.
  if (/``/.test(line) || (line.match(/`/g)?.length ?? 0) % 2 === 1) {
    fail("a code span that is not one backtick each side on one line");
  }
  const prose = line.replace(/`[^`]*`/g, "");
  // Any tag, inline too, can close the joined list; an autolink is no tag.
  if (/<(?!https?:\/\/)[A-Za-z!/?]/.test(prose)) {
    fail("raw HTML; write it as Markdown");
  }
  // A reference definition, also one whose label runs on to the next line or
  // hides behind a code span.
  const content = prose.replace(MARKERS, "");
  const raw = line.replace(MARKERS, "");
  if (
    /^\[[^\]]*\]:/.test(raw) ||
    /^\[[^\]]*\]:/.test(content) ||
    ((raw.startsWith("[") || content.startsWith("[")) &&
      !content.includes("]("))
  ) {
    fail(
      "a reference definition or a bracket that starts a paragraph; write the link inline with an absolute URL",
    );
  }
  for (const link of prose.matchAll(/\]\(\s*<?([^)\s>]*)/g)) {
    const target = link[1] ?? "";
    if (!/^(https?:|mailto:|#)/.test(target)) {
      fail(`link "${target}" is relative; use an absolute URL`);
    }
  }
}

/** The `### <section>` bodies of a fragment, or of a version already collected. */
export function parseSections(
  text: string,
  where: string,
  fragment = true,
): Sections {
  if (text.includes("\r"))
    throw new Error(`${where}: CRLF line ending; use LF`);
  const sections: Sections = new Map();
  let current: string[] | null = null;
  let fence: { indent: string; char: string; length: number } | null = null;
  // A blank line inside a section would make the joined list loose, changing
  // how every other entry renders.
  let blank: number | null = null;
  text.split("\n").forEach((line, i) => {
    const at = `${where}:${i + 1}`;
    const marker = FENCE.exec(line);
    if (fragment) checkFragmentLine(line, at, fence, marker);
    // A fence closes with its opening line's indent and character and at least
    // its length; any other fence-like line inside it is refused, not guessed at.
    if (marker?.[1] !== undefined && marker[2] !== undefined) {
      const run = marker[2];
      if (fence === null) {
        fence = { indent: marker[1], char: run.charAt(0), length: run.length };
      } else if (
        marker[1] === fence.indent &&
        run.charAt(0) === fence.char &&
        run.length >= fence.length &&
        /^[ \t]*$/.test(marker[3] ?? "")
      ) {
        fence = null;
      } else {
        throw new Error(
          `${at}: a fence-like line inside a code fence; close the fence with its opening line's indent and marker`,
        );
      }
    }
    // A `#` line is refused inside a fence: release-auto.sh and
    // migration-safety.ts read `## vX.Y.Z` lines without seeing fences, and a
    // section heading there would split the fence.
    if (line.startsWith("#") && fence !== null) {
      throw new Error(`${at}: "${line}" inside a code fence`);
    }
    if (line.startsWith("#")) {
      const name = /^### (.+)$/.exec(line)?.[1];
      if (
        name === undefined ||
        !(SECTIONS as readonly string[]).includes(name)
      ) {
        const kindless =
          name === KINDLESS
            ? `: say which kind it is, "### ${TO_DO[1]}" when an operator has to act, "### 그 밖" when not`
            : "";
        throw new Error(
          `${at}: "${line}" is not one of ${SECTIONS.map((s) => `"### ${s}"`).join(", ")}${kindless}`,
        );
      }
      if (sections.has(name))
        throw new Error(`${at}: "### ${name}" appears twice`);
      current = [];
      blank = null;
      sections.set(name, current);
    } else if (current === null) {
      if (line.trim() !== "" && (fragment || line !== NO_ENTRY))
        throw new Error(`${at}: text before the first section heading`);
    } else {
      if (fragment && fence === null && line.trim() === "") {
        if (current.some((l) => l.trim() !== "")) blank ??= i;
      } else if (fragment && blank !== null) {
        throw new Error(
          `${where}:${blank + 1}: a blank line inside a section; entries follow each other without one`,
        );
      }
      current.push(line);
    }
  });
  if (fence) throw new Error(`${where}: a code fence is not closed`);
  for (const [name, lines] of sections) {
    while (lines.length > 0 && lines[0]?.trim() === "") lines.shift();
    while (lines.length > 0 && lines.at(-1)?.trim() === "") lines.pop();
    if (lines.length === 0)
      throw new Error(`${where}: "### ${name}" has no entries`);
    // Joined after another fragment, an indented first line would continue
    // that fragment's last entry.
    if (fragment && !lines[0]?.startsWith("- ")) {
      throw new Error(
        `${where}: "### ${name}" must start with an entry ("- ")`,
      );
    }
  }
  if (sections.size === 0 && fragment) throw new Error(`${where}: no section`);
  return sections;
}

/** The fragment files, newest name first (ticket numbers compare as numbers). */
export function fragmentNames(root: string): string[] {
  let names: string[];
  try {
    names = readdirSync(join(root, FRAGMENT_DIR));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return names
    .filter((name) => name !== README)
    .map((name) => {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.md$/.test(name)) {
        throw new Error(
          `${FRAGMENT_DIR}/${name}: a fragment is a .md file named after its ticket or PR`,
        );
      }
      return name;
    })
    .sort(newestFirst);
}

/** `## <version>` of CHANGELOG.md: the lines it takes and its sections. */
export function versionSection(changelog: string, version: string) {
  if (changelog.includes("\r"))
    throw new Error("CHANGELOG.md: CRLF line ending; use LF");
  const lines = changelog.split("\n");
  const start = lines.indexOf(`## ${version}`);
  if (start === -1) throw new Error(`CHANGELOG.md has no "## ${version}"`);
  const next = lines.findIndex((line, i) => i > start && /^## /.test(line));
  const end = next === -1 ? lines.length : next;
  const text = lines.slice(start + 1, end).join("\n");
  return {
    start,
    end,
    sections: () => parseSections(text, `CHANGELOG.md ${version}`, false),
  };
}

/** A section's lines, an entry with what is under it each. */
const splitEntries = (lines: string[]): string[] =>
  lines
    .join("\n")
    .split(/\n(?=- )/)
    .filter((entry) => entry !== "");

/**
 * The entries of all of them by kind, the first one's first. One that several
 * have comes once: a version may hold those of an unpublished one before it.
 */
export function joinSections(all: Sections[]): Sections {
  return new Map(
    SECTIONS.map((name): [string, string[]] => [
      name,
      [
        ...new Set(
          all.flatMap((sections) => splitEntries(sections.get(name) ?? [])),
        ),
      ].flatMap((entry) => entry.split("\n")),
    ]).filter(([, entries]) => entries.length > 0),
  );
}

export const sectionLines = (sections: Sections) =>
  sections.size === 0
    ? [NO_ENTRY, ""]
    : [...sections].flatMap(([name, entries]) => [
        `### ${name}`,
        "",
        ...entries,
        "",
      ]);

/**
 * CHANGELOG.md with `## <version>` on top, in place of the section of
 * `unreleased`, a version it lists that was never released.
 */
export function withVersion(
  changelog: string,
  version: string,
  sections: Sections,
  unreleased: string | undefined,
): string {
  const lines = changelog.split("\n");
  const { start, end } =
    unreleased === undefined
      ? { start: lines.findIndex((line) => /^## v\d/.test(line)), end: -1 }
      : versionSection(changelog, unreleased);
  if (start === -1) throw new Error("CHANGELOG.md lists no version");
  lines.splice(
    start,
    Math.max(end - start, 0),
    `## ${version}`,
    "",
    ...sectionLines(sections),
  );
  return lines.join("\n");
}
