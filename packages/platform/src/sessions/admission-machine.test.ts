import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { ADMISSION_MOVES } from "./admission-machine.ts";

/** Every "state event" with the lines its cell has in admission-machine.transitions.md. */
function documented(): Record<string, string[]> {
  const doc = readFileSync(
    new URL("./admission-machine.transitions.md", import.meta.url),
    "utf8",
  );
  const cells: Record<string, string[]> = {};
  const table = doc.slice(
    doc.indexOf("## 전이 표"),
    doc.indexOf("## 모든 칸에 걸리는 것"),
  );
  for (const section of table.split("### ").slice(1)) {
    const [state, , , , ...lines] = section.trim().split("\n");
    let events: string[] = [];
    for (const line of lines) {
      const [first = "", ...rest] = line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim().replaceAll("`", ""));
      const named = first !== "";
      if (named) {
        events = first.split(", ");
      }
      for (const event of events) {
        const key = `${state} ${event}`;
        if (named && key in cells) throw new Error(`${key} is there twice`);
        cells[key] = [...(cells[key] ?? []), rest.join(" | ")];
      }
    }
  }
  return cells;
}

test("the document holds the same cell as the table for every state and event", () => {
  const table = Object.fromEntries(
    Object.entries(ADMISSION_MOVES).flatMap(([state, cells]) =>
      Object.entries(cells).map(([event, cases]) => [
        `${state} ${event}`,
        cases?.map((move, i) => {
          const when = move.when?.join(", ") ?? (i === 0 ? "" : "그 밖");
          return "refused" in move
            ? `${when} | 거절 ${move.refused} |  | `
            : `${when} | ${move.to} | ${(move.receipts ?? []).join(", ")} | ${move.told ?? ""}`;
        }) ?? [" | 일어나지 않음 |  | "],
      ]),
    ),
  );
  expect(documented()).toEqual(table);
});
