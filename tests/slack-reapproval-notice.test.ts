import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BOT_SCOPES, SLACK_FEATURES } from "@werft-ai/contracts";
import {
  FRAGMENT_DIR,
  fragmentNames,
  parseSections,
} from "../.github/scripts/changelog-release.ts";

// A bot scope an agent app is newly asked for leaves every installed app
// waiting for a person's approval in Slack, so the upgrade has to say so:
// an entry under "운영자가 꼭 할 일" names the scope and the approval. Release
// notes that shipped keep theirs in CHANGELOG.md.

const repo = join(import.meta.dir, "..");

/** What v0.6.16 asked for. Never add to it: a new scope takes a notice. */
const ASKED_IN_V0_6_16 = [
  "assistant:write",
  "app_mentions:read",
  "chat:write",
  "chat:write.customize",
  "im:history",
  "channels:history",
  "groups:history",
  "channels:read",
  "groups:read",
  "users:read",
  "channels:join",
  "groups:write",
  "reactions:write",
  "im:write",
];

const entriesOf = (text: string) => text.split(/^- /m).slice(1);

/** The scopes no upgrade note tells an operator to approve again for. */
function withoutNotice(scopes: readonly string[], entries: readonly string[]) {
  return scopes.filter(
    (scope) =>
      !ASKED_IN_V0_6_16.includes(scope) &&
      !entries.some(
        (entry) =>
          entry.includes(`\`${scope}\``) && /다시 승인|재승인/.test(entry),
      ),
  );
}

test("every bot scope asked for since v0.6.16 has an upgrade note about approving again", () => {
  const read = (path: string) => readFileSync(join(repo, path), "utf8");
  const pending = fragmentNames(repo).flatMap((name) =>
    entriesOf(
      parseSections(read(join(FRAGMENT_DIR, name)), name)
        .get("운영자가 꼭 할 일")
        ?.join("\n") ?? "",
    ),
  );
  expect(
    withoutNotice(BOT_SCOPES, [...entriesOf(read("CHANGELOG.md")), ...pending]),
  ).toEqual([]);
});

test("the architecture doc's table lists every feature with exactly its scopes", () => {
  const doc = readFileSync(
    join(repo, "docs/architecture/slack-app-permissions.md"),
    "utf8",
  );
  const table = doc.split(/<!-- features:(?:begin|end) -->/)[1] ?? "";
  const named = (cell = "") =>
    [...cell.matchAll(/`([^`]+)`/g)].map((match) => match[1]);
  const rows = table
    .split("\n")
    .filter((line) => line.startsWith("| `"))
    .map((line) => line.split("|"))
    .map((cells) => [named(cells[1])[0], named(cells[3])]);
  expect(rows).toEqual(
    Object.entries(SLACK_FEATURES).map(([id, { scopes }]) => [id, [...scopes]]),
  );
});

test("a note counts only when one entry names the scope and the approval", () => {
  const scopes = ["chat:write", "files:read"];
  const noted = (text: string) => withoutNotice(scopes, entriesOf(text));
  expect(noted("- 앱마다 다시 승인한다. `files:read`를 새로 묻는다.")).toEqual(
    [],
  );
  expect(
    noted("- `files:read`를 새로 묻는다.\n  - 앱마다 다시 승인한다."),
  ).toEqual([]);
  expect(
    noted("- `files:read`를 새로 묻는다.\n- 앱마다 다시 승인한다."),
  ).toEqual(["files:read"]);
  expect(noted("")).toEqual(["files:read"]);
});
