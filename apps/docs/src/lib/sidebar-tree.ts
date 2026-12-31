import type { Node, Root } from "fumadocs-core/page-tree";
import type { Locale } from "./i18n";
import { type MenuEntry, sections } from "./menu";
import { withBasePath } from "./shared";

/**
 * The content tree's pages by path without language (`/en/sessions/start` ->
 * `sessions/start`), and the generated reference folder by its own.
 */
function nodesByPath(nodes: Node[], found = new Map<string, Node>()) {
  for (const node of nodes) {
    if (node.type === "page") {
      found.set(node.url.split("/").slice(2).join("/"), node);
    } else if (node.type === "folder") {
      const path = node.$id?.split(":")[1];
      if (path === "reference/http-api") found.set(path, node);
      else nodesByPath(node.index ? [node.index] : [], found);
      nodesByPath(node.children, found);
    }
  }
  return found;
}

/** Builds the sidebar from menu.ts; the content tree only supplies the pages. */
export function buildSidebarTree(tree: Root, lang: Locale): Root {
  const nodes = nodesByPath(tree.children);
  // The loader also transforms the fallback tree of unlisted pages; leave it be.
  if (!nodes.has("")) return tree;

  const build = (entry: MenuEntry): Node => {
    if (typeof entry === "string") {
      const node = nodes.get(entry);
      if (!node) throw new Error(`menu.ts: ${entry} is not a page`);
      return node;
    }
    // An external link would skip the site's base path.
    return {
      type: "page",
      name: entry.name,
      url: withBasePath(entry.url),
      external: true,
    };
  };

  return {
    ...tree,
    children: [
      build(""),
      // Groups start closed; the layout opens the one with the current page.
      ...sections.flatMap(({ id, title, groups }): Node[] => [
        { type: "separator", $id: id, name: title[lang] },
        ...groups.map(
          (group): Node => ({
            type: "folder",
            $id: `group:${id}:${group.title.en}`,
            name: group.title[lang],
            children: group.pages.map(build),
          }),
        ),
      ]),
    ],
  };
}
