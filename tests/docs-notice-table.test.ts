import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LOCALES, noticeRows } from "../scripts/notice-table.ts";

// `bun scripts/notice-table.ts <lang>` prints the rows again after a notice
// changed.
test.each([...LOCALES])(
  "the notices on the Slack page are the ones Werft sends: %s",
  (locale) => {
    const page = readFileSync(
      join(
        import.meta.dir,
        "../apps/docs/content/docs/integrations",
        `slack${locale === "ko" ? "" : `.${locale}`}.mdx`,
      ),
      "utf8",
    );
    const section = page.split("[#notices]\n")[1]?.split(/\n## /)[0] ?? "";
    const rows = section
      .split("\n")
      .filter((line) => line.startsWith("|"))
      .slice(2);
    expect(rows).toEqual(
      noticeRows(locale).map((row) => `| ${row.join(" | ")} |`),
    );
  },
);
