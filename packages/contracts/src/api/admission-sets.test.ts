import { expect, test } from "bun:test";
import {
  CLOSING_ADMISSION_STATES,
  ENDED_ADMISSION_STATES,
  FINAL_ADMISSION_STATES,
  HALTED_ADMISSION_STATES,
  LISTED_ENDED_ADMISSION_STATES,
  LISTED_OPEN_ADMISSION_STATES,
  MOVING_ADMISSION_STATES,
  QUIET_ADMISSION_STATES,
} from "./admission-sets.ts";
import { ADMISSION_STATE_VALUES } from "./session.ts";

test("a session is under the ended tab or open, never both or neither", () => {
  expect(
    [...LISTED_ENDED_ADMISSION_STATES, ...LISTED_OPEN_ADMISSION_STATES].sort(),
  ).toEqual([...ADMISSION_STATE_VALUES].sort());
});

// Each copy's values as it spelled them out before the list took its place.
test.each([
  [
    "contracts ENDED_ADMISSION_STATES",
    ["stopping", "stopped", "closing", "closed"],
    ENDED_ADMISSION_STATES,
  ],
  [
    "a terminate that tells the thread",
    ["closing", "closed", "stopping", "stopped"],
    ENDED_ADMISSION_STATES,
  ],
  [
    "the console's admin stop, agent stop and zero budget",
    ["stopping", "stopped", "closing", "closed"],
    ENDED_ADMISSION_STATES,
  ],
  [
    "db CLOSING_ADMISSION_STATES",
    ["closing", "closed"],
    CLOSING_ADMISSION_STATES,
  ],
  [
    "platform CLOSED_WORK_ADMISSION_STATES",
    ["closing", "closed"],
    CLOSING_ADMISSION_STATES,
  ],
  ["the scheduler's kept workspaces", ["closed"], FINAL_ADMISSION_STATES],
  [
    "a refused push",
    ["closed", "stopping", "stopped", "paused", "pausing"],
    [...FINAL_ADMISSION_STATES, ...HALTED_ADMISSION_STATES],
  ],
  [
    "stopped work",
    ["stopping", "stopped", "pausing", "paused"],
    HALTED_ADMISSION_STATES,
  ],
  [
    "the session commands' focus",
    ["pausing", "resuming", "stopping"],
    MOVING_ADMISSION_STATES,
  ],
  [
    "the session list's admission word",
    ["active", "closed"],
    QUIET_ADMISSION_STATES,
  ],
])("%s holds the states it held", (_copy, held, list) => {
  expect<string[]>([...list].sort()).toEqual([...held].sort());
});
