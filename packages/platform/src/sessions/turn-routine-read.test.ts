import { describe, expect, test } from "bun:test";
import type {
  AuthorizationRequest,
  RoutineLocalTime,
} from "@werft-ai/contracts";
import { companyRules } from "@werft-ai/testkit/company-rules";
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

function readsOf(starting: typeof routines, more: object[] = []) {
  const asked: string[] = [];
  const items = [
    ...starting.map((startingRoutine, index) => ({
      turn_id: String(index + 1),
      message: "build it",
      ...(startingRoutine !== undefined && { startingRoutine }),
    })),
    ...more,
  ];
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
      rulesOf: async () => companyRules({ name: "Customer", regex: /C-\d+/g }),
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

test("[보안] whoever wrote a routine's name alone reads it as written, in a turn and a session", async () => {
  const named = (nameShownTo: string | null) => ({
    ...routine("open"),
    name: "C-1234 digest",
    nameShownTo,
  });
  const own = (nameShownTo: string | null) => ({
    turn_id: "1",
    message: "build it",
    personRoutine: {
      routineId: "own",
      name: "C-1234 list",
      nameShownTo,
      deleted: false,
    },
  });
  const { reads } = readsOf([named("person"), named("another"), named(null)]);
  const hidden = "[Hidden value: Customer] digest";
  const key = callerFor(
    { kind: "api_key", id: "key", owner_id: "workspace", scopes: [] } as never,
    { kind: "api" },
    "request",
    { creatorId: "person" },
  );
  for (const [by, names] of [
    [caller, ["C-1234 digest", hidden, hidden]],
    [key, [hidden, hidden, hidden]],
  ] as const) {
    const turns = await reads.listTurns(by, "session", { limit: 10 });
    const sessions = await reads.listSessions(by, { limit: 10 } as never);
    const nameIn = (shown: unknown) => (shown as { name?: string }).name;
    expect(turns.items.map((turn) => nameIn(turn.routine))).toEqual([...names]);
    expect(sessions.items.map((item) => nameIn(item.routine_source))).toEqual([
      ...names,
    ]);
    for (const [index, name] of names.entries()) {
      const turn = await reads.getTurn(by, "session", String(index + 1));
      expect(nameIn(turn.routine)).toBe(name);
    }
  }
  for (const [shownTo, name] of [
    ["person", "C-1234 list"],
    [null, "[Hidden value: Customer] list"],
  ] as const) {
    const personal = readsOf([], [own(shownTo)]).reads;
    const page = await personal.listTurns(caller, "session", { limit: 10 });
    expect(page.items[0]?.routine).toEqual({ id: "own", name });
  }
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
