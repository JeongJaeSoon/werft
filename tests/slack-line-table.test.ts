import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { PAGE, slackLinePage } from "../scripts/slack-line-table.ts";

// `bun scripts/slack-line-table.ts` writes the page again after a line changed.
test("the table of Slack lines is the one the definitions make", () => {
  expect(readFileSync(PAGE, "utf8")).toBe(slackLinePage());
});
