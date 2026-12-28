import { describe, expect, test } from "bun:test";
import type { ControlIntent } from "@werft-ai/contracts";
import type { ParkReadiness } from "@werft-ai/runtime-core";

import {
  askAfterPoll,
  askOver,
  atToolBoundary,
  type BoundaryStopAsk,
  type BoundaryTurn,
  boundaryGateOf,
  boundaryVerdict,
  stoppedTurnReason,
} from "./boundary-stop.ts";
import { stopUncovered } from "./yield-preflight.ts";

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

test("what held a worker's own ask back stands for a while; a platform's is judged each time", async () => {
  let looks = 0;
  const judge = (ask?: BoundaryStopAsk) =>
    stopUncovered(
      {
        ready: async () =>
          ({ effective: { checkpoint: true } }) as Awaited<
            ReturnType<Parameters<typeof stopUncovered>[0]["ready"]>
          >,
      },
      "s-1",
      {
        checkpoints: {
          parkBlocked: async () => {
            looks += 1;
            return "held";
          },
        },
        timeouts: {},
        now: () => new Date(0),
      },
      ask,
    );
  for (const ask of [
    { reason: "drain" },
    { reason: "yield" },
    undefined,
  ] as const) {
    const before = looks;
    await judge(ask);
    await judge(ask);
    expect(looks - before).toBe(ask?.reason === "drain" ? 1 : 2);
  }
});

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

  test("declines a turn no checkpoint can hold, without repeating the run's detail", () => {
    expect(
      verdict({
        ok: false,
        reason: "checkpoint_unavailable",
        detail: "The session has no transcript yet",
      }),
    ).toEqual({
      kind: "decline",
      why: "The run cannot leave a checkpoint now",
    });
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

  test("keeps the worker's own ask for a long run, which no poll hands out", () => {
    const own: BoundaryStopAsk = { reason: "long_run" };
    expect(askAfterPoll(own, null, "1")).toBe(own);
    expect(askAfterPoll(own, stopOf("2"), "1")).toBe(own);
  });
});

