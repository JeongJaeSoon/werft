import { expect, test } from "bun:test";
import { LEFT_WORDS } from "../packages/db/src/testing/words-at-deletion.ts";

test.each([
  "apps/docs/content/docs/run-server/self-hosting/reference/storage.mdx",
  "apps/docs/content/docs/run-server/self-hosting/reference/storage.en.mdx",
  "apps/docs/content/docs/run-server/self-hosting/reference/storage.ja.mdx",
])(
  "%s names every column that may hold words of a deleted conversation",
  async (page) => {
    const text = await Bun.file(page).text();
    expect(
      LEFT_WORDS.filter((column) => !text.includes(`\`${column}\``)),
    ).toEqual([]);
  },
);
