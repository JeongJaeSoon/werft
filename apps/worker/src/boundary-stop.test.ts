import { describe, expect, test } from "bun:test";
import type { ControlIntent } from "@werft-ai/contracts";
import type { ParkReadiness } from "@werft-ai/runtime-core";

import {
  askAfterPoll,
  atToolBoundary,
  type BoundaryStopAsk,
  type BoundaryTurn,
  boundaryGateOf,
  boundaryVerdict,
} from "./boundary-stop.ts";

const READY: ParkReadiness = { ok: true, resume: "s-1" };

function stopOf(turnId: string): ControlIntent {
  return {
    control_id: `boundary_stop:${turnId}`,
    kind: "boundary_stop",
    target_turn_id: turnId,
    issued_at: new Date().toISOString(),
    reason: "yield",
  };
}

describe("boundaryVerdict", () => {
  const verdict = (
    readiness: ParkReadiness,
    facts: { ending?: boolean; waitingOnPerson?: number } = {},
  ) =>
    boundaryVerdict({
      ending: facts.ending ?? false,
      waitingOnPerson: facts.waitingOnPerson ?? 0,
      readiness,
    });

  test("cuts a turn with nothing running and nobody awaited", () => {
    expect(verdict(READY)).toEqual({ kind: "cut", resume: "s-1" });
  });

  test("admits the call while another tool call still runs", () => {
    expect(verdict({ ok: false, reason: "tool_executing" })).toEqual({
      kind: "admit",
    });
  });

  test("admits the call while a person's answer is awaited", () => {
    expect(verdict(READY, { waitingOnPerson: 1 })).toEqual({ kind: "admit" });
  });

  test("admits the call of a turn that is already ending, whatever its run says", () => {
    expect(verdict(READY, { ending: true })).toEqual({ kind: "admit" });
    expect(
      verdict(
        { ok: false, reason: "tool_executing", background: true },
        { ending: true },
      ),
    ).toEqual({ kind: "admit" });
  });

  test("declines a turn that left tasks in the background", () => {
    expect(
      verdict({ ok: false, reason: "tool_executing", background: true }).kind,
    ).toBe("decline");
  });

  test("declines a turn no checkpoint can hold, with the run's own reason", () => {
    expect(
      verdict({
        ok: false,
        reason: "checkpoint_unavailable",
        detail: "The session has no transcript yet",
      }),
    ).toEqual({ kind: "decline", why: "The session has no transcript yet" });
  });

  test("declines a turn of a runtime that cannot say where it stands", () => {
    expect(verdict({ ok: false, reason: "not_supported" }).kind).toBe(
      "decline",
    );
  });
});

describe("askAfterPoll", () => {
  const ask: BoundaryStopAsk = { reason: "yield" };

  test("keeps an ask the poll still hands out for the turn", () => {
    expect(askAfterPoll(ask, stopOf("1"), "1")).toBe(ask);
  });

  test("drops an ask the poll no longer hands out", () => {
    expect(askAfterPoll(ask, null, "1")).toBeUndefined();
    expect(askAfterPoll(ask, stopOf("2"), "1")).toBeUndefined();
    expect(
      askAfterPoll(ask, { ...stopOf("1"), kind: "interrupt" }, "1"),
    ).toBeUndefined();
  });

  test("keeps an ask the turn was cut for, and one the worker declined", () => {
    const cut: BoundaryStopAsk = { reason: "yield", cut: true };
    const declined: BoundaryStopAsk = { reason: "yield", declined: true };
    expect(askAfterPoll(cut, null, "1")).toBe(cut);
    expect(askAfterPoll(declined, null, "1")).toBe(declined);
  });

  test("has nothing to keep when nothing was asked", () => {
    expect(askAfterPoll(undefined, stopOf("1"), "1")).toBeUndefined();
  });
});

type Turn = BoundaryTurn & { settle: () => void };

/** A gate over one asked turn, with every answer the test's to change. */
function gate(overrides: Partial<Turn> = {}) {
  let settle = () => {};
  const settled = new Promise<void>((resolve) => {
    settle = resolve;
  });
  const turn: Turn = {
    turnId: "1",
    closed: false,
    interrupting: false,
    timedOut: false,
    boundaryStop: { reason: "yield" },
    settled,
    settle,
    ...overrides,
  };
  const state = {
    current: turn as Turn | undefined,
    stopping: false,
    waitingOnPerson: 0,
    readiness: READY as ParkReadiness,
    uncovered: undefined as string | undefined,
    onRefresh: () => {},
    refreshes: 0,
    declined: [] as string[],
    interrupts: 0,
    log: [] as string[],
  };
  const host = boundaryGateOf<Turn>({
    logger: { info: (event) => state.log.push(event) },
    turn: () => state.current,
    stopping: () => state.stopping,
    waitingOnPerson: () => state.waitingOnPerson,
    readiness: () => state.readiness,
    uncovered: async () => state.uncovered,
    refresh: async () => {
      state.refreshes += 1;
      state.onRefresh();
    },
    declined: (declined) => state.declined.push(declined.turnId),
    interrupt: (cut) => {
      state.interrupts += 1;
      cut.interrupting = true;
    },
  });
  return { host, state, turn };
}

/** The call's fate: "admitted", "refused", or "held" while the gate waits. */
async function fate(call: Promise<void>): Promise<string> {
  return Promise.race([
    call.then(
      () => "admitted",
      () => "refused",
    ),
    Bun.sleep(20).then(() => "held"),
  ]);
}

