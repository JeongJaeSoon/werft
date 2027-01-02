import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { typescriptFiles } from "./typescript-files.ts";

// Whether a turn holds what a package update closed to guests says is judged
// in one place, `updatesToldTurn` of `packages/db/src/sessions/update-work.ts`.
// Every place that starts work, proposes it, hands it on or puts words in a
// session is listed here with how it asks that, or why it has nothing to ask.
// A new one fails this test until it is listed.

const root = join(import.meta.dir, "..");
const PLATFORM = "packages/platform/src";
const DB = "packages/db/src";

/** It asks the judgment, by one of these, of the turn whose words it takes. */
const ASKS =
  /channelReads\.standing\(|talkReading\(|webTaskCarried\(|takeWords\(|updatesHeld\(|updatesToldTurn\(|turnToldOfUpdate\(|updateWorkClosedToGuests\(/;

const HANDS_WORDS_ON =
  /\.createSession\(|\.appendMessage\(|\bopenThreadTask\(|\bcontinueThreadWork\(|\bthreads\.(?:open|append)\(|INSERT INTO (?:task|routine)_proposals|insert\((?:agentHandoffs|taskProposals|routineProposals)\)/g;

/** How many times each file does, and "asks", or why it need not. */
const PLACES: Record<string, [number, "asks" | (string & {})]> = {
  [`${PLATFORM}/conversations/conversation-tasks.ts`]: [3, "asks"],
  [`${PLATFORM}/conversations/task-proposal-start.ts`]: [3, "asks"],
  [`${PLATFORM}/conversations/web-tasks.ts`]: [2, "asks"],
  [`${PLATFORM}/conversations/dm-moves.ts`]: [3, "asks"],
  [`${PLATFORM}/conversations/conversation-routes.ts`]: [1, "asks"],
  [`${DB}/conversations/task-proposals.ts`]: [2, "asks"],
  [`${DB}/conversations/look-around-proposals.ts`]: [1, "asks"],
  [`${DB}/handoffs/handoff-store.ts`]: [
    1,
    "the hand-off tools judge its turn, and its receiver takes the giver's words as it is opened (handed-session.ts)",
  ],
  [`${PLATFORM}/handoffs/handoff-pass.ts`]: [
    4,
    "the acceptance takes the words of the giver, or of what came back",
  ],
  [`${PLATFORM}/handoffs/assistant-drafts-part.ts`]: [
    2,
    "the acceptance takes the words of the session that sends it",
  ],
  [`${PLATFORM}/conversations/thread-sessions.ts`]: [
    2,
    "passes on what its caller judged",
  ],
  [`${PLATFORM}/conversations/thread-work.ts`]: [
    3,
    "passes on what its caller judged",
  ],
  [`${PLATFORM}/routines/routine-pass.ts`]: [
    2,
    "the acceptance takes the updates its routine was made of, which it says by its actor (handed-participation.ts)",
  ],
  // What the routine it makes is made of is read from its proposing turn.
  [`${DB}/routines/routine-proposal-starts.ts`]: [1, "asks"],
  [`${PLATFORM}/routines/person-routine-pass.ts`]: [
    1,
    "the words its person read and started, in a session of theirs alone",
  ],
  [`${PLATFORM}/sessions/session-forks.ts`]: [
    1,
    "holds what the session it forks does, which is asked through the fork",
  ],
  [`${PLATFORM}/surface/connection-wait-work.ts`]: [
    1,
    "the session goes on with its own work",
  ],
  [`${PLATFORM}/surface/own-account-work.ts`]: [2, "a person's own words"],
  [`${PLATFORM}/surface/web-own-account.ts`]: [2, "a person's own words"],
  "apps/control-host/src/api/routes/sessions/sessions.ts": [
    2,
    "the caller's own words",
  ],
  "apps/control-host/src/wiring/github-mentions.ts": [
    1,
    "words read on GitHub, and a goal written from those alone",
  ],
  "apps/control-host/src/wiring/slack-run-continue.ts": [
    1,
    "the session goes on with its own work",
  ],
};

const sources = async () => {
  const roots = ["apps", "packages", "packages/adapters"].flatMap((group) =>
    readdirSync(join(root, group)).map((name) => join(root, group, name)),
  );
  const found = await Promise.all(
    roots.map((directory) =>
      typescriptFiles(directory, (name) => !/\.test\.tsx?$/.test(name)).catch(
        () => [],
      ),
    ),
  );
  return [...new Set(found.flat())]
    .map((file) => file.slice(root.length + 1))
    .filter(
      (path) =>
        path.includes("/src/") && !/\/(testing|test-support)\//.test(path),
    )
    .map((path) => ({ path, text: readFileSync(join(root, path), "utf8") }));
};

test("every place that hands a turn's words on asks whether the turn holds a package update's, or is listed with why not", async () => {
  const files = await sources();
  const found = files.flatMap(({ path, text }) => {
    const times = text.match(HANDS_WORDS_ON)?.length ?? 0;
    return times === 0 ? [] : [[path, times] as const];
  });
  expect(Object.fromEntries(found)).toEqual(
    Object.fromEntries(
      Object.entries(PLACES).map(([path, [times]]) => [path, times]),
    ),
  );
  for (const { path, text } of files) {
    if (PLACES[path]?.[1] === "asks") expect(text, path).toMatch(ASKS);
  }
});

test("what a turn was told of the agent's other work is read where listed alone", async () => {
  const reading = (await sources())
    .filter(({ text }) => /agent_work_reads|agentWorkReads/.test(text))
    .map(({ path }) => path)
    .sort();
  expect(reading).toEqual(
    [
      `${DB}/sessions/update-work.ts`,
      `${DB}/conversations/work-reads.ts`,
      `${DB}/conversations/schema-work-reads.ts`,
      // A turn that goes on from another takes its reads as they are.
      `${DB}/conversations/handoff-wakes.ts`,
      // What a turn left unsaid is not handed on where it was told of any.
      `${DB}/conversations/input-texts.ts`,
      // Whether there is any at all, whatever it is of.
      `${DB}/conversations/conversation-read-tools.ts`,
      `${DB}/conversations/web-task-drafts.ts`,
      `${DB}/surface/earlier-work.ts`,
      `${DB}/handoffs/own-account-reads.ts`,
      // Whether those a handed answer goes back to may each see that work.
      `${DB}/conversations/handed-answer-readers.ts`,
      // Where a post not listed can be of, for a turn told of any.
      `${DB}/conversations/conversation-turns.ts`,
      `${DB}/conversations/deleted-sources.ts`,
      // Lists of tables.
      `${DB}/migration-safety.ts`,
      `${DB}/monitoring/words-open.ts`,
      `${DB}/sessions/cleanup-tables.ts`,
      `${DB}/sessions/session-state.ts`,
    ].sort(),
  );
});
