import { expect, test } from "bun:test";
import type { AdmissionState, TurnStatus } from "@werft-ai/contracts";
import {
  SESSION_STATE_VALUES,
  type SessionState,
} from "@werft-ai/contracts/session-state";
import { type WorkGoing, workGoing } from "./work-going.ts";

const goingOf = (
  state: SessionState,
  {
    admission = "active",
    last = "completed",
    unfinished = false,
    waits = false,
  }: {
    admission?: AdmissionState;
    last?: TurnStatus | undefined;
    unfinished?: boolean;
    waits?: boolean;
  } = {},
) =>
  workGoing(
    state,
    { admission_state: admission, closed_unfinished: unfinished },
    last,
    waits,
  );

test("every state says how the work stands, its last turn completed", () => {
  expect(
    Object.fromEntries(
      SESSION_STATE_VALUES.map((state) => [state, goingOf(state)]),
    ),
  ).toEqual({
    ended: "finished",
    ending: "finished",
    stopping: "stopped",
    stopped: "stopped",
    resuming: "resting",
    needs_approval: "waiting",
    needs_input: "waiting",
    needs_look: "stopped",
    cut_off: "stopped",
    background: "working",
    idle: "finished",
    queued: "working",
    running: "working",
  } satisfies Record<SessionState, WorkGoing>);
});

test("work that ended is finished only when its last turn completed", () => {
  for (const state of ["idle", "ending", "ended"] as const)
    for (const last of ["failed", "interrupted", "cancelled"] as const)
      expect([state, last, goingOf(state, { last })]).toEqual([
        state,
        last,
        "stopped",
      ]);
  expect(goingOf("ended", { unfinished: true })).toBe("stopped");
});

test("a close that waits for the running turn has not ended the work", () => {
  expect(goingOf("ending", { admission: "closing", last: "running" })).toBe(
    "working",
  );
});

test("work held for a person, or waiting outside, has not ended", () => {
  const held = [
    ["stopping", "pausing"],
    ["stopped", "paused"],
    ["needs_look", "recovery_required"],
    ["idle", "recovery_required"],
  ] as const;
  for (const [state, admission] of held)
    expect([state, goingOf(state, { admission })]).toEqual([state, "resting"]);
  for (const state of ["idle", "cut_off", "needs_look"] as const)
    expect([state, goingOf(state, { last: "failed", waits: true })]).toEqual([
      state,
      "resting",
    ]);
  // A person's stop stands over what the work waited for.
  expect(goingOf("stopped", { admission: "stopped", waits: true })).toBe(
    "stopped",
  );
  expect(goingOf("background", { waits: true })).toBe("working");
});
