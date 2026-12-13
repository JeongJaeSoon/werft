import { expect, test } from "bun:test";
import { splitUnresolved } from "./outage-log.ts";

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

const postgres = JSON.stringify({
  timestamp: "2026-12-13T01:02:03.000Z",
  level: "error",
  message: "getaddrinfo EAI_AGAIN postgres",
  fields: { code: "EAI_AGAIN" },
});
const slackHeldOff = logged(HELD_OFF, {
  host: "slack",
  reason: "EAI_AGAIN, held off at its last addresses",
});
const slackNotHeld = logged(NOT_HELD, { host: "slack", reason: "EAI_AGAIN" });
const otherHeldOff = logged(HELD_OFF, {
  host: "object-store",
  reason: "EAI_AGAIN, held off at its last addresses",
});

test("a postgres EAI_AGAIN line is counted", () => {
  expect(splitUnresolved([postgres])).toEqual({
    unresolved: [postgres],
    heldOff: [],
  });
});

test("a slack line held off at its last addresses is not counted, and is returned apart", () => {
  expect(splitUnresolved([slackHeldOff])).toEqual({
    unresolved: [],
    heldOff: [slackHeldOff],
  });
});

test("a slack EAI_AGAIN line without the held-off message is counted", () => {
  expect(splitUnresolved([slackNotHeld])).toEqual({
    unresolved: [slackNotHeld],
    heldOff: [],
  });
});

test("another host's held-off line is counted", () => {
  expect(splitUnresolved([otherHeldOff])).toEqual({
    unresolved: [otherHeldOff],
    heldOff: [],
  });
});

test("a line without EAI_AGAIN is neither counted nor returned", () => {
  expect(
    splitUnresolved([logged(HELD_OFF, { host: "slack", reason: "ok" })]),
  ).toEqual({ unresolved: [], heldOff: [] });
});

test("a line that is not JSON is counted even when it names slack and the held-off text", () => {
  const text = `slack: ${HELD_OFF} EAI_AGAIN`;
  expect(splitUnresolved([text])).toEqual({ unresolved: [text], heldOff: [] });
});

test("the host is read from the field, not from the words of the line", () => {
  const named = logged(`${HELD_OFF} (slack)`, {
    host: "object-store",
    reason: "EAI_AGAIN slack",
  });
  expect(splitUnresolved([named]).unresolved).toEqual([named]);
});

test("a mixed log keeps the lines in order on each side", () => {
  expect(
    splitUnresolved([
      "",
      slackHeldOff,
      postgres,
      slackNotHeld,
      slackHeldOff,
      otherHeldOff,
    ]),
  ).toEqual({
    unresolved: [postgres, slackNotHeld, otherHeldOff],
    heldOff: [slackHeldOff, slackHeldOff],
  });
});
