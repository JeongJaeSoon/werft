import { describe, expect, test } from "bun:test";
import type {
  AuthorizationRequest,
  RoutineLocalTime,
} from "@werft-ai/contracts";
import { callerFor } from "../access-control/policy.ts";
import type { StartingRoutine } from "./ports/session-unit-of-work.ts";
import { sessionReads } from "./session-reads.ts";

/*
 * A turn or a session names the routine that opened it only to who may read
 * its agent, and only they learn that it was deleted.
 */

const routine = (agentId: string, deleted = false): StartingRoutine => ({
  id: `routine-${agentId}`,
  name: `${agentId} build`,
  nameShownTo: null,
  agentId,
  scheduleText: "Daily",
  schedule: { kind: "daily", time: "09:00" as RoutineLocalTime },
  timeZone: "Asia/Seoul",
  deleted,
});

const routines = [
  routine("open"),
  routine("hidden"),
  routine("open", true),
  routine("hidden", true),
  null, // not found in this workspace
  undefined, // a person's turn, or one with no requester
];

const WITHHELD = { withheld: true };

function readsOf(starting: typeof routines) {
  const asked: string[] = [];
  const items = starting.map((startingRoutine, index) => ({
    turn_id: String(index + 1),
    message: "build it",
    ...(startingRoutine !== undefined && { startingRoutine }),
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
      catalog: { repositories: {} },
      reader: {
        listTurns: async () => ({ items, next_cursor: null }),
        getTurn: async (_owner: string, _session: string, turnId: string) =>
          items[Number(turnId) - 1],
        listSessions: async () => ({ items, next_cursor: null }),
      },
    } as never,
    { runtimeFor: () => null } as never,
  );
  return { reads, asked };
}

const caller = callerFor(
  { kind: "user", id: "person", workspaceId: "workspace" } as never,
  { kind: "web" },
  "request",
);

describe("a turn's routine", () => {
  const expected = [
    { id: "routine-open", name: "open build" },
    WITHHELD,
    { deleted: true },
    WITHHELD,
    WITHHELD,
    null,
  ];

  test("is shown in a list by what its reader may know", async () => {
    const { reads, asked } = readsOf(routines);
    const page = await reads.listTurns(caller, "session", { limit: 10 });
    expect(page.items.map((turn) => turn.routine)).toEqual(expected as never);
    expect(page.items.some((turn) => "startingRoutine" in turn)).toBe(false);
    expect(JSON.stringify(page)).not.toContain("hidden");
    expect(asked.sort()).toEqual(["hidden", "open"]);
  });

  test("is judged the same for one turn", async () => {
    const { reads } = readsOf(routines);
    for (const [index, shown] of expected.entries()) {
      const turn = await reads.getTurn(caller, "session", String(index + 1));
      expect(turn.routine).toEqual(shown as never);
      expect("startingRoutine" in turn).toBe(false);
    }
  });
});

test("a session says its routine was deleted only to who may read its agent", async () => {
  const { reads } = readsOf(routines);
  const page = await reads.listSessions(caller, { limit: 10 } as never);
  expect(
    page.items.map((item) => [item.routine_source, item.routine_deleted]),
  ).toEqual([
    [
      { id: "routine-open", name: "open build", schedule_text: "Daily" },
      undefined,
    ],
    [{ withheld: true }, undefined],
    [{ withheld: true }, true],
    [{ withheld: true }, undefined],
    [{ withheld: true }, undefined],
    [null, undefined],
  ]);
  // When it runs is told where its name is, and nowhere else.
  expect(page.items.map((item) => item.routine_schedule)).toEqual([
    {
      schedule: { kind: "daily", time: "09:00" },
      time_zone: "Asia/Seoul",
    },
    ...Array(5).fill(undefined),
  ]);
});
