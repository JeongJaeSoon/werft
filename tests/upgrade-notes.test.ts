import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  NOTES_DIR,
  readNotes,
  withNextRelease,
} from "../apps/docs/src/lib/upgrade-notes.ts";

const repo = join(import.meta.dir, "..");
const PAGES = "apps/docs/content/docs/run-server/self-hosting";
const temp = mkdtempSync(join(tmpdir(), "upgrade-notes-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const changelog = "# 변경 기록\n\n## v0.5.0\n\n- 옛 항목\n";
const page = "앞의 글\n\n<NextRelease />\n\n### 옛 절\n\n옛 글\n";
const LANGUAGES = ["", ".en", ".ja"];

/** A repository of a changelog, the six pages and these notes (path in upgrade.d -> text). */
function repository(
  notes: Record<string, string>,
  files: Record<string, string> = {},
): string {
  const root = mkdtempSync(join(temp, "repo-"));
  const all: Record<string, string> = { "CHANGELOG.md": changelog };
  for (const name of ["upgrade-compose", "upgrade-kubernetes"]) {
    for (const language of LANGUAGES) {
      all[`${PAGES}/${name}${language}.mdx`] = page;
    }
  }
  for (const [path, text] of Object.entries(notes)) {
    all[`${NOTES_DIR}/${path}`] = text;
  }
  for (const [path, text] of Object.entries({ ...all, ...files })) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

/** The same text for a page's three languages. */
const each = (path: string, text: string) =>
  Object.fromEntries(
    LANGUAGES.map((language) => [`${path}${language}.mdx`, text]),
  );

function release(root: string) {
  const run = Bun.spawnSync(
    [
      process.execPath,
      join(repo, ".github/scripts/changelog-release.ts"),
      "v0.6.0",
    ],
    { cwd: root },
  );
  return { code: run.exitCode, err: run.stderr.toString() };
}

const read = (root: string, file: string) =>
  readFileSync(join(root, PAGES, file), "utf8");
const pages = (root: string) =>
  readdirSync(join(root, PAGES)).map(
    (file) => [file, read(root, file)] as const,
  );

const compose = (title: string) => `#### ${title}\n\n\`vPREVIOUS\` ${title}\n`;
const through = "`vPREVIOUS`을 거쳐 올린다.\n\n";

describe("the next release's upgrade notes", () => {
  test("this repository's notes can be published", () => {
    expect(() => readNotes(repo)).not.toThrow();
  });

  test("a release writes them into the pages, newest ticket first, and deletes them", () => {
    const root = repository({
      ...each("94S-990/upgrade-compose", through + compose("먼저")),
      ...each("94S-1002/upgrade-compose", through + compose("나중")),
      ...each("94S-1002/upgrade-kubernetes", "### 노드\n\n`vPREVIOUS` 다음\n"),
    });
    expect(release(root)).toEqual({ code: 0, err: "" });

    const body =
      "`v0.5.0`을 거쳐 올린다.\n\n#### 나중\n\n`v0.5.0` 나중\n\n#### 먼저\n\n`v0.5.0` 먼저";
    const at = '<a id="v050-다음-판으로-올릴-때" />\n';
    for (const [file, heading] of [
      ["upgrade-compose.mdx", "### `v0.5.0` 다음 판으로 올릴 때"],
      ["upgrade-compose.en.mdx", `${at}### Upgrading past \`v0.5.0\``],
      ["upgrade-compose.ja.mdx", `${at}### \`v0.5.0\` より後の版へ上げるとき`],
    ] as const) {
      expect(read(root, file)).toBe(
        page.replace(
          "<NextRelease />",
          `<NextRelease />\n\n${heading}\n\n${body}`,
        ),
      );
    }
    expect(read(root, "upgrade-kubernetes.mdx")).toBe(
      page.replace(
        "<NextRelease />",
        "<NextRelease />\n\n### 노드\n\n`v0.5.0` 다음",
      ),
    );
    expect(readNotes(root)).toEqual([]);
  });

  test("the same notes give the same pages", () => {
    const notes = {
      ...each("94S-2/upgrade-compose", compose("둘")),
      ...each("94S-10/upgrade-compose", compose("열")),
      ...each("94S-1/upgrade-compose", compose("하나")),
    };
    const [one, other] = [
      repository(notes),
      // Written in the other order, as another checkout may list them.
      repository(Object.fromEntries(Object.entries(notes).reverse())),
    ] as const;
    release(one);
    release(other);
    expect(pages(one)).toEqual(pages(other));
  });

  test("the site shows before the release what the release will write", () => {
    const root = repository({
      ...each("94S-1/upgrade-compose", through + compose("새 일")),
      ...each("94S-1/upgrade-kubernetes", "### 노드\n\n글\n"),
    });
    const shown = pages(root).map(([file, text]) =>
      withNextRelease(root, `content/docs/${file}`, text),
    );
    release(root);
    expect(shown).toEqual(
      pages(root).map(([, text]) => text.replace("<NextRelease />", "")),
    );
  });

  test("a note merged into an open release joins the section already made", () => {
    const root = repository(
      each("94S-1/upgrade-compose", through + compose("첫")),
      { "changelog.d/94S-1.md": "### 운영자가 할 일\n\n- x\n" },
    );
    release(root);
    for (const [path, text] of Object.entries(
      each("94S-2/upgrade-compose", compose("늦은")),
    )) {
      mkdirSync(join(root, NOTES_DIR, "94S-2"), { recursive: true });
      writeFileSync(join(root, NOTES_DIR, path), text);
    }
    expect(release(root)).toEqual({ code: 0, err: "" });
    expect(read(root, "upgrade-compose.mdx")).toBe(
      page.replace(
        "<NextRelease />",
        "<NextRelease />\n\n### `v0.5.0` 다음 판으로 올릴 때\n\n`v0.5.0`을 거쳐 올린다.\n\n#### 늦은\n\n`v0.5.0` 늦은\n\n#### 첫\n\n`v0.5.0` 첫",
      ),
    );
    expect(readFileSync(join(root, "CHANGELOG.md"), "utf8")).toBe(
      "# 변경 기록\n\n## v0.6.0\n\n### 운영자가 할 일\n\n- x\n\n## v0.5.0\n\n- 옛 항목\n",
    );
  });

  const note = each("94S-2/upgrade-compose", compose("일"));
  const fragment = { "changelog.d/94S-2.md": "### 운영자가 할 일\n\n- y\n" };
  const made = {
    "CHANGELOG.md": changelog.replace("## v0.5.0", "## v0.6.0\n\n- x\n\n$&"),
  };
  test.each<[string, Record<string, string>, Record<string, string>]>([
    ["a changelog fragment came with the note", note, fragment],
    ["there is no note", {}, {}],
  ])("a version already made is refused when %s", (_, notes, files) => {
    const root = repository(notes, { ...made, ...files });
    const before = pages(root);
    const run = release(root);
    expect(run.code).toBe(1);
    expect(run.err).toContain("already has a section for v0.6.0");
    expect(pages(root)).toEqual(before);
    for (const path of Object.keys(files)) {
      expect(existsSync(join(root, path))).toBe(true);
    }
  });

  test("a version not made yet collects the unreleased entries with the notes", () => {
    const root = repository(note, {
      "CHANGELOG.md": changelog.replace(
        "## v0.5.0",
        "## 미출시\n\n### 운영자가 할 일\n\n- x\n\n$&",
      ),
    });
    expect(release(root)).toEqual({ code: 0, err: "" });
    expect(readFileSync(join(root, "CHANGELOG.md"), "utf8")).toBe(
      "# 변경 기록\n\n## v0.6.0\n\n### 운영자가 할 일\n\n- x\n\n## v0.5.0\n\n- 옛 항목\n",
    );
  });

  const good = each("94S-1/upgrade-compose", compose("일"));
  const { "94S-1/upgrade-compose.ja.mdx": _, ...untranslated } = good;
  test.each<[string, Record<string, string>, string]>([
    [
      "a missing translation",
      untranslated,
      "94S-1: upgrade-compose.ja.mdx is missing",
    ],
    [
      "a file of no upgrade page",
      { ...good, "94S-1/upgrade.mdx": compose("일") },
      "94S-1/upgrade.mdx: not an upgrade page",
    ],
    [
      "a file outside a ticket's folder",
      { "upgrade-compose.mdx": compose("일") },
      "upgrade.d/upgrade-compose.mdx: notes go in a folder",
    ],
    ["no section", each("94S-1/upgrade-compose", "글\n"), 'no "####" section'],
    [
      "a heading above a section's level",
      each("94S-1/upgrade-compose", "### 일\n\n글\n"),
      '"### 일" is above "####"',
    ],
    [
      "an introduction where the page has none",
      each("94S-1/upgrade-kubernetes", "글\n\n### 일\n\n글\n"),
      'text before the first "###" section',
    ],
    [
      "a code fence left open",
      each("94S-1/upgrade-compose", `${compose("일")}\n\`\`\`sh\necho\n`),
      "a code fence is not closed",
    ],
    [
      "CRLF line endings",
      each("94S-1/upgrade-compose", compose("일").replaceAll("\n", "\r\n")),
      "CRLF line ending",
    ],
  ])("%s fails, and nothing is written or deleted", (_, notes, message) => {
    const root = repository(notes, {
      "changelog.d/94S-1.md": "### 운영자가 할 일\n\n- x\n",
    });
    const before = pages(root);
    const run = release(root);
    expect(run.code).toBe(1);
    expect(run.err).toContain(message);
    expect(pages(root)).toEqual(before);
    expect(readFileSync(join(root, "CHANGELOG.md"), "utf8")).toBe(changelog);
    for (const path of Object.keys(notes)) {
      expect(existsSync(join(root, NOTES_DIR, path))).toBe(true);
    }
  });

  test("every upgrade page has the place the notes go", () => {
    for (const [file] of pages(repository({}))) {
      expect(read(repo, file).match(/^<NextRelease \/>$/gm)).toHaveLength(1);
    }
  });
});
