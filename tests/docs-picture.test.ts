import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as map from "../apps/docs/src/lib/picture/map.ts";
import * as parts from "../apps/docs/src/lib/picture/parts.ts";
import * as views from "../apps/docs/src/lib/picture/views.ts";
import * as words from "../apps/docs/src/lib/picture/words.ts";

const content = join(import.meta.dir, "../apps/docs/content/docs");
const suffixes = { ko: "", en: ".en", ja: ".ja" };

/** A heading's own id, or one written on the page for the Korean anchor. */
function anchorsOf(page: string) {
  const prose = page.replace(/^```[\s\S]*?^```/gm, "");
  const written = [...prose.matchAll(/\[#([^\]]+)\]|<a id="([^"]+)"/g)];
  const headings = [...prose.matchAll(/^#{2,6} (.+)$/gm)];
  return [
    ...written.map((match) => match[1] ?? match[2]),
    ...headings.map((match) =>
      (match[1] ?? "")
        .toLowerCase()
        .replace(/[^\p{L}\p{N} _-]/gu, "")
        .replaceAll(" ", "-"),
    ),
  ];
}

for (const [lang, suffix] of Object.entries(suffixes))
  test(`every part of the picture leads to a place that exists (${lang})`, () => {
    const broken = parts.partIds.filter((id) => {
      const { to } = parts.partOf(id);
      if (!to) return false;
      const [path = "", anchor] = to.split("#");
      const file = [`${path}${suffix}.mdx`, `${path}/index${suffix}.mdx`]
        .map((name) => join(content, name))
        .find(existsSync);
      if (!file) return true;
      return anchor && !anchorsOf(readFileSync(file, "utf8")).includes(anchor);
    });
    expect(broken).toEqual([]);
  });

test("the picture's English and Japanese words have no Korean left in them", () => {
  const left: string[] = [];
  const visit = (value: unknown) => {
    if (typeof value !== "object" || value === null) return;
    for (const [key, one] of Object.entries(value)) {
      if (typeof one === "object") visit(one);
      else if (/^(en|ja)$/.test(key) && /\p{Script=Hangul}/u.test(one))
        left.push(one);
    }
  };
  visit([{ ...map }, { ...parts }, { ...views }, { ...words }]);
  expect(left).toEqual([]);
});
