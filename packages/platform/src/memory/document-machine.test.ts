import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  type AgentId,
  MEMORY_ACCESS_VALUES,
  type MemoryAccess,
} from "@werft-ai/contracts";
import {
  MEMORY_FILE_EVENTS,
  MEMORY_FILE_STATES,
  type MemoryFileMove,
  memoryFileMove,
  memoryHarvestRefusal,
} from "./document-machine.ts";

const shown = (move: MemoryFileMove) =>
  "refused" in move
    ? "refused"
    : "current" in move
      ? `${move.to}, ${move.current}`
      : move.to;

// docs/architecture/state-machines.md, "5. 기억 파일", read cell by cell.
function documentedTable(): string {
  const doc = readFileSync(
    new URL("../../../../docs/architecture/state-machines.md", import.meta.url),
    "utf8",
  );
  const section = doc.slice(doc.indexOf("## 5. 기억 파일"));
  const rows = section
    .slice(section.indexOf("### 전이 표"), section.indexOf("### 막을 전이"))
    .split("\n")
    .filter((line) => line.startsWith("|") && !line.startsWith("| ---"))
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim().replaceAll("`", "")),
    );
  const [header, ...body] = rows;
  if (!header) throw new Error("the memory file table is missing");
  const events = header.slice(1);
  return body
    .flatMap(([state, ...cells]) =>
      cells.map(
        (cell, i) =>
          `${state} ${events[i]}: ${cell === "거절" ? "refused" : cell}`,
      ),
    )
    .join("\n");
}

const CODE_EVENTS = new Set([
  "harvest_clean",
  "harvest_quarantined",
  "harvest_delete",
  "source_deleted",
]);

describe("a memory file's states", () => {
  test("every state and event, as the table says", () => {
    const cells = MEMORY_FILE_STATES.flatMap((state) =>
      MEMORY_FILE_EVENTS.map(
        (event) => `${state} ${event}: ${shown(memoryFileMove(state, event))}`,
      ),
    );
    expect(cells.join("\n")).toBe(documentedTable());
  });

  test("no code event makes a held revision current, and only a purge or a deleted source removes the file", () => {
    for (const state of MEMORY_FILE_STATES) {
      for (const event of MEMORY_FILE_EVENTS) {
        const move = memoryFileMove(state, event);
        if (CODE_EVENTS.has(event) && "current" in move) {
          expect(move.current, `${state} ${event}`).not.toBe("released");
        }
        if ("to" in move && move.to === "absent") {
          expect(["purge", "source_deleted"]).toContain(event);
        }
      }
    }
  });

  test("a purged file is not brought back by a person", () => {
    expect(memoryFileMove("absent", "revert")).toEqual({ refused: true });
    expect(memoryFileMove("absent", "release")).toEqual({ refused: true });
  });
});

describe("whether a turn may hand its files in", () => {
  const agent = "11111111-1111-4111-8111-111111111111" as AgentId;
  const other = "22222222-2222-4222-8222-222222222222" as AgentId;
  const turnLevels: (MemoryAccess | null)[] = [null, ...MEMORY_ACCESS_VALUES];

  test("every agent setting, ceiling, turn judgment, session agent and attempt, handed the folder or not", () => {
    for (const agentAccess of MEMORY_ACCESS_VALUES) {
      for (const ceiling of MEMORY_ACCESS_VALUES) {
        for (const turnAccess of turnLevels) {
          for (const sessionAgentId of [agent, other, null]) {
            for (const mounted of [true, false]) {
              const got = memoryHarvestRefusal({
                agentId: agent,
                sessionAgentId,
                agentAccess,
                ceiling,
                turnAccess,
                mounted,
              });
              const want =
                sessionAgentId !== agent
                  ? "other_agent"
                  : agentAccess === "off" || ceiling === "off"
                    ? "memory_off"
                    : !mounted
                      ? "memory_not_mounted"
                      : agentAccess === "read_write" &&
                          ceiling === "read_write" &&
                          turnAccess === "read_write"
                        ? null
                        : "turn_not_read_write";
              expect(
                got,
                `${agentAccess} ${ceiling} ${turnAccess} ${sessionAgentId} ${mounted}`,
              ).toBe(want);
            }
          }
        }
      }
    }
  });

  test("an attempt that was handed no folder hands nothing in, though the setting, the ceiling and the turn all say read-write", () => {
    const handsIn = (
      mounted: boolean,
      turnAccess: MemoryAccess | null = "read_write",
      agentAccess: MemoryAccess = "read_write",
    ) =>
      memoryHarvestRefusal({
        agentId: agent,
        sessionAgentId: agent,
        agentAccess,
        ceiling: "read_write",
        turnAccess,
        mounted,
      });
    expect(handsIn(true)).toBeNull();
    expect(handsIn(false)).toBe("memory_not_mounted");
    expect(handsIn(false, "read_only")).toBe("memory_not_mounted");
    expect(handsIn(false, null)).toBe("memory_not_mounted");
    expect(handsIn(false, "read_write", "off")).toBe("memory_off");
  });

  test("a read-write turn is closed by a setting or a ceiling that is read-only when it hands in, whatever it was judged", () => {
    const handsIn = (agentAccess: MemoryAccess, ceiling: MemoryAccess) =>
      memoryHarvestRefusal({
        agentId: agent,
        sessionAgentId: agent,
        agentAccess,
        ceiling,
        turnAccess: "read_write",
        mounted: true,
      });
    expect(handsIn("read_write", "read_write")).toBeNull();
    expect(handsIn("read_only", "read_write")).toBe("turn_not_read_write");
    expect(handsIn("read_write", "read_only")).toBe("turn_not_read_write");
  });
});
