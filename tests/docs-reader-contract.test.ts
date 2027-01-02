import { expect, test } from "bun:test";
import { join } from "node:path";
import remarkGfm from "remark-gfm";
import remarkMdx from "remark-mdx";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { readDocsPage } from "./docs-page.ts";

const root = join(
  import.meta.dir,
  "../apps/docs/content/docs/run-server/self-hosting",
);
const internal =
  /검증 카드|검사자(?:가|는|의|\s)|카드는 보지 못|\b94S-\d+\b|\b(?:NOW|LATER|DROP)\s*[:：]|\b(?:NOT VERIFIED|VERIFIED)\b|\brun_[a-f0-9]{8,}\b|\btask_[a-f0-9]{8,}\b/u;
// This narrow check recognizes selected Korean verbs, not every diary.
const measurementDiary =
  /\d{4}-\d{2}-\d{2}[^.。\n]*(?:측정|실측|조사|확인했|확인\))/u;

interface Node {
  type: string;
  value?: string;
  children?: Node[];
  name?: string;
}

function violations(text: string): string[] {
  const tree = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkMdx)
    .parse(text.replace(/^---\n[\s\S]*?\n---\n/, "")) as Node;
  const found: string[] = [];
  function visit(node: Node) {
    if (node.type === "code") return;
    if (node.type === "delete" || node.name === "del")
      found.push("deleted prose");
    if (
      node.value &&
      (internal.test(node.value) || measurementDiary.test(node.value))
    )
      found.push(node.value);
    for (const child of node.children ?? []) visit(child);
  }
  visit(tree);
  return found;
}

// This checks reader-facing prose, not technical accuracy, URL reachability,
// translations or data preservation.
test("public self-hosting prose omits internal review history", () => {
  const found: string[] = [];
  for (const file of new Bun.Glob("**/*.mdx").scanSync(root)) {
    const text = readDocsPage(join(root, file));
    for (const issue of violations(text)) found.push(`${file}: ${issue}`);
  }
  expect(found).toEqual([]);
});