describe("atToolBoundary", () => {
  test("admits every call of a turn nothing was asked of", async () => {
    const { host, state } = gate({ boundaryStop: undefined });

    await atToolBoundary(host);

    expect(state.interrupts).toBe(0);
    expect(state.refreshes).toBe(0);
  });

  test("interrupts the turn once, holds the call until the turn has settled, then refuses it", async () => {
    const { host, state, turn } = gate();

    const call = atToolBoundary(host);
    expect(await fate(call)).toBe("held");
    expect(state.interrupts).toBe(1);
    expect(turn.boundaryStop).toEqual({ reason: "yield", cut: true });
    expect(state.log).toEqual(["worker.turn.stopping_at_boundary"]);

    turn.closed = true;
    turn.settle();
    expect(await fate(call)).toBe("refused");
  });

  test("refuses calls made in parallel with the one that cut, without a second interrupt", async () => {
    const { host, state, turn } = gate();

    const first = atToolBoundary(host);
    const second = atToolBoundary(host);
    expect(await fate(second)).toBe("held");
    turn.closed = true;
    turn.settle();

    expect(await fate(first)).toBe("refused");
    expect(await fate(second)).toBe("refused");
    expect(state.interrupts).toBe(1);
  });

  test("refuses a call that comes after the cut turn closed", async () => {
    const { host, state, turn } = gate();
    const call = atToolBoundary(host);
    expect(await fate(call)).toBe("held");
    turn.closed = true;
    turn.settle();
    expect(await fate(call)).toBe("refused");

    expect(await fate(atToolBoundary(host))).toBe("refused");
    expect(state.interrupts).toBe(1);
  });

  test("admits the call while another tool runs, and judges the next call again", async () => {
    const { host, state } = gate();
    state.readiness = { ok: false, reason: "tool_executing" };

    expect(await fate(atToolBoundary(host))).toBe("admitted");
    expect(state.interrupts).toBe(0);
    expect(state.declined).toEqual([]);

    state.readiness = READY;
    expect(await fate(atToolBoundary(host))).toBe("held");
    expect(state.interrupts).toBe(1);
  });

  test("declines once for a turn with background tasks, admits the call and never judges that turn again", async () => {
    const { host, state, turn } = gate();
    state.readiness = { ok: false, reason: "tool_executing", background: true };

    expect(await fate(atToolBoundary(host))).toBe("admitted");
    expect(state.declined).toEqual(["1"]);
    expect(turn.boundaryStop).toEqual({ reason: "yield", declined: true });
    expect(state.log).toEqual(["worker.boundary_stop.declined"]);

    state.readiness = READY;
    expect(await fate(atToolBoundary(host))).toBe("admitted");
    expect(state.declined).toEqual(["1"]);
    expect(state.interrupts).toBe(0);
  });

  test("declines a turn whose transcript no checkpoint would cover", async () => {
    const { host, state } = gate();
    state.uncovered = "the transcript is over its limit";

    expect(await fate(atToolBoundary(host))).toBe("admitted");
    expect(state.declined).toEqual(["1"]);
    expect(state.interrupts).toBe(0);
    // Nothing is cut, so nothing needs the ask read again.
    expect(state.refreshes).toBe(0);
  });

  test("polls once before the cut, and admits the call when the ask was withdrawn meanwhile", async () => {
    const { host, state, turn } = gate();
    state.onRefresh = () => {
      turn.boundaryStop = undefined;
    };

    expect(await fate(atToolBoundary(host))).toBe("admitted");
    expect(state.refreshes).toBe(1);
    expect(state.interrupts).toBe(0);
    expect(state.declined).toEqual([]);
  });

  test("admits the call when a person's stop reached the turn while the gate waited", async () => {
    const { host, state, turn } = gate();
    state.onRefresh = () => {
      turn.interrupting = true;
    };

    expect(await fate(atToolBoundary(host))).toBe("admitted");
    expect(state.interrupts).toBe(0);
    expect(turn.boundaryStop).toEqual({ reason: "yield" });
  });

  test("admits the call when an approval began to wait while the gate waited", async () => {
    const { host, state } = gate();
    state.onRefresh = () => {
      state.waitingOnPerson = 1;
    };

    expect(await fate(atToolBoundary(host))).toBe("admitted");
    expect(state.interrupts).toBe(0);
  });

  test.each([
    ["is being interrupted", { interrupting: true }],
    ["ran out of time", { timedOut: true }],
    ["hit a limit", { limit: "budget" }],
    ["is asking for a stop", { askingForStop: true }],
  ] as const)("leaves a turn that %s to end its own way", async (_, facts) => {
    const { host, state } = gate(facts);

    expect(await fate(atToolBoundary(host))).toBe("admitted");
    expect(state.interrupts).toBe(0);
    expect(state.declined).toEqual([]);
  });

  test("leaves the turn of a worker on its way out to the drain", async () => {
    const { host, state } = gate();
    state.stopping = true;

    expect(await fate(atToolBoundary(host))).toBe("admitted");
    expect(state.interrupts).toBe(0);
  });

  test("a decline of a turn already cut changes nothing", async () => {
    const { host, state, turn } = gate();
    const call = atToolBoundary(host);
    await fate(call);

    host.decline("too late");

    expect(turn.boundaryStop).toEqual({ reason: "yield", cut: true });
    expect(state.declined).toEqual([]);
    turn.closed = true;
    turn.settle();
    expect(await fate(call)).toBe("refused");
  });
});
