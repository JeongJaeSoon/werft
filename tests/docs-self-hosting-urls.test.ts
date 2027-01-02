import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { remarkHeading } from "fumadocs-core/mdx-plugins";
import remarkGfm from "remark-gfm";
import remarkMdx from "remark-mdx";
import remarkParse from "remark-parse";
import { unified } from "unified";
import {
  AnchorRedirect,
  MovedRedirect,
} from "../apps/docs/src/components/moved-redirect";
import { checkMoves, type Move, moves } from "../apps/docs/src/lib/redirects";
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
  const move = followMove ? moves.get(`/${path}`) : undefined;
  if (move) {
    const id = decodeURIComponent(url.hash.slice(1));
    const next =
      move.anchors[id] ??
      (move.to === undefined || !id || move.to.includes("#")
        ? move.to
        : `${move.to}#${id}`);
    // Without `to` the other fragments stay on this page.
    if (next !== undefined)
      return targetExists(next, path, targetLocale, false);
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

describe("self-hosting public URL contract", () => {
  test("every redirect leaves for real pages and fragments", () => {
    const broken: string[] = [];
    for (const [from, move] of moves) {
      const path = from.slice(1);
      // checkMoves fails the build on a kept or removed page that is not one.
      const targets = Object.values(move.anchors);
      if (move.to !== undefined) targets.push(move.to);
      for (const target of targets) {
        for (const locale of ["ko", "en", "ja"]) {
          if (!target.startsWith("/") || !targetExists(target, path, locale))
            broken.push(`${locale}${from} -> ${target}`);
        }
      }
      // The build sees headings only; an `<a id>` left on a kept page is seen here.
      if (move.to !== undefined) continue;
      for (const id of Object.keys(move.anchors)) {
        for (const locale of ["ko", "en", "ja"]) {
          if (targetExists(`#${id}`, path, locale))
            broken.push(`${locale}${from} still has #${id}`);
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
      const path = (move.to?.split("#")[0] ?? "").slice(1);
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
      // The index is served at its folder, and a page that stays keeps its ids.
      const move = moves.get(`/${path.replace(/\/index$/, "")}`);
      const kept = Object.keys(move?.anchors ?? {});
      if (!move?.to) kept.push(...inspect(readPage(path, old.locale)).ids);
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
        // Numbered headings are the steps themselves.
        .map((heading) => (/^\d+\. /.test(heading) ? "단계" : heading))
        .filter((heading) => headings.includes(heading))
        .filter((heading, at, all) => heading !== all[at - 1]);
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

test.each([
  ["ko", ["정한-시각에-부탁하기", "slack-dm과-함께-쓰기", "다음에-읽을-곳"]],
  [
    "en",
    ["ask-for-work-at-a-set-time", "use-alongside-slack-dms", "read-next"],
  ],
  ["ja", ["決まった時刻に頼む", "slack-dm-と一緒に使う", "次に読む"]],
] as const)(
  "the old address of the web conversation page opens the same section of conversations and threads (%s)",
  (lang, named) => {
    const move = moves.get("/agents/dm");
    if (move?.to === undefined) throw new Error("no redirect");
    const page = MovedRedirect({ move: { ...move, to: move.to }, lang });
    const element = page.props.children[0];
    const script = element.type(element.props).props as {
      dangerouslySetInnerHTML: { __html: string };
    };
    const opened = (hash: string) => {
      const sent: string[] = [];
      new Function("location", script.dangerouslySetInnerHTML.__html)({
        hash,
        replace: (to: string) => sent.push(to),
      });
      return sent.map((to) => to.replace(/^.*?(?=\/(ko|en|ja)\/)/, ""));
    };
    const at = `/${lang}/agents/conversations/`;
    expect(opened("")).toEqual([at]);
    const { ids } = inspect(readPage("agents/conversations", lang));
    const lost = [
      ...["threads", "visibility", "move", "files", "no-answer"],
      ...named,
    ].filter((id) => {
      const [to = ""] = opened(`#${encodeURIComponent(id)}`);
      const [path, section = ""] = to.split("#");
      return path !== at || !ids.includes(decodeURIComponent(section));
    });
    expect(lost).toEqual([]);
  },
);

describe("a kept page that gave sections away", () => {
  const pages: Record<string, string[]> = {
    "/kept": ["stays"],
    "/new": ["moved"],
  };
  const check = (from: string, move: Move) =>
    checkMoves(
      (slugs) => pages[`/${slugs.join("/")}`],
      new Map([[from, move]]),
    );
  const move = { anchors: { moved: "/new#moved" } };

  test("the build takes it only for a page that no longer has the fragment", () => {
    expect(() => check("/kept", move)).not.toThrow();
    expect(() => check("/gone", move)).toThrow("is not a page");
    expect(() => check("/kept", { anchors: {} })).toThrow("neither to nor");
    expect(() => check("/kept", { anchors: { stays: "/new#moved" } })).toThrow(
      "still has #stays",
    );
    expect(() => check("/kept", { anchors: { moved: "/gone" } })).toThrow(
      "is not a page",
    );
  });

  test("its script sends the listed fragments and no other", () => {
    const element = AnchorRedirect({
      move: { anchors: { "옮긴-절": "/new#moved" } },
      lang: "en",
    });
    const script = (element.type as (props: object) => typeof element)(
      element.props,
    ).props as { dangerouslySetInnerHTML: { __html: string } };
    const visit = (hash: string) => {
      const sent: string[] = [];
      new Function("location", script.dangerouslySetInnerHTML.__html)({
        hash,
        replace: (to: string) => sent.push(to),
      });
      return sent;
    };
    expect(visit(`#${encodeURIComponent("옮긴-절")}`)).toEqual([
      expect.stringMatching(/\/en\/new\/#moved$/),
    ]);
    for (const hash of ["", "#stays", "#constructor"])
      expect(visit(hash)).toEqual([]);
  });
});
