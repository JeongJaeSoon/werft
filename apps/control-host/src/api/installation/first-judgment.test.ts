import { describe, expect, test } from "bun:test";
import {
  type AuthorizationPending,
  createFirstJudgment,
} from "./first-judgment.ts";

function started(options: {
  ask?: () => Promise<unknown>;
  needsReady?: () => boolean;
  waitMs?: number;
}) {
  const state: { pending: AuthorizationPending | null; asks: number } = {
    pending: "installation_hosts",
    asks: 0,
  };
  const gaveUp: unknown[] = [];
  const first = createFirstJudgment({
    ask: () => {
      state.asks += 1;
      return options.ask?.() ?? Promise.resolve();
    },
    pending: () => state.pending,
    needsReady: options.needsReady ?? (() => false),
    gaveUp: (pending) => gaveUp.push(pending),
    waitMs: options.waitMs ?? 60_000,
    everyMs: 1,
  });
  return { first, gaveUp, state };
}

async function until(done: () => boolean): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error("not within 3s");
    await Bun.sleep(1);
  }
}

describe("readiness held back for the first judgment", () => {
  test("opens once nothing is missing, asks no more, and does not close again", async () => {
    const { first, gaveUp, state } = started({});
    await until(() => state.asks > 3);
    expect(first.holding()).toBe(true);
    state.pending = "object_store";
    const seen = state.asks;
    await until(() => state.asks > seen + 1);
    expect(first.holding()).toBe(true);
    state.pending = null;
    await until(() => !first.holding());
    const asked = state.asks;
    state.pending = "installation_hosts";
    await Bun.sleep(20);
    expect(first.holding()).toBe(false);
    expect(state.asks).toBe(asked);
    expect(gaveUp).toEqual([]);
  });

  test("an ask that fails is no judgment, though nothing is said to be missing", async () => {
    let fails = true;
    const { first, state } = started({
      ask: async () => {
        if (fails) throw new Error("no database");
      },
    });
    state.pending = null;
    await until(() => state.asks > 3);
    expect(first.holding()).toBe(true);
    fails = false;
    await until(() => !first.holding());
  });

  test("opens at the end of the wait whatever the ask does, and says what is missing", async () => {
    const { first, gaveUp } = started({
      ask: () => new Promise(() => {}),
      waitMs: 30,
    });
    expect(first.holding()).toBe(true);
    await until(() => !first.holding());
    expect(gaveUp).toEqual(["installation_hosts"]);
  });

  test("does not wait for what can come only once the API is ready", async () => {
    const { first, gaveUp } = started({ needsReady: () => true });
    await until(() => !first.holding());
    expect(gaveUp).toEqual([]);
  });
});
