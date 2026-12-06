import { describe, expect, test } from "bun:test";
import { createInstallationConfigSource } from "../wiring/installation-config.ts";
import { GITHUB_WEBHOOK_LIMITS, slackEventsGateOf } from "./rate-limit.ts";

const NOW = 1_764_900_000_000;

const agents = [1, 2, 3, 4].map(() => crypto.randomUUID());
const inputs = {
  // One agent past its own limit.
  oneAgent: Array.from({ length: 601 }, () => agents[0] as string),
  // Four agents together past the global one.
  fourAgents: Array.from({ length: 1001 }, (_, i) => agents[i % 4] as string),
};

/** One api process after an upgrade, its settings as the store holds them. */
async function answers(saved: Record<string, unknown>) {
  const result: Record<string, boolean[]> = {};
  for (const [name, sequence] of Object.entries(inputs)) {
    const gate = slackEventsGateOf(
      createInstallationConfigSource({
        store: { readAll: async () => saved },
        warn: () => {},
      }),
      () => NOW,
    );
    const now = [];
    for (const agentId of sequence) {
      now.push((await gate.admit({ agentId, bot: false })).ok);
    }
    result[name] = now;
  }
  return result;
}

function expectFixedAnswers(result: Awaited<ReturnType<typeof answers>>) {
  expect(result.oneAgent?.filter(Boolean).length).toBe(600);
  expect(result.oneAgent?.at(-1)).toBe(false);
  expect(result.fourAgents?.filter(Boolean).length).toBe(1000);
  expect(result.fourAgents?.at(-1)).toBe(false);
}

describe("the limits the settings default to", () => {
  test("with no saved limiter keys one agent gets 600 a minute and all together 1000", async () => {
    expectFixedAnswers(await answers({}));
  });

  test("with other keys saved the same inputs get the same answers", async () => {
    expectFixedAnswers(
      await answers({ pending_request_ttl_sec: 60, timed_park_enabled: true }),
    );
  });

  test("with the default limits saved the same inputs get the same answers", async () => {
    expectFixedAnswers(
      await answers({
        slack_events_global_per_minute: 1000,
        slack_events_agent_per_minute: 600,
      }),
    );
  });
});

describe("the GitHub webhook's fixed limits", () => {
  test("one App gets 600 deliveries a minute and all Apps together 1000", async () => {
    const gate = slackEventsGateOf(GITHUB_WEBHOOK_LIMITS, () => NOW);
    const oneApp = [];
    for (let i = 0; i < 601; i += 1) {
      oneApp.push((await gate.admit({ agentId: "1234", bot: false })).ok);
    }
    expect(oneApp.filter(Boolean)).toHaveLength(600);
    const others = slackEventsGateOf(GITHUB_WEBHOOK_LIMITS, () => NOW);
    const together = [];
    for (let i = 0; i < 1001; i += 1) {
      together.push(
        (await others.admit({ agentId: String(1 + (i % 4)), bot: false })).ok,
      );
    }
    expect(together.filter(Boolean)).toHaveLength(1000);
  });
});
