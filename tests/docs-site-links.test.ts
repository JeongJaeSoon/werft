import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  slackAccountDocsUrl,
  USER_LOCALE_VALUES,
} from "../packages/contracts/src/index.ts";
import { decoded } from "./decoded.ts";

const root = join(import.meta.dir, "..");

// Documentation lives on the docs site. A link from the product, the site or a
// published package README to a Markdown file or a docs directory on
// github.com opens a raw README instead of a site page.
const SITE = "https://jeongjaesoon.github.io/werft";
const REPO_DOC =
  /https:\/\/(?:github\.com\/jeongjaesoon\/werft\/(?:blob|tree|raw)|raw\.githubusercontent\.com\/jeongjaesoon\/werft)\/([^\s)"'`>#?]+)/gi;

// The captured text is `<ref>/<path>`. A ref may hold slashes (release/next),
// so the path starts at the first top-level repository name after the ref.
// Known limits, none used by a link in this repository: a ref that itself
// contains a root name (release/docs) and a path with a parenthesis.
const REPO_ROOTS = new Set(["docs", "packages", "apps"]);

function repoPath(refAndPath: string): string {
  const segments = decoded(refAndPath)
    .replace(/[/.,;:]+$/, "")
    .split("/");
  const root = segments.findIndex((s, i) => i > 0 && REPO_ROOTS.has(s));
  return segments.slice(root === -1 ? 1 : root).join("/");
}

// Repository paths that may still be linked, each with the reason there is no
// site page for it. Drop an entry when its page exists: the stale-entry test
// below fails on one nothing links to any more.
const ALLOWED: Record<string, string> = {
  "LICENSE-FREEE.md": "licence text, kept only at the repository root",
  "CHANGELOG.md":
    "the changelog is one repository file in Korean, holding what a release's generated notes cannot: security fixes and operator actions",
  "docs/quickstart.md":
    "the full local-stack runbook (session lap, restart, scripted prompts) that CI runs as written; the site's dev-server page carries the reader steps and the site links there",
};

const SCANNED = [
  "README*.md",
  "apps/**/*.{md,mdx,ts,tsx,js,jsx,mjs,json,html}",
  "packages/**/*.{md,mdx,ts,tsx,js,jsx,mjs,json,html}",
];
const SKIPPED = /(^|\/)(node_modules|dist|\.next|out)\/|\.test\.tsx?$/;

// Source code, configuration and workflows are not documentation.
function isDocTarget(path: string): boolean {
  return (
    !/\.(ts|tsx|js|jsx|mjs|json|ya?ml|sh)$/.test(path) &&
    (/\.mdx?$/.test(path) || /^docs(\/|$)/.test(path))
  );
}

function allowed(path: string): boolean {
  return path in ALLOWED;
}

// The site serves only the current upgrade guide, so the steps for versions
// before the upgrade floor are read at the tag of the floor release.
const FLOOR_GUIDE =
  /^v0\.6\.21\/apps\/docs\/content\/docs\/run-server\/self-hosting\/upgrade-(compose|kubernetes)(\.(en|ja))?\.mdx$/;

function repoDocLinks(): { file: string; path: string }[] {
  const links: { file: string; path: string }[] = [];
  for (const pattern of SCANNED) {
    for (const file of new Bun.Glob(pattern).scanSync(root)) {
      if (SKIPPED.test(file)) continue;
      // A commented-out link is not a link, for the stale-entry test too.
      const text = readFileSync(join(root, file), "utf8").replace(
        /<!--[\s\S]*?-->/g,
        "",
      );
      for (const match of text.matchAll(REPO_DOC)) {
        if (FLOOR_GUIDE.test(match[1] ?? "")) continue;
        const path = repoPath(match[1] ?? "");
        if (isDocTarget(path)) links.push({ file, path });
      }
    }
  }
  return links;
}

describe("Documentation links", () => {
  test("none opens a repository Markdown file the docs site has a page for", () => {
    const stray = repoDocLinks()
      .filter((link) => !allowed(link.path))
      .map((link) => `${link.file} -> ${link.path}`);
    expect(stray).toEqual([]);
  });

  test("every allowed repository path is still linked", () => {
    const linked = repoDocLinks().map((link) => link.path);
    const stale = Object.keys(ALLOWED).filter((path) => !linked.includes(path));
    expect(stale).toEqual([]);
  });

  test("the account card in Slack links to a section its page has in each language", () => {
    for (const locale of USER_LOCALE_VALUES) {
      const [page, anchor] = slackAccountDocsUrl(locale)
        .replace(`${SITE}/${locale}/`, "")
        .split("/#");
      const suffix = locale === "ko" ? "" : `.${locale}`;
      const text = readFileSync(
        join(root, `apps/docs/content/docs/${page}${suffix}.mdx`),
        "utf8",
      );
      expect(text.match(new RegExp(`^#+ .+ \\[#${anchor}\\]$`, "gm"))).toEqual([
        expect.any(String),
      ]);
    }
  });

  test("the scanner flags a README link and passes a site link", () => {
    const sample = (path: string) =>
      `https://github.com/JeongJaeSoon/werft/blob/main/${path}`;
    expect(allowed("docs/messages.md")).toBe(false);
    expect(isDocTarget("docs/messages.md")).toBe(true);
    expect(isDocTarget("scripts/probe.ts")).toBe(false);
    expect([...sample("docs/messages.md").matchAll(REPO_DOC)]).toHaveLength(1);
    expect([...`${SITE}/ko/messages/send/`.matchAll(REPO_DOC)]).toHaveLength(0);
    for (const url of [
      "https://raw.githubusercontent.com/JeongJaeSoon/werft/main/docs/messages.md",
      "https://github.com/jeongjaesoon/werft/blob/main/docs/messages.md",
      "https://github.com/JeongJaeSoon/werft/blob/main/README.md?plain=1",
      "https://github.com/JeongJaeSoon/werft/blob/4b014d7/docs/messages.md",
    ]) {
      expect([...url.matchAll(REPO_DOC)]).toHaveLength(1);
    }
    expect(isDocTarget("apps/docs/content/docs/messages.mdx")).toBe(true);

    const paths = (text: string) =>
      [...text.matchAll(REPO_DOC)].map((m) => repoPath(m[1] ?? ""));
    const base = "https://github.com/JeongJaeSoon/werft/blob";
    expect(paths(`const href = \`${base}/main/docs/api-guide.md\`;`)).toEqual([
      "docs/api-guide.md",
    ]);
    expect(paths(`${base}/release/next/docs/api-guide.md`)).toEqual([
      "docs/api-guide.md",
    ]);
    expect(paths(`${base}/main/README.md`)).toEqual(["README.md"]);
  });
});
