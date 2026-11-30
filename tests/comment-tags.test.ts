import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";

/**
 * Product code comments carry no ticket number (94S-123) and no design number
 * tag (decision 35, v1-b/C1, a1/J5, S8-3, (G1)): what a comment says has to
 * stand without the document it came from. A ticket is in the PR and the git
 * log; a design number is in the design.
 *
 * Read: comments of the .ts/.tsx files under apps/ and packages/, found by
 * the parser, so a string, a template or a regex that looks like one is not.
 * Not read: test and fixture files, generated files, migrations, docs,
 * changelog.d, scripts/ and .github/.
 *
 * The lines below are what comments still carry. The test is a ratchet: a new
 * tagged line fails it, and so does a listed line that is gone, so the list
 * only shrinks. A line is written as "<file>: <trimmed line>", never by
 * number.
 */
const tag = new RegExp(
  [
    String.raw`(?<![\w-])94S-\d+\b`,
    String.raw`\b[Dd](?:ecision|esign) \d+(?:\.\d+)*\b`,
    String.raw`\bv\d+-[a-z]/[A-Z]+\d+`,
    String.raw`\b[a-z]\d/[A-Z]\d+`,
    String.raw`(?<![\w-])S\d+-\d+\b`,
    String.raw`\([A-Z]\d{1,2}\)`,
  ].join("|"),
);

const root = join(import.meta.dir, "..");

/** Whether the tag rule reads the file: product code, not tests, fixtures or generated code. */
export function isProductFile(path: string): boolean {
  return (
    /^(apps|packages)\//.test(path) &&
    /\.tsx?$/.test(path) &&
    !/\.(test|integration\.test|e2e|conformance|fixtures?|gen|d)\.tsx?$/.test(
      path,
    ) &&
    !/(^|\/)(node_modules|dist|migrations|__tests__|__fixtures__|testing|test-support|testkit)\//.test(
      path,
    ) &&
    !/(^|\/)testing\.tsx?$/.test(path)
  );
}

/** Whether JSX text, not trivia, may follow the token: the `>` or `}` of a JSX child position. */
function textMayFollow(node: ts.Node): boolean {
  if (
    node.kind !== ts.SyntaxKind.GreaterThanToken &&
    node.kind !== ts.SyntaxKind.CloseBraceToken
  )
    return false;
  const { parent } = node;
  if (
    parent.kind === ts.SyntaxKind.JsxOpeningElement ||
    parent.kind === ts.SyntaxKind.JsxOpeningFragment
  )
    return true;
  const isParentOf = (child: ts.Node | undefined) =>
    child?.kind === ts.SyntaxKind.JsxElement ||
    child?.kind === ts.SyntaxKind.JsxFragment;
  // A closing tag ends its element: what follows is text only if that element is a child too.
  if (
    parent.kind === ts.SyntaxKind.JsxClosingElement ||
    parent.kind === ts.SyntaxKind.JsxClosingFragment
  )
    return isParentOf(parent.parent?.parent);
  return (
    (parent.kind === ts.SyntaxKind.JsxExpression ||
      parent.kind === ts.SyntaxKind.JsxSelfClosingElement) &&
    isParentOf(parent.parent)
  );
}

/** The lines of `text`'s comments that carry a tag, as "<path>: <trimmed line>". */
export function taggedCommentLines(path: string, text: string): string[] {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const starts = new Set<number>();
  const found: string[] = [];
  const read = (ranges: ts.CommentRange[] | undefined) => {
    for (const range of ranges ?? []) {
      if (starts.has(range.pos)) continue;
      starts.add(range.pos);
      for (const line of text.slice(range.pos, range.end).split("\n"))
        if (tag.test(line)) found.push(`${path}: ${line.trim()}`);
    }
  };
  // Every token, so a comment between tokens is read; JSX text is not code.
  const visit = (node: ts.Node) => {
    if (node.kind === ts.SyntaxKind.JsxText) return;
    const children = node.getChildren(source);
    if (children.length === 0) {
      read(ts.getLeadingCommentRanges(text, node.getFullStart()));
      // After `>` or `}` of JSX, what follows may be text, not trivia.
      if (!textMayFollow(node))
        read(ts.getTrailingCommentRanges(text, node.getEnd()));
    }
    for (const child of children) visit(child);
  };
  visit(source);
  return found;
}

