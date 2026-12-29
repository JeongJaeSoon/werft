import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "..");

/** The files that name the share table, and what each does with it. */
const NAMING = {
  "access-control/approval-wait-recipients.ts":
    "asks as stored: handed work asks its person alone",
  "access-control/person-columns.ts": "says what its person columns hold",
  "access-control/requester-locks.ts": "locks the row",
  "access-control/schema.ts": "declares the table",
  "access-control/session-shares.ts": "holds readScope and the share's writes",
  "access-control/session-team.ts":
    "asks when a share was last opened to the team: never after handed work was made",
  "access-control/start-share.ts": "writes a new session's",
  "migration-safety.ts": "names the table",
  "sessions/cleanup-purge.ts": "deletes the row",
  "sessions/cleanup-tables.ts": "names the table",
  "sessions/private-channel-scope.ts":
    "moves the stored scope with its channel's kind",
  "sessions/request-places.ts":
    "repeats a kept choice on the session's own row",
  "sessions/session-state.ts": "names the table",
};

test("a session's share scope is read through readScope", () => {
  const naming = readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .filter(
      (file) =>
        file.endsWith(".ts") &&
        !file.endsWith(".test.ts") &&
        !file.startsWith("testing/"),
    )
    .filter((file) =>
      /\bsession_shares\b|\bsessionShares\b/.test(
        readFileSync(join(SRC, file), "utf8"),
      ),
    );
  expect(naming.sort()).toEqual(Object.keys(NAMING).sort());
});
