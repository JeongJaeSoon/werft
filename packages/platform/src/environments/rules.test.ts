import { expect, test } from "bun:test";
import {
  type EnvironmentBuild,
  environmentAgainAt,
  environmentDue,
  environmentFits,
} from "./rules.ts";

const NOW = new Date("2027-01-10T00:00:00Z");
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);
const plan = { commands: ["npm ci"], hash: "plan" };
const made = (over: Partial<EnvironmentBuild> = {}): EnvironmentBuild => ({
  state: "ready",
  planHash: "plan",
  baseHash: "base",
  startedAt: ago(1),
  discarded: false,
  blockedUntil: null,
  ...over,
});
const due = (over: Partial<Parameters<typeof environmentDue>[1]> = {}) =>
  environmentDue(NOW, {
    plan,
    baseHash: "base",
    askedAt: null,
    wantedAt: ago(1),
    latest: made(),
    stoppedInARow: 0,
    ...over,
  });

test("a repository with setup lines is prepared once, and not again while nothing changed", () => {
  expect(due({ latest: null })).toBe(true);
  expect(due()).toBe(false);
  expect(due({ latest: null, plan: { ...plan, commands: [] } })).toBe(false);
  expect(due({ latest: made({ state: "running", planHash: "old" }) })).toBe(
    false,
  );
});

test("a change of the plan, of the image, network or package rules, and seven days each prepare it again", () => {
  expect(due({ latest: made({ planHash: "old" }) })).toBe(true);
  expect(due({ latest: made({ baseHash: "old" }) })).toBe(true);
  expect(due({ latest: made({ startedAt: ago(7 * 24 - 1) }) })).toBe(false);
  expect(due({ latest: made({ startedAt: ago(7 * 24) }) })).toBe(true);
});

test("one nobody used for seven days is prepared again only when a manager asks", () => {
  const unused = { wantedAt: ago(7 * 24), latest: made({ planHash: "old" }) };
  expect(due(unused)).toBe(false);
  expect(due({ ...unused, askedAt: ago(0) })).toBe(true);
  expect(due({ askedAt: ago(2) })).toBe(false);
});

test("one with a file nothing verifies waits for other commands, other settings or a manager, not for time", () => {
  const outside = { state: "outside" } as const;
  expect(due({ latest: made({ ...outside, startedAt: ago(8 * 24) }) })).toBe(
    false,
  );
  // An address may have been allowed since.
  expect(due({ latest: made({ ...outside, baseHash: "old" }) })).toBe(true);
  expect(due({ latest: made({ ...outside, planHash: "old" }) })).toBe(true);
  expect(due({ latest: made(outside), askedAt: ago(0) })).toBe(true);
});

test("the day it is made again is told only where nothing but time decides it", () => {
  const again = (
    over: Partial<Parameters<typeof environmentAgainAt>[0]> = {},
    latest: Partial<EnvironmentBuild> = {},
  ) =>
    environmentAgainAt({
      plan,
      baseHash: "base",
      askedAt: null,
      wantedAt: ago(1),
      latest: made({ state: "failed", startedAt: ago(2), ...latest }),
      stoppedInARow: 0,
      ...over,
    });
  expect(again()).toEqual(ago(2 - 7 * 24));
  // Nobody used it since, so by then it may be out of use.
  expect(again({ wantedAt: ago(3) })).toBeNull();
  expect(again({ askedAt: ago(1) })).toBeNull();
  expect(again({ latest: null })).toBeNull();
  for (const latest of [
    { planHash: "old" },
    { baseHash: "old" },
    { state: "outside" as const },
  ]) {
    expect(again({}, latest)).toBeNull();
  }
});

test("one that no longer matched what it downloaded is made again a day after it was made", () => {
  const discarded = (hours: number) =>
    due({ latest: made({ discarded: true, startedAt: ago(hours) }) });
  expect([discarded(23.9), discarded(24)]).toEqual([false, true]);
});

test("one that met something blocked is made again the day that may be had, and else for other commands alone", () => {
  const blocked = (blockedUntil: EnvironmentBuild["blockedUntil"]) =>
    due({
      latest: made({
        state: "failed",
        startedAt: ago(8 * 24),
        blockedUntil,
      }),
    });
  expect([
    blocked(ago(-1)),
    blocked(ago(0)),
    blocked("unknown"),
    blocked(null),
  ]).toEqual([false, true, false, true]);
});

test("one stopped for sessions waits twice as long each time, up to six hours", () => {
  const stopped = (hours: number, stoppedInARow: number) =>
    due({
      latest: made({ state: "stopped", startedAt: ago(hours) }),
      stoppedInARow,
    });
  expect(stopped(4 / 60, 1)).toBe(false);
  expect(stopped(5 / 60, 1)).toBe(true);
  expect(stopped(5 / 60, 2)).toBe(false);
  expect(stopped(10 / 60, 2)).toBe(true);
  expect(stopped(5.9, 30)).toBe(false);
  expect(stopped(6, 30)).toBe(true);
});

test("a session starts from what was made under its own base and CPU alone", () => {
  const made = { baseHash: "base", arch: "arm64" };
  expect(environmentFits(made, made)).toBe(true);
  expect(environmentFits(made, { ...made, baseHash: "new" })).toBe(false);
  expect(environmentFits(made, { ...made, arch: "x64" })).toBe(false);
});
