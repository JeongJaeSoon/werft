import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { typescriptFiles } from "./typescript-files.ts";

const root = join(import.meta.dir, "../packages/db/src");

/** The product files under packages/db/src with one of these in them. */
async function filesWith(writes: readonly RegExp[]): Promise<string[]> {
  const files = await typescriptFiles(
    root,
    (name) => !name.endsWith(".test.ts"),
  );
  return files
    .map((file) => ({
      path: relative(root, file),
      source: readFileSync(file, "utf8"),
    }))
    .filter(
      ({ path, source }) =>
        !path.startsWith("testing/") &&
        writes.some((write) => write.test(source)),
    )
    .map(({ path }) => path)
    .sort();
}

const WRITES = [
  /(?:INSERT INTO|DELETE FROM) hidden_sessions\b/,
  /\b(?:insert|update|delete)\(hiddenSessions\)/,
  /\b(?:insert|update|delete)\(sessionCleanups\)/,
  /UPDATE session_cleanups\b[^`;]*?\bSET\s+(?:\w+ = [^,`]*,\s*)*state = '(?:deleted|restored|purging)'/,
  // The first word in quotes is the state.
  /INSERT INTO session_cleanups\b[^`;']*'(?:deleted|restored|purging)'/,
];

test("one path hides a session, brings it back or leaves it to the purge", async () => {
  expect(await filesWith(WRITES)).toEqual([
    // The purge takes what is left to it.
    "sessions/cleanup-purge.ts",
    "sessions/put-away.ts",
  ]);
});

test("one file writes where a conversation or a session stands", async () => {
  expect(
    await filesWith([
      /(?:INSERT INTO|UPDATE|DELETE FROM) hidden_conversations\b/,
      /\b(?:insert|update|delete)\(hiddenConversations\)/,
    ]),
  ).toEqual(["conversations/hidden-conversation-rows.ts"]);
});
