// Every place that hands a turn posts beside its requester's own, or keeps who
// wrote a post. What a turn may do is judged on the writers of what it was
// given, so a new place is red until it is listed with the way it adds to
// `packages/db/src/surface/turn-post-authors.test.ts`, which runs both
// judgments over every way and every kind of writer.
import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { typescriptFiles } from "./typescript-files.ts";

const root = join(import.meta.dir, "..");
const WAYS_TEST = "packages/db/src/surface/turn-post-authors.test.ts";

const sources = await Promise.all(
  (
    await Promise.all(
      ["packages", "apps"].map((directory) =>
        typescriptFiles(
          join(root, directory),
          (name) => !name.endsWith(".test.ts") && !name.endsWith(".d.ts"),
        ),
      ),
    )
  )
    .flat()
    .map((path) => relative(root, path).split(sep).join("/"))
    .filter((path) => /^\w+\/(?:[\w-]+\/)+?src\//.test(path))
    .filter(
      (path) =>
        !/\/(?:testing|test-support|testkit|node_modules|dist)\//.test(path),
    )
    .map(async (path) => ({
      path,
      text: await readFile(join(root, path), "utf8"),
    })),
);

/** How often each file calls it; its own definition is no call. */
function calls(name: string): Record<string, number> {
  const pattern = new RegExp(`(?<!function )\\b${name}\\(`, "g");
  return Object.fromEntries(
    sources
      .map(
        ({ path, text }) => [path, text.match(pattern)?.length ?? 0] as const,
      )
      .filter(([, count]) => count > 0)
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

const platform = "packages/platform/src/conversations";
const db = "packages/db/src";

const OPENED = "a post the conversation read before it opened the task";
const UNDER =
  "a post under what the conversation read before it opened the task";
const HANDED_ON =
  "a post the conversation read before it handed the request on";
const TOGETHER = "a reply taken together with the turn's own";
const ALONE = "a request alone is judged by who asked";

/** Each place that makes an input's origin, with a way for each time it does. */
const ORIGINS: Record<string, string[]> = {
  [`${platform}/conversation-tasks.ts`]: [OPENED],
  [`${platform}/conversation-routes.ts`]: [HANDED_ON],
  // A proposal started: its task, and the reply that started it.
  [`${platform}/task-proposal-start.ts`]: [UNDER, HANDED_ON],
  "packages/adapters/chat/slack/src/slack-session-handler.ts": [
    ALONE,
    TOGETHER,
  ],
  // The post of the person whose own session it is.
  "packages/platform/src/surface/own-account-work.ts": [ALONE],
  // The post the work that goes on was asked with.
  "packages/platform/src/surface/connection-wait-work.ts": [ALONE],
};

test("each place that gives a turn its posts has its way in the test that judges them", async () => {
  const ways = await readFile(join(root, WAYS_TEST), "utf8");
  expect(calls("messageOrigin")).toEqual(
    Object.fromEntries(
      Object.entries(ORIGINS).map(([path, named]) => [path, named.length]),
    ),
  );
  for (const way of Object.values(ORIGINS).flat()) expect(ways).toContain(way);
});

const LOOKED =
  "a post read in a channel a look-around run watches, before its session";
const LOOKED_TASK =
  "a post read in a channel a look-around run watches, before its proposal is started";
const DRAFTED =
  "a post the conversation read before it drafted a web message's task";

/** Each place that says what other turns read to write an input. */
const READ_BEFORE: Record<string, string> = {
  "packages/platform/src/routines/routine-pass.ts": LOOKED,
  [`${platform}/task-proposal-start.ts`]: LOOKED_TASK,
  [`${platform}/web-task-drafts.ts`]: DRAFTED,
};

test("each place that gives a turn what other turns read says who wrote it, by a way of the same test", async () => {
  const ways = await readFile(join(root, WAYS_TEST), "utf8");
  expect(
    sources
      .filter(({ text }) => /\breadBefore: \{ ?\n? *sources\b/.test(text))
      .map(({ path }) => path)
      .sort(),
  ).toEqual(Object.keys(READ_BEFORE).sort());
  for (const way of Object.values(READ_BEFORE)) expect(ways).toContain(way);
});

test("each place that names a post read beside a turn's own keeps who wrote it", () => {
  // The read tools name what they read; the second call names posts read
  // before, whose writers are kept, as do what other agents wrote back
  // and the agent's own earlier work.
  expect(calls("addDirectSources")).toEqual({
    [`${db}/conversations/conversation-read-tools.ts`]: 1,
    [`${platform}/channel-reads.ts`]: 1,
    [`${platform}/conversation-read-tools.ts`]: 2,
    [`${platform}/handoff-tool.ts`]: 1,
    [`${platform}/ports/conversation-read-tool-store.ts`]: 1,
    // What a DM's turns answered and read, their writers kept back then.
    [`${platform}/talk-record.ts`]: 1,
    [`${platform}/turn-work.ts`]: 1,
  });
  expect(calls("recordSlackPostAuthors")).toEqual({
    // The posts that answered what a session asked.
    [`${db}/conversations/answer-posts.ts`]: 1,
    // The posts a conversation's turn answers.
    [`${db}/conversations/conversation-call-store.ts`]: 1,
    // What its read tools read.
    [`${db}/conversations/conversation-read-tools.ts`]: 1,
    // A message heard and not answered yet.
    [`${db}/conversations/judgment-buffer.ts`]: 1,
    // What an introduction read of its channel.
    [`${db}/surface/channel-introduction-turns.ts`]: 1,
    // A session's own message and the replies taken together with it.
    [`${db}/surface/session-input-participation.ts`]: 1,
    // An earlier message of a session's thread whose file its agent opened.
    [`${db}/surface/thread-files.ts`]: 1,
  });
});

test("all four judgments read the writers from the one list", () => {
  const file = `${db}/sessions/attempt-requesters.ts`;
  const text = sources.find(({ path }) => path === file)?.text ?? "";
  expect(text.match(/of await voicesOf\(/g)).toHaveLength(4);
  expect(text.match(/\btext_authors\b/g)).toHaveLength(1);
  expect(
    sources
      .filter(
        ({ path, text }) =>
          path.startsWith(db) && /\b\w+\.text_?[aA]uthors\b/.test(text),
      )
      .map(({ path }) => path)
      .sort(),
  ).toEqual([
    // The list kept with what agents write each other, given whole to the turn
    // that hears it. They judge nothing.
    `${db}/handoffs/handed-session.ts`,
    `${db}/handoffs/handoff-rows.ts`,
    file,
    // The turns that carry another's list on, and the insert.
    `${db}/sessions/post-authors-since.ts`,
    `${db}/sessions/queued-turn.ts`,
    // Who to ask Slack about again, written back over `unknown` alone. It
    // judges nothing.
    `${db}/sessions/unconfirmed-authors.ts`,
  ]);
});
