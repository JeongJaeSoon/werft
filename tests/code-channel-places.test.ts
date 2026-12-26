// Every place words of work in a code channel can go, held to the tables in
// `docs/architecture/code-channels.md`: a new one is red until someone wrote
// there what goes out by it and what judges who reads it.
import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createSlackCodeChannelApi } from "../packages/adapters/chat/slack/src/slack-code-channel-api.ts";
import { CODE_CHANNEL_OUTBOX_PLACES } from "../packages/platform/src/surface/ports/code-channel-store.ts";
import { DIRECT_SLACK_WRITE, uses } from "./slack-writers.ts";

const guide = await readFile(
  join(import.meta.dir, "../docs/architecture/code-channels.md"),
  "utf8",
);

/** The rows of one table: its first cell's code, and the cells after it. */
function rowsOf(table: string): [string, string[]][] {
  const [, body = ""] =
    guide.match(
      new RegExp(`<!-- ${table}:start -->([\\s\\S]*?)<!-- ${table}:end -->`),
    ) ?? [];
  return [...body.matchAll(/^\| `([^`]+)` \| (.+) \|$/gm)].map(
    ([, name = "", cells = ""]) => [name, cells.split(" | ")],
  );
}

const named = (table: string) =>
  rowsOf(table)
    .map(([name]) => name)
    .sort();

test("each kind of outbox row is in the table as the code judges it", () => {
  const said = { held: "판정함", elsewhere: "가지 않음" } as const;
  expect(rowsOf("outbox").map(([kind, [judged]]) => [kind, judged])).toEqual(
    Object.entries(CODE_CHANNEL_OUTBOX_PLACES).map(([kind, place]) => [
      kind,
      said[place],
    ]),
  );
});

test("each file that writes in Slack past the outbox is in the table", () => {
  expect(named("direct")).toEqual(Object.keys(uses(DIRECT_SLACK_WRITE)).sort());
});

test("each call made for a code channel is in the table", () => {
  expect(named("api")).toEqual(Object.keys(createSlackCodeChannelApi()).sort());
});

test("each row says what goes out and what judges it", () => {
  for (const table of ["outbox", "direct", "api"]) {
    for (const [name, cells] of rowsOf(table)) {
      expect([name, cells.length, cells.every((cell) => cell.trim())]).toEqual([
        name,
        2,
        true,
      ]);
    }
  }
});
