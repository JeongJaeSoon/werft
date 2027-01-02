import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { remarkHeading } from "fumadocs-core/mdx-plugins";
import remarkGfm from "remark-gfm";
import remarkMdx from "remark-mdx";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { readDocsPage, selfHostingPages } from "./docs-page.ts";

const root = join(import.meta.dir, "../apps/docs/content/docs");
interface Node {
  type: string;
  value?: string;
  url?: string;
  children?: Node[];
  name?: string;
  attributes?: { name: string; value: string }[];
  data?: { hProperties?: { id?: string } };
}

function publicIds(source: string): string[] {
  const processor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkMdx)
    .use(remarkHeading);
  const tree = processor.runSync(
    processor.parse(source.replace(/^---\n[\s\S]*?\n---\n/, "")),
  ) as Node;
  const ids: string[] = [];
  function visit(node: Node) {
    if (node.data?.hProperties?.id) ids.push(node.data.hProperties.id);
    if (node.name === "a") {
      const id = node.attributes?.find((attribute) => attribute.name === "id");
      if (id) ids.push(id.value);
    }
    for (const child of node.children ?? []) visit(child);
  }
  visit(tree);
  return ids;
}

function readerHangul(source: string): string[] {
  const tree = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkMdx)
    .parse(source.replace(/^---\n[\s\S]*?\n---\n/, "")) as Node;
  const found: string[] = [];
  function visit(node: Node) {
    if (node.type === "code") return;
    if (node.type === "text" || node.type === "inlineCode") {
      const value = (node.value ?? "").replace(/\[#[^\]]+\]/g, "");
      if (/[가-힣]/.test(value)) found.push(value);
    }
    for (const child of node.children ?? []) visit(child);
  }
  visit(tree);
  return found;
}

// Structural parity catches drift; it cannot establish equivalent meaning.
function facts(source: string) {
  const body = source.replace(/^---\n[\s\S]*?\n---\n/, "");
  const tree = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkMdx)
    .parse(body) as Node;
  const tables: number[] = [];
  const text: string[] = [];
  const code: string[] = [];
  const links: string[] = [];
  const commands: string[] = [];
  let headings = 0;
  function visit(node: Node) {
    if (node.type === "heading") headings++;
    if (node.type === "table") tables.push(node.children?.length ?? 0);
    // Each language links its own file of the guide at the floor release's tag.
    if (node.type === "link" && node.url)
      links.push(
        node.url.replace(/(\/blob\/v[\d.]+\/.*)\.(en|ja)\.mdx$/, "$1.mdx"),
      );
    if (
      node.type === "inlineCode" &&
      /^(?:scripts\/|bun |docker |kubectl |helm |curl |git |npm |pnpm |yarn |go |bundle |aws |sudo |findmnt |xfs_quota |openssl |jq |mkdir |read |rm )/.test(
        node.value ?? "",
      )
    )
      commands.push((node.value ?? "").replaceAll("<이미지>", "<image>"));
    if (node.type === "code") {
      code.push(node.value ?? "");
      return;
    }
    if (node.type === "text" || node.type === "inlineCode")
      text.push(node.value ?? "");
    for (const child of node.children ?? []) visit(child);
  }
  visit(tree);
  const prose = text.join(" ").replace(/\[#.*?\]/g, "");
  const unique = (values: Iterable<string>) => [...new Set(values)].sort();
  return {
    headings,
    tables,
    code,
    commands: unique(commands),
    links: unique(links),
    variables: unique(prose.match(/\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/g) ?? []),
    numbers: unique(prose.match(/\d+(?:[.,]\d+)*/g) ?? []),
  };
}

describe("self-hosting translation facts", () => {
  for (const page of selfHostingPages) {
    const path = `run-server/self-hosting/${page}`;
    const original = readDocsPage(join(root, `${path}.mdx`));
    const source = facts(original);
    test(`${page}/ko: public anchors are unique`, () => {
      const ids = publicIds(original);
      expect(new Set(ids).size).toBe(ids.length);
    });
    for (const locale of ["en", "ja"]) {
      test(`${page}/${locale}: facts match Korean`, () => {
        const translated = readDocsPage(join(root, `${path}.${locale}.mdx`));
        expect(readerHangul(translated)).toEqual([]);
        const ids = publicIds(translated);
        expect(new Set(ids).size).toBe(ids.length);
        for (const id of publicIds(original)) expect(ids).toContain(id);
        expect(facts(translated)).toEqual(source);
      });
    }
  }

  test("there are pages to compare", () => {
    expect(selfHostingPages.length).toBeGreaterThan(20);
  });
});

test("the capacity page's minimum memory is what the chart's defaults request", () => {
  type Part = {
    replicas?: number;
    resources: { requests: { memory: string } };
  };
  const values = Bun.YAML.parse(
    readFileSync(
      join(import.meta.dir, "../deploy/helm/werft/values.yaml"),
      "utf8",
    ),
  ) as Record<string, Part> & { worker: { memoryMb: number } };
  let chart = 0;
  for (const name of [
    "api",
    "egressProxy",
    "scheduler",
    "reconciler",
    "slack",
    "conversationRuntime",
  ]) {
    const { replicas = 1, resources } = values[name] as Part;
    chart += replicas * Number.parseInt(resources.requests.memory, 10);
  }
  const page = readFileSync(
    join(root, "run-server/self-hosting/capacity.mdx"),
    "utf8",
  );
  expect(page).toContain(`free allocatable memory = ${chart} MiB`);
  for (const workers of [1, 2, 6, 10]) {
    const row = [values.worker.memoryMb, 2048].map(
      (each) => `${chart + workers * each}MiB`,
    );
    expect(page).toContain(`| ${row.join(" | ")} |`);
  }
});
