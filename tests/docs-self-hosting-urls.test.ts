import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { remarkHeading } from "fumadocs-core/mdx-plugins";
import remarkGfm from "remark-gfm";
import remarkMdx from "remark-mdx";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { moves } from "../apps/docs/src/lib/redirects";
import { readDocsPage, selfHostingPages } from "./docs-page.ts";
import baseline from "./fixtures/self-hosting-public-urls.json";

const root = join(import.meta.dir, "../apps/docs/content/docs");
const prefix = "run-server/self-hosting";

interface Node {
  type: string;
  name?: string;
  url?: string;
  attributes?: { type: string; name: string; value: string }[];
  data?: { hProperties?: { id?: string } };
  children?: Node[];
}

function readPage(path: string, locale: string) {
  const base = join(root, path || "index");
  const localized = `${base}.${locale}.mdx`;
  const source =
    locale !== "ko" && existsSync(localized) ? localized : `${base}.mdx`;
  return readDocsPage(source);
}

const inspected = new Map<string, { ids: string[]; links: string[] }>();

function inspect(text: string) {
  const cached = inspected.get(text);
  if (cached) return cached;
  const processor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkMdx)
    .use(remarkHeading);
  const tree = processor.runSync(
    processor.parse(text.replace(/^---\n[\s\S]*?\n---\n/, "")),
  ) as Node;
  const ids: string[] = [];
  const links: string[] = [];
  function walk(node: Node) {
    const id =
      node.data?.hProperties?.id ??
      (node.name === "a"
        ? node.attributes?.find((a) => a.name === "id")?.value
        : undefined);
    if (id) ids.push(id);
    if (node.type === "link" && node.url) links.push(node.url);
    for (const child of node.children ?? []) walk(child);
  }
  walk(tree);
  const result = { ids, links };
  inspected.set(text, result);
  return result;
}

function targetExists(
  href: string,
  current: string,
  locale: string,
  followMove = false,
): boolean {
  if (!href.startsWith("/") && !href.startsWith("#")) return true;
  const url = new URL(href, `https://docs.invalid/${locale}/${current}`);
  const targetLocale = url.pathname.match(/^\/(ko|en|ja)\//)?.[1] ?? locale;
  let path = decodeURIComponent(url.pathname)
    .replace(/^\/(ko|en|ja)\//, "")
    .replace(/^\//, "")
    .replace(/\/$/, "");
  if (path.startsWith("reference/http-api/")) return true;
  if (!path) path = "index";
  if (followMove && !pageFileExists(path)) {
    const move = moves.get(`/${path}`);
    if (move) {
      const id = decodeURIComponent(url.hash.slice(1));
      const next = id
        ? (move.anchors[id] ??
          (move.to.includes("#") ? move.to : `${move.to}#${id}`))
        : move.to;
      return targetExists(next, path, targetLocale, false);
    }
  }
  const source = existsSync(join(root, `${path}.mdx`)) ? path : `${path}/index`;
  try {
    const target = inspect(readPage(source, targetLocale));
    return (
      !url.hash || target.ids.includes(decodeURIComponent(url.hash.slice(1)))
    );
  } catch {
    return false;
  }
}

function pageFileExists(path: string) {
  return (
    existsSync(join(root, `${path}.mdx`)) ||
    existsSync(join(root, path, "index.mdx"))
  );
}

describe("self-hosting public URL contract", () => {
  test("every redirect leaves a removed path for real pages and fragments", () => {
    const broken: string[] = [];
    for (const [from, move] of moves) {
      const path = from.slice(1);
      if (pageFileExists(path)) broken.push(`${from} is still a page`);
      for (const target of [move.to, ...Object.values(move.anchors)]) {
        for (const locale of ["ko", "en", "ja"]) {
          if (!target.startsWith("/") || !targetExists(target, path, locale))
            broken.push(`${locale}${from} -> ${target}`);
        }
      }
    }
    expect(broken).toEqual([]);
  });

  test("every public page removed by the observability consolidation redirects to a page in all three languages", () => {
    const removed = [
      "/observability",
      "/run-server/self-hosting/explanation/compatibility",
      "/run-server/self-hosting/operate/monitoring-datadog",
      "/run-server/self-hosting/operate/session-data-flow",
    ];
    const broken: string[] = [];
    for (const from of removed) {
      const move = moves.get(from);
      if (!move) {
        broken.push(`${from} has no redirect`);
        continue;
      }
      const path = (move.to.split("#")[0] ?? "").slice(1);
      for (const suffix of ["", ".en", ".ja"]) {
        const found = [
          join(root, `${path}${suffix}.mdx`),
          join(root, path, `index${suffix}.mdx`),
        ].some(existsSync);
        if (!found) broken.push(`${from} -> ${path}${suffix}.mdx is missing`);
      }
    }
    expect(broken).toEqual([]);
  });

  // The fixture predates the pages' rewrite. It is deliberately not made again
  // from the new pages: that would hide a published fragment that was dropped.
  test("every fragment published before the rewrite still leads somewhere", () => {
    const lost: string[] = [];
    for (const old of baseline.pages) {
      const path = `${prefix}${old.page ? `/${old.page}` : "/index"}`;
      const anchors = moves.get(`/${path}`)?.anchors;
      const kept = anchors
        ? Object.keys(anchors)
        : inspect(readPage(path, old.locale)).ids;
      for (const id of old.fragments)
        if (!kept.includes(id)) lost.push(`${old.locale}/${old.page}#${id}`);
    }
    expect(lost).toEqual([]);
  });

  test("new pages and guide links reach real source pages and fragments", () => {
    const broken: string[] = [];
    for (const page of selfHostingPages) {
      const path = `${prefix}/${page}`;
      for (const locale of ["ko", "en", "ja"]) {
        for (const href of inspect(readPage(path, locale)).links) {
          if (!targetExists(href, path, locale, true))
            broken.push(`${locale}/${path} -> ${href}`);
        }
      }
    }
    expect(broken).toEqual([]);
  });

  test("an install or task page has its sections in order", () => {
    const headings = [
      "무엇을 하게 되나",
      "준비물",
      "단계",
      "확인",
      "자주 막히는 곳",
      "되돌리기",
      "다음에 읽을 곳",
    ];
    for (const page of selfHostingPages) {
      const text = readPage(`${prefix}/${page}`, "ko");
      if (!/^docType: "(설치|작업)"$/m.test(text)) continue;
      const found = [...text.matchAll(/^## (.+)$/gm)]
        .map((match) => match[1] ?? "")
        .filter((heading) => headings.includes(heading));
      expect(found, page).toEqual(headings);
    }
  });

  test("the contract detects a removed old fragment and a nonexistent target", () => {
    expect(inspect("## 남긴 절\n").ids).not.toContain("삭제한-절");
    expect(
      targetExists("/run-server/self-hosting/missing", `${prefix}/index`, "ko"),
    ).toBe(false);
    expect(targetExists("#missing", `${prefix}/index`, "ko")).toBe(false);
  });
});
