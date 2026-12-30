import { describe, expect, test } from "bun:test";
import { createInstallationConfigSource } from "../wiring/installation-config.ts";
import { githubWebhookGateOf, slackEventsGateOf } from "./rate-limit.ts";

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
      await answers({ pending_request_ttl_sec: 60, queue_long_turn_sec: 120 }),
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

test("the GitHub webhook reads the secrets of 1000 unknown Apps a minute", () => {
  const { lookup } = githubWebhookGateOf(() => NOW);
  const asked = Array.from({ length: 1001 }, () => lookup().ok);
  expect(asked.filter(Boolean)).toHaveLength(1000);
});
