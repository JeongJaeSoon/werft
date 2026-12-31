import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { Node } from "fumadocs-core/page-tree";
import { i18n, type Locale } from "../apps/docs/src/lib/i18n";
import { pageRoles } from "../apps/docs/src/lib/page-roles";
import { buildSidebarTree } from "../apps/docs/src/lib/sidebar-tree";

const docsRoot = join(import.meta.dir, "..", "apps/docs/content/docs");
const REFERENCE = "reference/http-api";

/** Every written page, as menu.ts names it. */
const pages = [...new Bun.Glob("**/*.mdx").scanSync(docsRoot)]
  .filter((file) => !/\.(en|ja)\.mdx$/.test(file))
  .map((file) => file.replace(/\.mdx$/, "").replace(/(^|\/)index$/, ""));

/** The sidebar of a content tree that has every page and the reference folder. */
function sidebar(lang: Locale): Node[] {
  const url = (path: string) => `/${lang}${path && `/${path}`}`;
  return buildSidebarTree(
    {
      name: "docs",
      children: [
        ...pages.map(
          (path): Node => ({ type: "page", name: path, url: url(path) }),
        ),
        {
          type: "folder",
          $id: `${lang}:${REFERENCE}`,
          name: "HTTP API",
          children: [],
        },
      ],
    },
    lang,
  ).children;
}

/** What the sidebar shows, without the translated titles. */
function shape(nodes: Node[]): unknown[] {
  return nodes.map((node) => {
    if (node.type === "page")
      return node.url.replace(/^\/(ko|en|ja)(\/|$)/, "");
    if (node.type !== "folder") return "---";
    return node.$id?.startsWith("group:") ? shape(node.children) : REFERENCE;
  });
}

const korean = shape(sidebar("ko"));

describe("the docs menu", () => {
  test("lists every page once", () => {
    const listed = korean.flat(Number.POSITIVE_INFINITY) as string[];
    const written = listed.filter(
      (path) => !["---", "/api/", REFERENCE].includes(path),
    );
    // A menu entry that is no page throws while the tree is built.
    expect(written.sort()).toEqual([...pages].sort());
    expect(listed).toContain(REFERENCE);
  });

  test("has no group of a single page", () => {
    const short: string[] = [];
    const walk = (node: Node) => {
      if (node.type !== "folder" || !node.$id?.startsWith("group:")) return;
      if (node.children.length < 2) short.push(node.$id);
      node.children.forEach(walk);
    };
    sidebar("en").forEach(walk);
    expect(short).toEqual([]);
  });

  test("has one structure in every language", () => {
    for (const lang of i18n.languages)
      expect(shape(sidebar(lang))).toEqual(korean);
  });
});

test("every line of roles belongs to a page", () => {
  expect(
    Object.keys(pageRoles).filter((path) => !pages.includes(path)),
  ).toEqual([]);
});
