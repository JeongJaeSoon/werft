import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// What the code work page tells a person of an agent's calls, in each language.

const pageOf = (locale: "ko" | "en" | "ja") =>
  readFileSync(
    join(
      import.meta.dir,
      `../apps/docs/content/docs/integrations/github-work${locale === "ko" ? "" : `.${locale}`}.mdx`,
    ),
    "utf8",
  );

/** The page's section under the heading of `id`, to the next heading. */
const sectionOf = (page: string, id: string) =>
  page.split(`[#${id}]`)[1]?.split(/\n#+ /)[0] ?? "";

describe("the code work page", () => {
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

  // Its own tool, its own approval, and what the card shows of it.
  test.each([
    ["ko", "이 세션이 열지 않은 PR 닫기", "이 세션 동안 모두 허용"],
    [
      "en",
      "Close a pull request the session did not open",
      "Always allow in this session",
    ],
    [
      "ja",
      "このセッションが開いていない PR のクローズ",
      "このセッション中はすべて許可",
    ],
  ] as const)(
    "says how a pull request the session did not open is closed (%s)",
    (locale, row, lasting) => {
      const page = pageOf(locale);
      expect(page).toContain(`| ${row} | \`close_other_pull_request\` |`);
      const card = page
        .split("\n\n")
        .filter(
          (paragraph) =>
            paragraph.includes(lasting) &&
            paragraph.includes("(/integrations/github-work#receipts)"),
        );
      expect(card).toHaveLength(1);
    },
  );
});
