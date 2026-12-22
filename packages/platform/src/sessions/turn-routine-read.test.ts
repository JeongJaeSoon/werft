import { describe, expect, test } from "bun:test";
import type { AuthorizationRequest } from "@werft-ai/contracts";
import { callerFor } from "../access-control/policy.ts";
import type { StartingRoutine } from "./ports/session-unit-of-work.ts";
import { sessionReads } from "./session-reads.ts";

/* A turn names the routine that opened it only to who may read its agent. */

const OPEN = { id: "routine-1", name: "nightly build", agentId: "open" };
const HIDDEN = { id: "routine-2", name: "secret plan", agentId: "hidden" };

function readsOf(routines: (StartingRoutine | null | undefined)[]) {
  const asked: string[] = [];
  const items = routines.map((routine, index) => ({
    turn_id: String(index + 1),
    ...(routine !== undefined && { startingRoutine: routine }),
  }));
  const reads = sessionReads(
    {
      authorization: {
        authorize: async ({ action, resource }: AuthorizationRequest) => {
          if (action !== "agent.read") return { outcome: "allow" };
          asked.push(String(resource.id));
          return { outcome: resource.id === "open" ? "allow" : "deny" };
        },
      },
      reader: {
        listTurns: async () => ({ items, next_cursor: null }),
        getTurn: async (_owner: string, _session: string, turnId: string) =>
          items[Number(turnId) - 1],
      },
    } as never,
    {} as never,
  );
  return { reads, asked };
}

const caller = callerFor(
  { kind: "user", id: "person", workspaceId: "workspace" } as never,
  { kind: "web" },
  "request",
);
const withScheduleText = (routine: typeof OPEN) => ({
  ...routine,
  scheduleText: "Daily",
});

describe("a turn's routine", () => {
  const routines = [
    withScheduleText(OPEN),
    withScheduleText(HIDDEN),
    null, // deleted, or another workspace's
    undefined, // not a routine's turn
    withScheduleText(OPEN),
  ];
  const expected = [
    { id: OPEN.id, name: OPEN.name },
    null,
    null,
    null,
    { id: OPEN.id, name: OPEN.name },
  ];

  test("is named in a list only where its agent may be read", async () => {
    const { reads, asked } = readsOf(routines);
    const page = await reads.listTurns(caller, "session", { limit: 10 });
    expect(page.items.map((turn) => turn.routine)).toEqual(expected);
    expect(page.items.some((turn) => "startingRoutine" in turn)).toBe(false);
    expect(JSON.stringify(page)).not.toContain(HIDDEN.name);
    expect(asked.sort()).toEqual(["hidden", "open"]);
  });

  test("is judged the same for one turn", async () => {
    const { reads } = readsOf(routines);
    for (const [index, routine] of expected.entries()) {
      const turn = await reads.getTurn(caller, "session", String(index + 1));
      expect(turn.routine).toEqual(routine);
      expect("startingRoutine" in turn).toBe(false);
    }
  });
});