/** What `found` has that `allowed` lacks, and what `allowed` lists that `found` lacks. */
export function againstBaseline(
  found: readonly string[],
  allowed: readonly string[],
): { added: string[]; gone: string[] } {
  const left = new Map<string, number>();
  for (const line of allowed) left.set(line, (left.get(line) ?? 0) + 1);
  const added: string[] = [];
  for (const line of found) {
    const count = left.get(line) ?? 0;
    if (count === 0) added.push(line);
    else left.set(line, count - 1);
  }
  const gone = [...left].flatMap(([line, count]) =>
    Array<string>(count).fill(line),
  );
  return { added, gone };
}

const baseline: readonly string[] = [
  "packages/platform/src/workers/worker-gateway.ts: // What the worker's attribution repair must not remake (decision 5, the",
  "apps/control-host/src/api/server.ts: // M1 judges unmentioned Slack posts for the record (a1/J5), through the same",
  "packages/db/src/conversations/standalone-tasks.ts: * handed: such a turn hands nothing on (v1-b/E4).",
  "packages/db/src/conversations/standalone-tasks.ts: * task's request (G6): read after that input is taken.",
  "packages/db/src/schema.ts: // A thread's posts by people, newest last: a task's clock (v1-b/C2).",
  "packages/db/src/schema.ts: // closes, which is only ever a closing or closed session (decision 35).",
  "packages/db/src/schema.ts: // of the request, never the request (G6); set with that decision alone.",
  "packages/db/src/schema.ts: // which its new task is judged on again (v1-b/E3).",
  "packages/db/src/schema.ts: // set with that decision alone, and checked again by its effect (v1-b/E4).",
  "packages/db/src/schema.ts: // until its task's effect takes it or this passes (v1-b/E3).",
  "packages/db/src/schema.ts: * One M1 judgment (a1/J5): a batch's, or one unmentioned reply's with what",
  "packages/db/src/schema.ts: // The one message a `speak` answers, of refs (v1-b/U1); null otherwise,",
  "packages/db/src/schema.ts: // decision (a1/J6) and, above, no place of what it read.",
  "packages/db/src/schema.ts: // the empty summary a channel starts at. A fold (a1/J10) holds the summary",
  "packages/db/src/schema.ts: // server read them off the input rows (G8). No foreign key to the input: an",
  "packages/db/src/schema.ts: // in another thread (v1-b/E4): one row a thread, naming the task the thread",
  "packages/platform/src/workers/worker-gateway.ts: // decides whether the session's release still lets it (decision 5), so a",
];

