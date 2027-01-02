import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  ADMISSION_EVENTS,
  ADMISSION_MOVES,
  ADMISSION_TARGETS,
} from "./admission-machine.ts";

const sorted = (targets: Record<string, Iterable<string>>) =>
  Object.fromEntries(
    Object.entries(targets).map(([cause, states]) => [
      cause,
      [...states].sort(),
    ]),
  );

const isEvent = (cause: string) =>
  (ADMISSION_EVENTS as readonly string[]).includes(cause);

const targetsOf = (events: boolean) =>
  sorted(
    Object.fromEntries(
      Object.entries(ADMISSION_TARGETS).filter(
        ([cause]) => isEvent(cause) === events,
      ),
    ),
  );

test("an event writes the states its cells of the table move a session into, and no other", () => {
  const moved: Record<string, Set<string>> = {};
  for (const [from, cells] of Object.entries(ADMISSION_MOVES)) {
    for (const [event, cases] of Object.entries(cells)) {
      for (const move of cases ?? []) {
        if ("to" in move && move.to !== from) {
          moved[event] ??= new Set();
          moved[event].add(move.to);
        }
      }
    }
  }
  expect(targetsOf(true)).toEqual(sorted(moved));
});

test("the platform's own ways write the states the document gives them", () => {
  const doc = readFileSync(
    new URL("./admission-machine.transitions.md", import.meta.url),
    "utf8",
  );
  const named = doc
    .slice(doc.indexOf("## 표에 없는 것"))
    .matchAll(/^\| `(\w+)` \| ([^|]+) \|/gm);
  const ways = Object.fromEntries(
    [...named].map(([, cause = "", states = ""]) => [
      cause,
      states.replaceAll("`", "").trim().split(", "),
    ]),
  );
  expect(targetsOf(false)).toEqual(sorted(ways));
});
