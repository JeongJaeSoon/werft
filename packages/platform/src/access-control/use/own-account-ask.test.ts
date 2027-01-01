import { expect, test } from "bun:test";
import { ownAccountAllowed, ownAccountStep } from "./own-account-ask.ts";

const MINUTE = 60_000;
const need = {
  askable: true,
  place: "internal",
  connected: true,
  chosen: null,
  connectedSince: false,
  waitedMs: 0,
} as const;

test("a person's account serves a thread's work once they allowed it, held for review too, and nothing else does", () => {
  for (const [chosen, allowed] of [
    ["allow", true],
    ["review", true],
    ["decline", false],
    ["a choice of a later release", false],
    [null, false],
  ] as const) {
    expect(ownAccountAllowed(chosen)).toBe(allowed);
  }
});

test("whoever chose nothing in the thread is asked: to connect the account first, then to use it", () => {
  expect(ownAccountStep({ ...need, connected: false })).toEqual({
    step: "ask_to_connect",
  });
  expect(ownAccountStep(need)).toEqual({ step: "ask_to_use" });
});

test("what they allowed in the thread before goes on without asking, and what they declined is told", () => {
  for (const choice of ["allow", "review"] as const) {
    expect(ownAccountStep({ ...need, chosen: choice })).toEqual({
      step: "as_before",
      choice,
    });
  }
  for (const connected of [true, false]) {
    expect(ownAccountStep({ ...need, connected, chosen: "decline" })).toEqual({
      step: "tell_declined",
    });
  }
});

test("an account connected since is asked about anew, whatever was chosen before", () => {
  for (const chosen of ["allow", "review", "decline", null] as const) {
    const since = { ...need, chosen, connectedSince: true };
    expect(ownAccountStep(since)).toEqual({ step: "ask_to_use" });
    expect(ownAccountStep({ ...since, connected: false })).toEqual({
      step: "wait",
    });
  }
});

test("nobody is asked where another organization reads, or where there is nobody to ask", () => {
  for (const chosen of ["allow", null] as const) {
    expect(ownAccountStep({ ...need, chosen, place: "external" })).toEqual({
      step: "drop",
    });
    expect(ownAccountStep({ ...need, chosen, askable: false })).toEqual({
      step: "drop",
    });
  }
});

test("a channel not known to be the company's alone is waited on for ten minutes, longer once they connected the account", () => {
  for (const place of ["unconfirmed", "stale"] as const) {
    const unknown = { ...need, chosen: "allow", place } as const;
    expect(ownAccountStep({ ...unknown, waitedMs: 10 * MINUTE })).toEqual({
      step: "wait",
    });
    const late = { ...unknown, waitedMs: 10 * MINUTE + 1 };
    expect(ownAccountStep(late)).toEqual({ step: "drop" });
    expect(ownAccountStep({ ...late, connectedSince: true })).toEqual({
      step: "wait",
    });
  }
});
