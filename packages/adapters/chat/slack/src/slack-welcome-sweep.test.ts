import { describe, expect, test } from "bun:test";
import type { WelcomeDueTarget, WelcomeOutcome } from "@werft-ai/platform";
import { createSlackWelcomeSweep } from "./slack-welcome-sweep.ts";

const target = (agentId: string): WelcomeDueTarget => ({
  workspaceId: "ws",
  agentId,
  installationId: "inst",
  slackTeamId: "T1",
});

const channel = (status: "enqueued" | "guests_present" | "guests_unknown") =>
  ({ status, channelId: "C1" }) as const;

/** Each agent hears its scripted outcomes in turn; the last one repeats. */
function world(
  script: Record<string, (WelcomeOutcome | Error)[]>,
  options: { now?: () => number } = {},
) {
  const asked: string[] = [];
  const settled: string[] = [];
  const logged: unknown[] = [];
  const agents = Object.keys(script).sort();
  const retryAt = new Map<string, number>();
  const sweep = createSlackWelcomeSweep({
    store: {
      due: async (limit, after) =>
        agents
          .filter((id) => after === null || id > after)
          .slice(0, limit)
          .map(target),
    },
    welcome: {
      async welcome(_workspace, agentId) {
        asked.push(agentId);
        const turns = script[agentId] ?? [];
        const answer = turns.length > 1 ? turns.shift() : turns[0];
        if (answer instanceof Error) throw answer;
        return answer as WelcomeOutcome;
      },
    },
    settle: async () => {
      settled.push(`after:${asked.length}`);
    },
    logger: { info: () => {}, warn: (_m, fields) => logged.push(fields) },
    retryAt,
    retryAfterMs: 60_000,
    ...options,
  });
  return { sweep, asked, settled, logged, retryAt };
}

describe("welcome sweep", () => {
  test("a channel whose guests could not be told is read, settled and asked again within the same pass", async () => {
    const w = world({ a1: [channel("guests_unknown"), channel("enqueued")] });
    expect(await w.sweep.sweep({ limit: 10, after: null })).toEqual({
      sent: 1,
      waiting: 0,
      next: null,
    });
    expect(w.asked).toEqual(["a1", "a1"]);
    expect(w.settled).toEqual(["after:1"]);
  });

  test("guests still unknown after two settles leave it waiting, asked three times", async () => {
    const w = world({ a1: [channel("guests_unknown")] });
    expect(await w.sweep.sweep({ limit: 10, after: null })).toEqual({
      sent: 0,
      waiting: 1,
      next: null,
    });
    expect(w.asked).toEqual(["a1", "a1", "a1"]);
    expect(w.settled).toEqual(["after:1", "after:2"]);
  });

  test("a channel with a guest is left alone for the hold, then asked again and welcomed once they are gone", async () => {
    let clock = 1_000;
    const w = world(
      { a1: [channel("guests_present"), channel("enqueued")] },
      { now: () => clock },
    );
    expect(await w.sweep.sweep({ limit: 10, after: null })).toMatchObject({
      sent: 0,
      waiting: 1,
    });
    clock += 59_999;
    expect(await w.sweep.sweep({ limit: 10, after: null })).toMatchObject({
      sent: 0,
      waiting: 0,
    });
    expect(w.asked).toEqual(["a1"]);
    clock += 1;
    expect(await w.sweep.sweep({ limit: 10, after: null })).toMatchObject({
      sent: 1,
      waiting: 0,
    });
    expect(w.asked).toEqual(["a1", "a1"]);
    expect(w.retryAt.has("a1")).toBe(false);
  });

  test("a welcome that throws is logged and leaves the page its other agents", async () => {
    const w = world({
      a1: [new Error("database gone")],
      a2: [channel("enqueued")],
    });
    expect(await w.sweep.sweep({ limit: 10, after: null })).toEqual({
      sent: 1,
      waiting: 1,
      next: null,
    });
    expect(w.logged).toEqual([
      { agent_id: "a1", error: new Error("database gone") },
    ]);
  });

  test("a full page names where the next sweep starts", async () => {
    const w = world({
      a1: [channel("enqueued")],
      a2: [channel("enqueued")],
      a3: [channel("enqueued")],
    });
    expect(await w.sweep.sweep({ limit: 2, after: null })).toMatchObject({
      sent: 2,
      next: "a2",
    });
    expect(await w.sweep.sweep({ limit: 2, after: "a2" })).toMatchObject({
      sent: 1,
      next: null,
    });
  });
});
