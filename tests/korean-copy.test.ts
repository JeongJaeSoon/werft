import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import * as ts from "typescript";
import { typescriptFiles } from "./typescript-files.ts";

const root = join(import.meta.dir, "..");

/**
 * Code that draws text a user sees: the web app with its catalogs, the React
 * components with the error guidance, and the UI kit's default copy.
 */
const READERS = ["apps/web/src", "packages/react/src", "packages/ui/src"];

/**
 * What the server says: Slack's posts and cards, direct messages, and the
 * error messages the web shows as they are.
 */
const SERVER = [
  "packages/adapters/chat/slack/src",
  "packages/adapters/forge",
  "packages/contracts/src",
  "packages/db/src",
  "packages/platform/src",
  "apps/control-host/src",
];

/** Server files whose 해요체 is not Werft speaking now, and why. */
const NOT_SAID: Record<string, string> = {
  "packages/contracts/src/domain/late-work.ts":
    "recognizes a line an earlier version posted",
  "packages/contracts/src/domain/slack-notice.ts":
    "the words of a published version never change",
};

/** Files that draw nothing a user sees. */
const NOT_READERS =
  /(^|\/)(test-support|testing|fixtures|__fixtures__)\/|\.test\.tsx?$|\.gen\.ts$/;

/**
 * Nouns that end in 요, so a clause ending in one is not 해요체. Each is
 * matched against the clause's last word whole: 필요 passes, 불필요해요 does
 * not. Adding a word here is the only way to let another ending through.
 */
const NOUNS_IN_YO = ["필요", "개요", "아니요", "중요", "주요"];

/**
 * Sentences, lines, the halves around a spaced dash and what parentheses
 * hold apart: 해요체 mostly sits before the dash, as in "…있어요 — …하세요.".
 */
const clauses = (text: string) =>
  text
    .split(/(?<=[.?!])\s+|\n+|\s+[—–]\s+|[()]/)
    .map((part) => part.trim())
    .filter(Boolean);

/** Ends in 요 or 죠, but not in the directive 세요, the confirm question 까요 or a noun. */
function haeyo(clause: string): boolean {
  const end = clause.replace(/[.?!…:"'”’\])]+$/, "");
  if (!/[요죠]$/.test(end) || /(세요|까요)$/.test(end)) return false;
  return !NOUNS_IN_YO.includes(end.split(/\s+/).at(-1) ?? "");
}

/**
 * A particle that depends on how the word before it ends: written both ways,
 * "을(를)", or one way right after a name the screen fills in. The fixed noun
 * goes after the name ("{name} 스킬을"), or the name ends the sentence.
 */
const NAME_PARTICLE =
  /[을를이가은는와과]\((?:을|를|이|가|은|는|와|과)\)|\(으\)로|\{\w+\}(?:으로|을|를|이|가|은|는|와|과|로)(?![가-힣])/;

/** No-break and other unusual spaces, zero-width characters and the BOM. */
const UNUSUAL_SPACE =
  /[\u{a0}\u{2000}-\u{200d}\u{202f}\u{205f}\u{2060}\u{3000}\u{feff}]/u;

/**
 * A string with a letter in it that holds an unusual space, or doubled spaces
 * or a tab. JSX text keeps its source's indentation, so only unusual spaces
 * count there. A string of spaces alone holds a place in the layout.
 */
const badSpacing = (text: string, jsx = false) =>
  /\S/.test(text) &&
  (UNUSUAL_SPACE.test(text) || (!jsx && /\t| {2}/.test(text)));

/** Every string and JSX text under `directories`, with where it is. */
async function texts(directories: readonly string[]) {
  const found = await Promise.all(
    directories.map((directory) =>
      typescriptFiles(join(root, directory), () => true),
    ),
  );
  const out: { file: string; at: string; text: string; jsx: boolean }[] = [];
  for (const file of found
    .flat()
    .map((path) => relative(root, path))
    .filter((path) => !NOT_READERS.test(path))) {
    const code = await readFile(join(root, file), "utf8");
    if (directories === SERVER && !/[가-힣]/.test(code)) continue;
    const source = ts.createSourceFile(
      file,
      code,
      ts.ScriptTarget.Latest,
      true,
      file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const visit = (node: ts.Node): void => {
      if (
        ts.isTypeNode(node) ||
        ts.isInterfaceDeclaration(node) ||
        ts.isTypeAliasDeclaration(node)
      )
        return;
      if (
        (ts.isStringLiteralLike(node) ||
          ts.isJsxText(node) ||
          ts.isTemplateHead(node) ||
          ts.isTemplateMiddle(node) ||
          ts.isTemplateTail(node)) &&
        (node.parent as { name?: ts.Node }).name !== node
      ) {
        const { line } = source.getLineAndCharacterOfPosition(
          node.getStart(source),
        );
        out.push({
          file,
          at: `${file}:${line + 1}`,
          text: node.text,
          jsx: ts.isJsxText(node),
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return out;
}

describe("Korean copy", () => {
  let scan: ReturnType<typeof texts> | undefined;
  const scanned = () => {
    scan ??= texts(READERS);
    return scan;
  };
  const inHaeyo = (found: Awaited<ReturnType<typeof texts>>) =>
    found.flatMap(({ file, at, text }) =>
      clauses(text)
        .filter(haeyo)
        .map((clause) => ({ file, line: `${at} ${clause}` })),
    );

  // Parsing every reader can outlast the default timeout on a loaded CI
  // runner; it takes about half a second on a laptop.
  test("no Korean sentence a user sees ends in 해요체", async () => {
    expect(inHaeyo(await scanned()).map(({ line }) => line)).toEqual([]);
  }, 30_000);

  test("no Korean sentence the server sends ends in 해요체", async () => {
    const found = inHaeyo(await texts(SERVER));
    expect(
      found.filter(({ file }) => !(file in NOT_SAID)).map(({ line }) => line),
    ).toEqual([]);
    // One that no longer holds any has to leave the list.
    expect([...new Set(found.map(({ file }) => file))].sort()).toEqual(
      Object.keys(NOT_SAID).sort(),
    );
  }, 60_000);

  test("no Korean copy puts a particle that depends on the name right after it", async () => {
    const found = (await scanned())
      .filter(({ text }) => NAME_PARTICLE.test(text))
      .map(({ at, text }) => `${at} ${text}`);
    expect(found).toEqual([]);
  }, 30_000);

  test("no string a user sees holds an unusual space, doubled spaces or a tab", async () => {
    const found = (await scanned())
      .filter(({ text, jsx }) => badSpacing(text, jsx))
      .map(
        ({ at, text }) =>
          `${at} ${JSON.stringify(text).replace(
            new RegExp(UNUSUAL_SPACE.source, "gu"),
            (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
          )}`,
      );
    expect(found).toEqual([]);
  }, 30_000);
});
