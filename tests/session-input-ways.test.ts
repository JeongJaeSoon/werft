// Every place that writes a message into a session already there. Work a person
// moved to a code channel takes what is asked for elsewhere only while no one
// from outside is in that channel, so a new place is red until it is listed
// with who judges that, or with why it cannot reach such work.
import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { typescriptFiles } from "./typescript-files.ts";

const root = join(import.meta.dir, "..");

const JUDGED = "asks keptFromCodeChannel right before it writes";

const DM_WORK = "work of a DM is its person's alone, and none of it is moved";

/** A reason for each time the file writes. */
const PLACES: Record<string, string[]> = {
  "packages/platform/src/conversations/conversation-routes.ts": [JUDGED],
  // A proposal started into work its thread has already.
  "packages/platform/src/conversations/task-proposal-start.ts": [JUDGED],
  // A routine's run into its thread's work.
  "packages/platform/src/routines/routine-pass.ts": [JUDGED],
  // What a routine's run left undone, asked for by whoever pressed its button.
  "apps/control-host/src/wiring/slack-run-continue.ts": [JUDGED],
  "packages/platform/src/conversations/web-tasks.ts": [DM_WORK],
  "packages/platform/src/conversations/dm-moves.ts": [DM_WORK, DM_WORK],
  "packages/adapters/chat/slack/src/slack-session-handler.ts": [
    "createSlackCodeChannelInput is before it",
  ],
  "packages/platform/src/conversations/thread-sessions.ts": [
    "the router the places here write through",
  ],
  "packages/platform/src/conversations/thread-work.ts": [
    "the routine pass judges before it calls it",
  ],
  "packages/platform/src/handoffs/handoff-pass.ts": [
    "the receiver's session has no thread to move",
    "the giver's session hears of the work it handed on itself",
    "the assistant's session is its person's own, with no thread to move",
  ],
  "packages/platform/src/handoffs/assistant-drafts-part.ts": [
    "its person saw who reads there and sent it, or reads there alone",
  ],
  "packages/platform/src/surface/own-account-work.ts": [
    "a person's own session has no thread to move",
  ],
  "packages/platform/src/surface/web-own-account.ts": [
    "a person's own session has no thread to move",
  ],
  "packages/platform/src/surface/connection-wait-work.ts": [JUDGED],
  "apps/control-host/src/api/routes/sessions/sessions.ts": [
    "a person or a key writes to the session it may see",
  ],
};

const WRITES =
  /\.appendMessage\(|\b(?:threads|threadSessions)\.append\(|(?<!function )\bcontinueThreadWork\(/g;

test("each place that writes into a session there says who judges its code channel", async () => {
  const paths = (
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
    .filter((path) => !/\/(?:testing|testkit|node_modules|dist)\//.test(path));
  const found: Record<string, number> = {};
  for (const path of paths) {
    const text = await readFile(join(root, path), "utf8");
    const writes = text.match(WRITES)?.length ?? 0;
    if (writes > 0) found[path] = writes;
    if (PLACES[path]?.includes(JUDGED)) {
      expect(text).toContain("keptFromCodeChannel(");
    }
  }
  expect(found).toEqual(
    Object.fromEntries(
      Object.entries(PLACES).map(([path, ways]) => [path, ways.length]),
    ),
  );
});
