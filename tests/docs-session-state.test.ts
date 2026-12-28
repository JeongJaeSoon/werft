import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SESSION_STATE } from "../packages/db/src/sessions/session-state.ts";

const DOC = readFileSync(
  join(import.meta.dir, "../docs/architecture/session-state.md"),
  "utf8",
);

/** The rows of the table under `heading`, their cells unquoted. */
function rowsUnder(heading: string): string[][] {
  const section = DOC.split(/^## /m).find((part) => part.startsWith(heading));
  if (section === undefined) throw new Error(`no section ${heading}`);
  return section
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .slice(2)
    .map((line) =>
      line
        .slice(1, -1)
        .split("|")
        .map((cell) => cell.trim().replaceAll("`", "")),
    );
}

test("the kinds in the document are the definition's", () => {
  expect(new Set(rowsUnder("다섯 종류").map(([kind]) => kind))).toEqual(
    new Set(Object.values(SESSION_STATE).map(({ kind }) => kind)),
  );
});

test("each way's answers in the document are the definition's", () => {
  expect(
    rowsUnder("길마다의 답").map(([item, _what, ...answers]) => [
      item,
      ...answers,
    ]),
  ).toEqual(
    Object.entries(SESSION_STATE).flatMap(([name, item]) =>
      item.kind === "session"
        ? [[name, item.restart, item.carry, item.fork, item.handoff]]
        : [],
    ),
  );
});
