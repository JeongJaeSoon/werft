import { expect, test } from "bun:test";
import type { LogRecord } from "@werft-ai/system/log-record";
import { LOG_IDS } from "@werft-ai/system/wire-values";
import { otlpLogOf } from "./log-records.ts";

const SENTENCE = "a sentence of several words";
const sent = (given: Partial<LogRecord>) =>
  otlpLogOf(
    {
      timestamp: new Date(0).toISOString(),
      level: "info",
      message: "A line",
      ...given,
    },
    { "service.name": "api" },
  );

test("an id goes while it is one word, whichever id it is", () => {
  for (const name of LOG_IDS) {
    expect(sent({ [name]: "one-word" }).attributes).toEqual({
      [`werft.${name}`]: "one-word",
    });
    expect([name, sent({ [name]: SENTENCE }).attributes]).toEqual([name, {}]);
  }
});

test("an event's name goes while it is one word", () => {
  expect(sent({ event: "a.thing.done" }).eventName).toBe("a.thing.done");
  expect(sent({ event: SENTENCE })).not.toHaveProperty("eventName");
});
