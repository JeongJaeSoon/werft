import { expect, test } from "bun:test";
import { heldOffHost, restartedLoops, splitUnresolved } from "./outage-log.ts";

const HELD_OFF =
  "An installation host did not answer; it is held off at the addresses it answered with in the last five minutes, and nothing private is granted once those lapse";
const NOT_HELD =
  "An installation host did not answer; nothing private is registered or granted until it does";

function logged(message: string, fields: Record<string, unknown>): string {
  return JSON.stringify({
    timestamp: "2026-12-13T01:02:03.000Z",
    level: "warn",
    message,
    fields,
  });
}

function heldOffLine(host: string): string {
  return logged(HELD_OFF, {
    host,
    reason: "EAI_AGAIN, held off at its last addresses",
  });
}

const postgres = JSON.stringify({
  timestamp: "2026-12-13T01:02:03.000Z",
  level: "error",
  message: "getaddrinfo EAI_AGAIN postgres",
  fields: { code: "EAI_AGAIN" },
});
const slackHeldOff = heldOffLine("slack");
const schedulerHeldOff = heldOffLine("scheduler");
const slackNotHeld = logged(NOT_HELD, { host: "slack", reason: "EAI_AGAIN" });
const otherHeldOff = heldOffLine("object-store");
const BOTH = new Set(["slack", "scheduler"]);

test("a postgres EAI_AGAIN line is counted", () => {
  expect(splitUnresolved([postgres], BOTH)).toEqual({
    unresolved: [postgres],
    heldOff: [],
  });
});

test("a held-off line of a loop that restarted is not counted, and is returned apart", () => {
  expect(splitUnresolved([slackHeldOff, schedulerHeldOff], BOTH)).toEqual({
    unresolved: [],
    heldOff: [slackHeldOff, schedulerHeldOff],
  });
});

test("a held-off line of a loop that did not restart is counted", () => {
  expect(
    splitUnresolved([slackHeldOff, schedulerHeldOff], new Set(["slack"])),
  ).toEqual({ unresolved: [schedulerHeldOff], heldOff: [slackHeldOff] });
  expect(splitUnresolved([slackHeldOff], new Set<string>())).toEqual({
    unresolved: [slackHeldOff],
    heldOff: [],
  });
});

test("an EAI_AGAIN line of a restarted loop without the held-off message is counted", () => {
  expect(splitUnresolved([slackNotHeld], BOTH)).toEqual({
    unresolved: [slackNotHeld],
    heldOff: [],
  });
});

test("another host's held-off line is counted", () => {
  expect(splitUnresolved([otherHeldOff], BOTH)).toEqual({
    unresolved: [otherHeldOff],
    heldOff: [],
  });
});

test("a line without EAI_AGAIN is neither counted nor returned", () => {
  expect(
    splitUnresolved([logged(HELD_OFF, { host: "slack", reason: "ok" })], BOTH),
  ).toEqual({ unresolved: [], heldOff: [] });
});

test("a line that is not JSON is counted even when it names slack and the held-off text", () => {
  const text = `slack: ${HELD_OFF} EAI_AGAIN`;
  expect(splitUnresolved([text], BOTH)).toEqual({
    unresolved: [text],
    heldOff: [],
  });
});

test("the host is read from the field, not from the words of the line", () => {
  const named = logged(`${HELD_OFF} (slack)`, {
    host: "object-store",
    reason: "EAI_AGAIN slack",
  });
  expect(splitUnresolved([named], BOTH).unresolved).toEqual([named]);
});

test("a mixed log keeps the lines in order on each side", () => {
  expect(
    splitUnresolved(
      [
        "",
        slackHeldOff,
        postgres,
        slackNotHeld,
        schedulerHeldOff,
        otherHeldOff,
        slackHeldOff,
      ],
      BOTH,
    ),
  ).toEqual({
    unresolved: [postgres, slackNotHeld, otherHeldOff],
    heldOff: [slackHeldOff, schedulerHeldOff, slackHeldOff],
  });
});

test("a loop is restarted only when its restart count rose", () => {
  expect(
    restartedLoops({ slack: 0, scheduler: 2 }, { slack: 2, scheduler: 2 }),
  ).toEqual(new Set(["slack"]));
  expect(
    restartedLoops({ slack: 1, scheduler: 0 }, { slack: 1, scheduler: 1 }),
  ).toEqual(new Set(["scheduler"]));
  expect(restartedLoops({ slack: 3 }, { slack: 2 })).toEqual(new Set());
});

test("a loop whose count was not read again is not restarted", () => {
  expect(restartedLoops({ scheduler: 0 }, {})).toEqual(new Set());
  expect(restartedLoops({}, { scheduler: 4 })).toEqual(new Set());
});

test("the host of a held-off line is its host field; any other line has none", () => {
  expect(heldOffHost(schedulerHeldOff)).toBe("scheduler");
  expect(heldOffHost(slackNotHeld)).toBeNull();
  expect(heldOffHost(postgres)).toBeNull();
  expect(heldOffHost(`scheduler ${HELD_OFF}`)).toBeNull();
  expect(heldOffHost(logged(HELD_OFF, { host: 7 }))).toBeNull();
});
