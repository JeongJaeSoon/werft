import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// What the GitHub page tells a person of an agent's calls, in each language.

const pageOf = (locale: "ko" | "en" | "ja") =>
  readFileSync(
    join(
      import.meta.dir,
      `../apps/docs/content/docs/integrations/github${locale === "ko" ? "" : `.${locale}`}.mdx`,
    ),
    "utf8",
  );

/** The page's section under the heading of `id`, to the next heading. */
const sectionOf = (page: string, id: string) =>
  page.split(`[#${id}]`)[1]?.split(/\n#+ /)[0] ?? "";

describe("the GitHub page", () => {
  test.each([
    ["ko", "workflow를 실행할 때 넘기는 값도 칸마다 검사"],
    ["en", "The inputs a workflow is run with are checked too, each of them"],
    ["ja", "workflow を実行するときに渡す値も項目ごとに検査"],
  ] as const)(
    "says a workflow's inputs are checked for secrets (%s)",
    (locale, words) => {
      expect(sectionOf(pageOf(locale), "secret-check")).toContain(words);
    },
  );
});
