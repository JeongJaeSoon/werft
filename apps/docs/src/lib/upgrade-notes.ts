/**
 * What an operator does for the next release. Each pull request writes its own
 * notes (`upgrade.d/<ticket>/<page file>`) instead of editing the upgrade
 * pages. The site build shows them in the pages' `<NextRelease />` place, and
 * the release pull request writes them there (changelog-release.ts).
 * docs/ci/release-fragments.md says how to write one.
 */
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

export const NOTES_DIR = "apps/docs/content/upgrade.d";
const PAGES_DIR = "apps/docs/content/docs/run-server/self-hosting";
const MARKER = "<NextRelease />";
/** In a note, the release installations upgrade from: known only at release. */
const PREVIOUS = "vPREVIOUS";

const LANGUAGES = ["", ".en", ".ja"] as const;
// The heading each page opens a release's section with. Kubernetes has none:
// its sections stand side by side and name the release in their text.
const anchor = (version: string) =>
  `<a id="${version.replaceAll(".", "")}-다음-판으로-올릴-때" />`;
const PAGES = [
  {
    name: "upgrade-compose",
    section: "####",
    release: {
      "": (v: string) => `### \`${v}\` 다음 판으로 올릴 때`,
      ".en": (v: string) => `${anchor(v)}\n### Upgrading past \`${v}\``,
      ".ja": (v: string) => `${anchor(v)}\n### \`${v}\` より後の版へ上げるとき`,
    },
  },
  { name: "upgrade-kubernetes", section: "###", release: undefined },
] as const;
const FILES = new Map(
  PAGES.flatMap(({ name, section, release }) =>
    LANGUAGES.map((language) => [
      `${name}${language}.mdx`,
      { section, release: release?.[language] },
    ]),
  ),
);

type Part = { intro: string; sections: string };
/** One pull request's notes: its folder's name and a part for each page. */
export type Note = { name: string; parts: Map<string, Part> };

/** Newest ticket first; the numbers in a name compare as numbers. */
export const newestFirst = (a: string, b: string) =>
  b.localeCompare(a, "en", { numeric: true });

/** A note's text, split where its first section starts. */
function parsePart(text: string, file: string, where: string): Part {
  const page = FILES.get(file);
  if (page === undefined) {
    throw new Error(
      `${where}: not an upgrade page; use one of ${[...FILES.keys()].join(", ")}`,
    );
  }
  if (text.includes("\r"))
    throw new Error(`${where}: CRLF line ending; use LF`);
  const lines = text.trim().split("\n");
  let start: number | undefined;
  let headings = 0;
  let fenced = false;
  lines.forEach((line, i) => {
    if (line.startsWith("```")) fenced = !fenced;
    if (fenced) return;
    const level = /^(#+) /.exec(line)?.[1];
    if (level !== undefined) {
      headings++;
      if (level.length < page.section.length) {
        throw new Error(
          `${where}: "${line}" is above "${page.section}", the level of a section on this page`,
        );
      }
    }
    // An old anchor above a heading belongs to its section.
    if (level !== undefined || line.startsWith("<a id=")) start ??= i;
  });
  if (fenced) throw new Error(`${where}: a code fence is not closed`);
  if (start === undefined || headings === 0) {
    throw new Error(`${where}: no "${page.section}" section`);
  }
  if (start > 0 && page.release === undefined) {
    throw new Error(
      `${where}: text before the first "${page.section}" section; this page has no introduction for a release`,
    );
  }
  return {
    intro: lines.slice(0, start).join("\n").trim(),
    sections: lines.slice(start).join("\n"),
  };
}

/** Every note, newest ticket first. Throws on one that cannot be published. */
export function readNotes(root: string): Note[] {
  const dir = join(root, NOTES_DIR);
  let entries: ReturnType<typeof list>;
  try {
    entries = list(dir);
  } catch (error) {
    // Git keeps no empty folder: after a release there is none.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return entries
    .map((entry) => {
      const where = `${NOTES_DIR}/${entry.name}`;
      if (
        !entry.isDirectory() ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(entry.name)
      ) {
        throw new Error(
          `${where}: notes go in a folder named after their ticket`,
        );
      }
      const parts = new Map(
        list(join(dir, entry.name)).map(({ name: file }) => [
          file,
          parsePart(
            readFileSync(join(dir, entry.name, file), "utf8"),
            file,
            `${where}/${file}`,
          ),
        ]),
      );
      for (const { name } of PAGES) {
        const files = LANGUAGES.map((language) => `${name}${language}.mdx`);
        const missing = files.filter((file) => !parts.has(file));
        if (missing.length > 0 && missing.length < files.length) {
          throw new Error(`${where}: ${missing.join(", ")} is missing`);
        }
      }
      return { name: entry.name, parts };
    })
    .sort((a, b) => newestFirst(a.name, b.name));
}

const list = (dir: string) => readdirSync(dir, { withFileTypes: true });

/**
 * An upgrade page with the notes in it. The marker stays, for the release
 * after. A page that already opens the release's section gets the notes at the
 * top of that section, so a note merged late joins the ones collected before.
 */
export function addNotes(
  page: string,
  file: string,
  notes: Note[],
  previous: string,
): string {
  const parts = notes.flatMap((note) => note.parts.get(file) ?? []);
  if (parts.length === 0) return page;
  if (page.split(MARKER).length !== 2) {
    throw new Error(`${file}: expected one ${MARKER}`);
  }
  // Two pull requests may both say which release to pass through first.
  const intros = new Set(parts.map((part) => part.intro).filter(Boolean));
  const body = [...intros, ...parts.map((part) => part.sections)]
    .join("\n\n")
    .replaceAll(PREVIOUS, previous);
  const release = FILES.get(file)?.release?.(previous);
  const opened = release === undefined ? -1 : page.indexOf(`${release}\n`);
  if (release === undefined || opened === -1) {
    const block = release === undefined ? body : `${release}\n\n${body}`;
    return page.replace(MARKER, () => `${MARKER}\n\n${block}`);
  }
  const from = opened + release.length;
  const at = from + page.slice(from).search(/^(?:#|<a id=)/m);
  return `${page.slice(0, at)}${body}\n\n${page.slice(at)}`;
}

/** The newest release CHANGELOG.md lists, other than `releasing`. */
function previousRelease(root: string, releasing?: string): string {
  const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
  for (const [, version] of changelog.matchAll(/^## (v\d\S*)$/gm)) {
    if (version !== undefined && version !== releasing) return version;
  }
  throw new Error("CHANGELOG.md lists no earlier release");
}

/** The upgrade pages with every note in them, by path from the root. */
export function pagesWithNotes(
  root: string,
  notes: Note[],
  releasing: string,
): Map<string, string> {
  if (notes.length === 0) return new Map();
  const previous = previousRelease(root, releasing);
  return new Map(
    [...FILES.keys()]
      .filter((file) => notes.some((note) => note.parts.has(file)))
      .map((file) => {
        const path = `${PAGES_DIR}/${file}`;
        const page = readFileSync(join(root, path), "utf8");
        return [path, addNotes(page, file, notes, previous)];
      }),
  );
}

/** A docs page's text as the site shows it before the next release. */
export function withNextRelease(
  root: string,
  path: string,
  text: string,
): string {
  if (!text.includes(MARKER)) return text;
  const notes = readNotes(root);
  const page =
    notes.length === 0
      ? text
      : addNotes(text, basename(path), notes, previousRelease(root));
  return page.replace(MARKER, "");
}
