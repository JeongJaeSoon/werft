import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { typescriptFiles } from "./typescript-files.ts";

const root = join(import.meta.dir, "../packages/db/src");

const WRITES = [
  /(?:INSERT INTO|DELETE FROM) hidden_sessions\b/,
  /\b(?:insert|update|delete)\(hiddenSessions\)/,
  /\b(?:insert|update|delete)\(sessionCleanups\)/,
  /UPDATE session_cleanups\b[^`;]*?\bSET\s+(?:\w+ = [^,`]*,\s*)*state = '(?:deleted|restored|purging)'/,
  // The first word in quotes is the state.
  /INSERT INTO session_cleanups\b[^`;']*'(?:deleted|restored|purging)'/,
];

test("one path hides a session, brings it back or leaves it to the purge", async () => {
  const files = await typescriptFiles(
    root,
    (name) => !name.endsWith(".test.ts"),
  );
  const writing = files
    .map((file) => ({
      path: relative(root, file),
      source: readFileSync(file, "utf8"),
    }))
    .filter(
      ({ path, source }) =>
        !path.startsWith("testing/") &&
        WRITES.some((write) => write.test(source)),
    )
    .map(({ path }) => path);
  expect(writing.sort()).toEqual([
    // The purge takes what is left to it.
    "sessions/cleanup-purge.ts",
    "sessions/put-away.ts",
  ]);
});
