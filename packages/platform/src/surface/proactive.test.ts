import { describe, expect, test } from "bun:test";
import { effectiveListen, proactiveStateOf } from "./proactive.ts";
import { SHADOW_DAY_MS } from "./shadow-day.ts";

const SINCE = new Date("2026-12-18T09:00:00.000Z");

describe("where an agent's speaking first stands", () => {
  test.each<
    [
      string,
      Parameters<typeof proactiveStateOf>[0],
      ReturnType<typeof proactiveStateOf>,
    ]
  >([
    [
      "turned off, it is off whatever its conversation layer says",
      {
        proactiveEnabled: false,
        rollout: "on",
        shadowDay: null,
        since: null,
      },
      { state: "off" },
    ],
    [
      "turned off through its first day, it is off",
      {
        proactiveEnabled: false,
        rollout: "shadow",
        shadowDay: "listening",
        since: SINCE,
      },
      { state: "off" },
    ],
    [
      "with its conversation layer on, it is on",
      { proactiveEnabled: true, rollout: "on", shadowDay: null, since: null },
      { state: "on" },
    ],
    [
      "a new agent waits for its first channel",
      {
        proactiveEnabled: true,
        rollout: "off",
        shadowDay: "awaits_invite",
        since: null,
      },
      { state: "waiting" },
    ],
    [
      "one that already answers when called waits for its first channel too",
      {
        proactiveEnabled: true,
        rollout: "on",
        shadowDay: "awaits_invite",
        since: null,
      },
      { state: "waiting" },
    ],
    [
      "through its first day it listens until the day is over",
      {
        proactiveEnabled: true,
        rollout: "on",
        shadowDay: "listening",
        since: SINCE,
      },
      {
        state: "listening",
        listeningUntil: new Date(SINCE.getTime() + SHADOW_DAY_MS),
      },
    ],
    [
      "a conversation layer a person set to off is off",
      { proactiveEnabled: true, rollout: "off", shadowDay: null, since: null },
      { state: "off" },
    ],
    [
      "a day begun once and then lowered by a person to off is off",
      {
        proactiveEnabled: true,
        rollout: "off",
        shadowDay: null,
        since: SINCE,
      },
      { state: "off" },
    ],
    [
      "a shadow a person chose is off",
      {
        proactiveEnabled: true,
        rollout: "shadow",
        shadowDay: null,
        since: null,
      },
      { state: "off" },
    ],
  ])("%s", (_name, agent, state) => {
    expect(proactiveStateOf(agent)).toEqual(state);
  });
});

/** Every channel setting, with and without speaking first, and what it hears. */
const HEARD_TABLE = [
  ["free", true, "free"],
  ["mention", true, "mention"],
  ["off", true, "off"],
  ["free", false, "mention"],
  ["mention", false, "mention"],
  ["off", false, "off"],
] as const;

describe("what a channel hears", () => {
  test.each(HEARD_TABLE)(
    "a channel set to %s, speaking first %p, hears %s",
    (listen, enabled, heard) => {
      expect(effectiveListen(listen, enabled)).toBe(heard);
    },
  );
});
