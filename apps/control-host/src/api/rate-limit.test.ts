import { describe, expect, test } from "bun:test";
import { createInstallationConfigSource } from "../wiring/installation-config.ts";
import { createSlackEventsLimiter, slackEventsGateOf } from "./rate-limit.ts";

const NOW = 1_764_900_000_000;

const agents = [1, 2, 3, 4].map(() => crypto.randomUUID());
const inputs = {
  // One agent past its own limit.
  oneAgent: Array.from({ length: 601 }, () => agents[0] as string),
  // Four agents together past the global one.
  fourAgents: Array.from({ length: 1001 }, (_, i) => agents[i % 4] as string),
};

/**
 * One api process after an upgrade, its settings as the store holds them,
 * against the fixed limiter it replaces: how many of each input pass.
 */
async function answers(saved: Record<string, unknown>) {
  const result: Record<string, { old: boolean[]; now: boolean[] }> = {};
  for (const [name, sequence] of Object.entries(inputs)) {
    const gate = slackEventsGateOf(
      createInstallationConfigSource({
        store: { readAll: async () => saved },
        warn: () => {},
      }),
      () => NOW,
    );
    const old = createSlackEventsLimiter();
    const now = [];
    for (const agentId of sequence) {
      now.push((await gate.admit({ agentId, bot: false })).ok);
    }
    result[name] = {
      old: sequence.map((agentId) => old.admit(agentId, NOW).ok),
      now,
    };
  }
  return result;
}

function expectOldAnswers(result: Awaited<ReturnType<typeof answers>>) {
  for (const { old, now } of Object.values(result)) expect(now).toEqual(old);
  expect(result.oneAgent?.now.filter(Boolean).length).toBe(600);
  expect(result.oneAgent?.now.at(-1)).toBe(false);
  expect(result.fourAgents?.now.filter(Boolean).length).toBe(1000);
  expect(result.fourAgents?.now.at(-1)).toBe(false);
}

describe("an upgrade from the fixed limiter", () => {
  test("with no saved limiter keys the same inputs get the old limiter's answers", async () => {
    expectOldAnswers(await answers({}));
  });

  test("with other keys saved the same inputs get the old limiter's answers", async () => {
    expectOldAnswers(
      await answers({ pending_request_ttl_sec: 60, timed_park_enabled: true }),
    );
  });

  test("with the old limits saved the same inputs get the old limiter's answers", async () => {
    expectOldAnswers(
      await answers({
        slack_events_global_per_minute: 1000,
        slack_events_agent_per_minute: 600,
      }),
    );
  });
});