describe("comment tags", () => {
  test("product comments carry no ticket or design number outside the baseline", () => {
    const files = Bun.spawnSync(["git", "ls-files", "apps", "packages"], {
      cwd: root,
    })
      .stdout.toString()
      .split("\n")
      .filter(isProductFile);
    const found = files.flatMap((path) =>
      taggedCommentLines(path, readFileSync(join(root, path), "utf8")),
    );
    const { added, gone } = againstBaseline(found, baseline);
    expect({ added, gone }).toEqual({ added: [], gone: [] });
  }, 60_000);

  test("a ticket number in a product file's comment is found", () => {
    expect(
      taggedCommentLines(
        "packages/db/src/a.ts",
        "// held (94S-1234)\nconst a = 1;",
      ),
    ).toEqual(["packages/db/src/a.ts: // held (94S-1234)"]);
    expect(
      taggedCommentLines(
        "packages/db/src/a.ts",
        "/**\n * a\n * b 94S-1\n */\nexport {};",
      ),
    ).toEqual(["packages/db/src/a.ts: * b 94S-1"]);
  });

  test("a design number tag in a comment is found, each form", () => {
    for (const tagged of [
      "// the lead (decision 35)",
      "// shown (design 4.6)",
      "// The task (v1-b/C1)",
      "// judged (a1/J5)",
      "// in S8-3 it",
      "// the assembler (G1)",
    ])
      expect(
        taggedCommentLines("apps/web/src/a.ts", `${tagged}\nexport {};`),
      ).toHaveLength(1);
  });

  test("a tag in a string, a template or a regex is not a comment", () => {
    expect(
      taggedCommentLines(
        "packages/db/src/a.ts",
        [
          'const a = "94S-1";',
          "const b = `-- 94S-2`;",
          "const c = /94S-3/;",
          "export {};",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  test("a comment between tokens is read, JSX text is not", () => {
    const at = (code: string) => taggedCommentLines("apps/web/src/a.tsx", code);
    expect(at("const a = <div>{/* 94S-1 */}</div>;")).toHaveLength(1);
    expect(at("const xs = [1, // 94S-1\n 2];")).toHaveLength(1);
    expect(at("function f() {\n  // 94S-1\n}")).toHaveLength(1);
    expect(at("const a = <div>/* 94S-1 */</div>;")).toEqual([]);
    expect(at("const a = <X /> /* 94S-1 */;")).toHaveLength(1);
    expect(at("const a = <X></X> /* 94S-1 */;")).toHaveLength(1);
    expect(at("const a = <></> /* 94S-1 */;")).toHaveLength(1);
    expect(at("const a = <p><X></X>/* 94S-1 */</p>;")).toEqual([]);
    expect(at("const a = <div><X />/* 94S-1 */</div>;")).toEqual([]);
  });

  test("a bare design number and a tag inside a word", () => {
    const at = (code: string) => taggedCommentLines("apps/web/src/a.ts", code);
    expect(at("// see decision 35\nexport {};")).toHaveLength(1);
    expect(at("// A94S-123abc and S8-3D\nexport {};")).toEqual([]);
  });

  test("a domain name that looks like a code is not a tag", () => {
    expect(
      taggedCommentLines(
        "packages/db/src/a.ts",
        "// M1 judges; S3 keeps it; A2 reads\nexport {};",
      ),
    ).toEqual([]);
  });

  test("test, fixture and generated files are not read; product files are", () => {
    for (const path of [
      "packages/db/src/a.test.ts",
      "packages/db/src/a.integration.test.ts",
      "apps/web/src/a.test.tsx",
      "packages/runtime-core/src/a.fixtures.ts",
      "packages/client/src/schema.gen.ts",
      "packages/db/migrations/0001_a.ts",
      "apps/web/src/testing/a.tsx",
      "packages/x/src/testing.ts",
      "packages/testkit/src/a.ts",
      "packages/x/test-support/a.ts",
      "packages/ui/src/__fixtures__/gallery.tsx",
      "tests/a.ts",
    ])
      expect(isProductFile(path)).toBe(false);
    for (const path of ["packages/db/src/a.ts", "apps/web/src/routes/a.tsx"])
      expect(isProductFile(path)).toBe(true);
  });

  test("a tagged line outside the baseline fails, and a listed line that is gone fails", () => {
    const line = "packages/db/src/a.ts: // held (94S-1234)";
    expect(againstBaseline([line], [])).toEqual({ added: [line], gone: [] });
    expect(againstBaseline([], [line])).toEqual({ added: [], gone: [line] });
    expect(againstBaseline([line, line], [line])).toEqual({
      added: [line],
      gone: [],
    });
    expect(againstBaseline([line], [line])).toEqual({ added: [], gone: [] });
  });
});