describe("askOver", () => {
  test("an ask comes to a turn nothing was asked of", () => {
    expect(askOver(undefined, "long_run")).toEqual({ reason: "long_run" });
    expect(askOver(undefined, "yield")).toEqual({ reason: "yield" });
  });

  test("the platform's ask takes the place of the worker's own, and not the other way", () => {
    const own: BoundaryStopAsk = { reason: "long_run", waits: "a task" };
    const platform: BoundaryStopAsk = { reason: "yield" };
    expect(askOver(own, "yield")).toEqual({ reason: "yield" });
    expect(askOver(platform, "long_run")).toBe(platform);
  });

  test("the worker's own ask takes the place of one it declined", () => {
    expect(askOver({ reason: "yield", declined: true }, "long_run")).toEqual({
      reason: "long_run",
    });
  });

  test("an ask of the same kind already standing stays as it is", () => {
    const own: BoundaryStopAsk = { reason: "long_run", waits: "a task" };
    const declined: BoundaryStopAsk = { reason: "yield", declined: true };
    expect(askOver(own, "long_run")).toBe(own);
    expect(askOver(declined, "yield")).toBe(declined);
  });

  test("a turn already cut keeps the ask it was cut for", () => {
    const cut: BoundaryStopAsk = { reason: "long_run", cut: true };
    expect(askOver(cut, "yield")).toBe(cut);
    expect(askOver(cut, "drain")).toBe(cut);
  });

  test("a drain takes the place of every ask that has not cut the turn, and nothing takes its place", () => {
    for (const standing of [
      { reason: "yield" },
      { reason: "yield", declined: true },
      { reason: "long_run", waits: "a task" },
    ] satisfies BoundaryStopAsk[]) {
      expect(askOver(standing, "drain")).toEqual({ reason: "drain" });
    }
    const drain: BoundaryStopAsk = { reason: "drain", waits: "a task" };
    expect(askOver(drain, "yield")).toBe(drain);
    expect(askOver(drain, "long_run")).toBe(drain);
    expect(askOver(drain, "drain")).toBe(drain);
  });

  test("a drain is the worker's own: no poll drops it, and it ends the turn as worker_drained", () => {
    const own: BoundaryStopAsk = { reason: "drain" };
    expect(askAfterPoll(own, null, "1")).toBe(own);
    expect(stoppedTurnReason("drain")).toBe("worker_drained");
    expect(stoppedTurnReason("long_run")).toBe("ran_long");
    expect(stoppedTurnReason("yield")).toBe("slot_yielded");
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
    guards: 0,
    gateless: false,
  };
  const host = boundaryGateOf<Turn>({
    logger: { info: (event) => state.log.push(event) },
    turn: () => state.current,
    guard: () => {
      if (state.gateless) throw new Error("This runtime has no gate");
      state.guards += 1;
    },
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

  test("a long run that cannot stop yet is not declined: the call is admitted, no gateway is told, and the next call is judged again", async () => {
    const { host, state, turn } = gate({
      boundaryStop: { reason: "long_run" },
    });
    state.readiness = { ok: false, reason: "tool_executing", background: true };

    expect(await fate(atToolBoundary(host))).toBe("admitted");
    expect(await fate(atToolBoundary(host))).toBe("admitted");
    expect(state.declined).toEqual([]);
    expect(turn.boundaryStop).toEqual({
      reason: "long_run",
      waits: "A background task is still running",
    });
    // Said once for the same reason, however many tools it holds through.
    expect(state.log).toEqual(["worker.turn.long_run_waits"]);

    state.readiness = READY;
    expect(await fate(atToolBoundary(host))).toBe("held");
    expect(state.interrupts).toBe(1);
    expect(turn.boundaryStop).toMatchObject({ reason: "long_run", cut: true });
  });

  test("a long run no checkpoint would cover is judged again once one would", async () => {
    const { host, state } = gate({ boundaryStop: { reason: "long_run" } });
    state.uncovered = "the transcript is over its limit";

    expect(await fate(atToolBoundary(host))).toBe("admitted");
    expect(state.declined).toEqual([]);

    state.uncovered = undefined;
    expect(await fate(atToolBoundary(host))).toBe("held");
    expect(state.interrupts).toBe(1);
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

describe("stand", () => {
  test("stands the ask over the open turn and holds its next tool for the gate", () => {
    const { host, state, turn } = gate({ boundaryStop: undefined });

    host.stand("long_run");

    expect(turn.boundaryStop).toEqual({ reason: "long_run" });
    expect(state.guards).toBe(1);
    expect(state.log).toEqual(["worker.boundary_stop.asked"]);
  });

  test("the platform's ask takes over a long run not yet cut, and is said once", () => {
    const { host, state, turn } = gate({
      boundaryStop: { reason: "long_run" },
    });

    host.stand("yield");
    host.stand("yield");

    expect(turn.boundaryStop).toEqual({ reason: "yield" });
    expect(state.log).toEqual(["worker.boundary_stop.asked"]);
  });

  test("leaves a closed turn, and no turn, alone", () => {
    const closed = gate({ boundaryStop: undefined, closed: true });
    closed.host.stand("long_run");
    expect(closed.turn.boundaryStop).toBeUndefined();
    expect(closed.state.guards).toBe(0);

    const none = gate({ boundaryStop: undefined });
    none.state.current = undefined;
    none.host.stand("long_run");
    expect(none.state.guards).toBe(0);
  });

  test("on a runtime with no gate the platform's ask is declined, and a long run is left to run", () => {
    const asked = gate({ boundaryStop: undefined });
    asked.state.gateless = true;
    asked.host.stand("yield");
    expect(asked.turn.boundaryStop).toEqual({
      reason: "yield",
      declined: true,
    });
    expect(asked.state.declined).toEqual(["1"]);

    const long = gate({ boundaryStop: undefined });
    long.state.gateless = true;
    long.host.stand("long_run");
    expect(long.turn.boundaryStop).toEqual({
      reason: "long_run",
      waits: "The runtime has no gate to stop at",
    });
    expect(long.state.declined).toEqual([]);
  });
});
