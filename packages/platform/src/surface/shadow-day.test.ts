import { describe, expect, test } from "bun:test";
import { SHADOW_DAY_MS, shadowDayOf, shadowDayOver } from "./shadow-day.ts";

describe("the shadow day a new agent gets by itself", () => {
  test("is 24 hours", () => {
    expect(SHADOW_DAY_MS).toBe(86_400_000);
  });

  test("a millisecond before 24 hours from its start it still listens; at 24 hours and after, it is over", () => {
    const since = new Date("2026-12-18T09:00:00.000Z");
    expect(shadowDayOver(since, new Date("2026-12-19T08:59:59.999Z"))).toBe(
      false,
    );
    expect(shadowDayOver(since, new Date("2026-12-19T09:00:00.000Z"))).toBe(
      true,
    );
    expect(shadowDayOver(since, new Date("2026-12-19T09:00:00.001Z"))).toBe(
      true,
    );
    expect(shadowDayOver(since, since)).toBe(false);
  });

  test.each<
    [string, Parameters<typeof shadowDayOf>[0], ReturnType<typeof shadowDayOf>]
  >([
    [
      "a new agent at off waits for its first invite",
      { rollout: "off", awaitsInvite: true, since: null },
      "awaits_invite",
    ],
    [
      "an agent a person set to off does not",
      { rollout: "off", awaitsInvite: false, since: null },
      null,
    ],
    [
      "a shadow the first invite began listens",
      {
        rollout: "shadow",
        awaitsInvite: false,
        since: new Date("2026-12-18T09:00:00.000Z"),
      },
      "listening",
    ],
    [
      "a shadow a person chose has no day",
      { rollout: "shadow", awaitsInvite: false, since: null },
      null,
    ],
    [
      "an agent on has no day",
      { rollout: "on", awaitsInvite: false, since: null },
      null,
    ],
  ])("%s", (_name, agent, day) => {
    expect(shadowDayOf(agent)).toBe(day);
  });
});
