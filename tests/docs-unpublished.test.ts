import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Pages written ahead of their release (apps/docs/unpublished/README.md):
// outside the folder the site is built from, and held to its shape so that
// publishing one is a move.
const root = join(import.meta.dir, "..");
const unpublished = join(root, "apps/docs/unpublished/docs");
const published = join(root, "apps/docs/content/docs");

const files = (folder: string) =>
  readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((file) =>
    /\.(mdx|json)$/.test(file),
  );
const read = (folder: string, file: string) =>
  readFileSync(join(folder, file), "utf8");
const pages = files(unpublished)
  .filter((file) => /^[^.]+\.mdx$/.test(file))
  .map((file) => file.replace(/\.mdx$/, ""));

const codeOf = (text: string) => text.match(/^```[\s\S]*?^```$/gm) ?? [];
const anchorsOf = (text: string) =>
  [...text.matchAll(/^<a id="([^"]+)" \/>\n#{2,3} /gm)].map(([, id]) => id);
const slugsOf = (text: string) =>
  [...text.replace(/^```[\s\S]*?^```$/gm, "").matchAll(/^#{2,3} (.+)$/gm)].map(
    ([, heading = ""]) =>
      /\[#([^\]]+)\]$/.exec(heading)?.[1] ??
      heading
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s-]/gu, "")
        .replace(/\s/g, "-"),
  );

describe("pages not published yet", () => {
  test("there are some, and none is in the site or named by it", () => {
    expect(pages.length).toBeGreaterThan(0);
    const site = files(published);
    for (const page of pages) {
      expect(site.filter((file) => file.startsWith(`${page}.`))).toEqual([]);
      const slug = page.split("/").at(-1) as string;
      expect(
        site.filter((file) =>
          new RegExp(`(/${slug}\\b|"${slug}")`).test(read(published, file)),
        ),
      ).toEqual([]);
    }
  });

  test.each(pages)("%s is ready to move: ko, en and ja alike", (page) => {
    const ko = read(unpublished, `${page}.mdx`);
    const id = /^pageId: .+$/m.exec(ko)?.[0];
    expect(id).toBeDefined();
    expect(
      files(published).filter((file) =>
        read(published, file).includes(`\n${id}\n`),
      ),
    ).toEqual([]);
    expect(codeOf(ko).length).toBeGreaterThan(0);
    for (const locale of ["en", "ja"]) {
      const text = read(unpublished, `${page}.${locale}.mdx`);
      expect(text).toContain(`\n${id}\n`);
      expect(codeOf(text)).toEqual(codeOf(ko));
      expect(anchorsOf(text)).toEqual(slugsOf(ko));
    }
  });

  test.each(pages)("%s links to pages and headings that exist", (page) => {
    for (const locale of ["", ".en", ".ja"]) {
      const text = read(unpublished, `${page}${locale}.mdx`);
      const links = [...text.matchAll(/\]\(([^)#]*)(?:#([^)]+))?\)/g)];
      expect(links.length).toBeGreaterThan(0);
      for (const [link, path = "", anchor] of links) {
        const target = path === "" ? text : join(published, `${path}.en.mdx`);
        if (path !== "") expect(existsSync(target), link).toBe(true);
        if (anchor === undefined) continue;
        const to = path === "" ? text : readFileSync(target, "utf8");
        expect([...anchorsOf(to), ...slugsOf(to)], link).toContain(anchor);
      }
    }
  });
});
