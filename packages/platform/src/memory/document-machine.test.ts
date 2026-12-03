import { describe, expect, test } from "bun:test";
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

// The table in docs/architecture/state-machines.md, "기억 파일", cell by cell.
const TABLE = `
absent harvest_clean: active, written
absent harvest_quarantined: quarantined, kept
absent harvest_delete: refused
absent release: refused
absent revert: refused
absent purge: refused
absent source_deleted: refused
active harvest_clean: active, written
active harvest_quarantined: active, kept
active harvest_delete: deleted, kept
active release: active, released
active revert: active, written
active purge: absent
active source_deleted: absent
quarantined harvest_clean: active, written
quarantined harvest_quarantined: quarantined, kept
quarantined harvest_delete: refused
quarantined release: active, released
quarantined revert: refused
quarantined purge: absent
quarantined source_deleted: absent
deleted harvest_clean: active, written
deleted harvest_quarantined: deleted, kept
deleted harvest_delete: refused
deleted release: active, released
deleted revert: active, written
deleted purge: absent
deleted source_deleted: absent
`.trim();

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
    expect(cells.join("\n")).toBe(TABLE);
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

  test("every agent setting, ceiling, turn judgment and session agent", () => {
    for (const agentAccess of MEMORY_ACCESS_VALUES) {
      for (const ceiling of MEMORY_ACCESS_VALUES) {
        for (const turnAccess of turnLevels) {
          for (const sessionAgentId of [agent, other, null]) {
            const got = memoryHarvestRefusal({
              agentId: agent,
              sessionAgentId,
              agentAccess,
              ceiling,
              turnAccess,
            });
            const want =
              sessionAgentId !== agent
                ? "other_agent"
                : agentAccess === "off" || ceiling === "off"
                  ? "memory_off"
                  : turnAccess !== "read_write"
                    ? "turn_not_read_write"
                    : null;
            expect(
              got,
              `${agentAccess} ${ceiling} ${turnAccess} ${sessionAgentId}`,
            ).toBe(want);
          }
        }
      }
    }
  });
});
