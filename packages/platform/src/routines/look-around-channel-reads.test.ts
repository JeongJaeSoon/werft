import { describe, expect, test } from "bun:test";
import type {
  ConversationId,
  ConversationTurnId,
  LookAroundChannelSkip,
} from "@werft-ai/contracts";
import {
  LOOK_AROUND_CHANNEL_OPEN_MS,
  type LookAroundChannelReadDeps,
  lookAroundChannelReads,
} from "./look-around-channel-reads.ts";
import type {
  LookAroundChannel,
  LookAroundChannelStore,
} from "./ports/look-around-channel-store.ts";

const CLAIM_MS = 60_000;
const FINDINGS = [{ text: "The login page fails for some.", posts: ["1.0"] }];

type Turn = Awaited<ReturnType<LookAroundChannelStore["turnOf"]>>;

/** One run watching `channelIds`, its rows held as the store holds them. */
function setup(channelIds = ["C1"]) {
  const world = {
    now: 1_000_000,
    /** Why each channel may not be read now. */
    shut: {} as Record<string, LookAroundChannelSkip | undefined>,
    wakes: "queued" as "queued" | "wait",
    outcome: "pending" as Awaited<
      ReturnType<LookAroundChannelReadDeps["queue"]["outcome"]>
    >,
    turn: null as Turn,
    /** Runs as a refusal is asked, before it is answered. */
    onRefusal: () => {},
  };
  const rows: LookAroundChannel[] = channelIds.map((channelId) => ({
    runId: "run",
    sourceId: `s-${channelId}`,
    channelId,
    name: null,
    state: "queued",
    reason: null,
    attempt: 0,
    turnId: null,
    posts: 0,
    findings: [],
    createdAt: world.now,
    changedAt: world.now,
  }));
  const rowOf = (channel: LookAroundChannel) => {
    const row = rows.find(({ sourceId }) => sourceId === channel.sourceId);
    if (row === undefined) throw new Error("no row");
    return row;
  };
  const asked = { inputs: [] as string[], ended: [] as unknown[] };
  const reads = lookAroundChannelReads({
    store: {
      channels: async () => rows.map((row) => ({ ...row })),
      wakeAtomic: async () => {
        throw new Error("the wake writes it");
      },
      turnOf: async () => world.turn,
      requeue: async (channel) => {
        Object.assign(rowOf(channel), { state: "queued" });
      },
      finish: async (channel, to) => {
        Object.assign(
          rowOf(channel),
          to,
          to.state === "skipped" ? { findings: [] } : {},
        );
      },
    },
    refusal: async (_reader, channelId) => {
      world.onRefusal();
      return world.shut[channelId] ?? null;
    },
    wake: async (_reader, channel, text) => {
      if (world.wakes === "wait") return "wait";
      asked.inputs.push(text);
      Object.assign(rowOf(channel), {
        state: "turn_queued",
        attempt: channel.attempt + 1,
        turnId: crypto.randomUUID() as ConversationTurnId,
        changedAt: world.now,
      });
      return "queued";
    },
    queue: { outcome: async () => world.outcome },
    endTurn: async (_turnId, outcome) => {
      asked.ended.push(outcome);
    },
    claimMs: CLAIM_MS,
    now: () => world.now,
  });
  const pass = () =>
    reads(
      {
        routine: {
          workspaceId: "w",
          agentId: "a",
          installationId: "i",
          channelId: "CHOME",
          instructions: "Find what is worth a fix.",
          sources: channelIds.map((channelId) => ({
            id: `s-${channelId}`,
            kind: "channel" as const,
            channelId,
          })),
        },
        run: { id: "run" },
      } as unknown as Parameters<typeof reads>[0],
      { teamId: "T1", channelKind: "public_channel" },
      crypto.randomUUID() as ConversationId,
    );
  /** Its turn ended with a report. */
  const report = () => {
    world.outcome = { outcome: "completed", text: "" };
    world.turn = {
      state: "decided",
      decision: "report_channel",
      read: { name: "support", posts: 12 },
    };
    for (const row of rows) {
      if (row.state === "turn_queued") row.findings = FINDINGS;
    }
  };
  return { world, rows, asked, pass, report };
}

describe("the channels a look-around run reads before its session opens", () => {
  test("a routine that watches none waits for nothing", async () => {
    expect(await setup([]).pass()).toEqual([]);
  });

  test("the run waits until its channel's turn reported, and gets what it found", async () => {
    const s = setup();
    expect(await s.pass()).toBeNull();
    expect(await s.pass()).toBeNull();
    expect(s.asked.inputs).toHaveLength(1);
    expect(s.asked.inputs[0]).toContain("<#C1>");
    expect(s.asked.inputs[0]).toContain("Find what is worth a fix.");
    s.report();
    expect(await s.pass()).toMatchObject([
      { state: "read", name: "support", posts: 12, findings: FINDINGS },
    ]);
  });

  test.each<LookAroundChannelSkip>([
    "private_channel",
    "external_shared",
    "sharing_unconfirmed",
    "channel_off",
    "not_in_channel",
    "outsiders_here",
  ])(
    "[보안] a channel that is %s now is skipped with it before any turn is asked, and the others are read",
    async (reason) => {
      const s = setup(["C1", "C2"]);
      s.world.shut.C1 = reason;
      expect(await s.pass()).toBeNull();
      expect(s.asked.inputs).toHaveLength(1);
      s.report();
      expect(await s.pass()).toMatchObject([
        { channelId: "C1", state: "skipped", reason, findings: [] },
        { channelId: "C2", state: "read", findings: FINDINGS },
      ]);
    },
  );

  test("[보안] what was found is dropped when a guest came to the routine's channel after it was read", async () => {
    const s = setup();
    await s.pass();
    s.report();
    s.world.shut.C1 = "outsiders_here";
    expect(await s.pass()).toMatchObject([
      { state: "skipped", reason: "outsiders_here", findings: [] },
    ]);
  });

  test("[보안] of two channels read, only the one that may still be told of keeps its lines", async () => {
    const s = setup(["C1", "C2"]);
    await s.pass();
    s.report();
    s.world.shut.C2 = "external_shared";
    expect(await s.pass()).toMatchObject([
      { state: "read", findings: FINDINGS },
      { state: "skipped", reason: "external_shared", findings: [] },
    ]);
  });

  test("a turn that ended deciding nothing of what it read is tried once more, and then the channel is skipped", async () => {
    const s = setup();
    await s.pass();
    s.world.outcome = { outcome: "failed", reason: "runtime_error" } as never;
    s.world.turn = {
      state: "no_decision",
      decision: null,
      read: { name: "support", posts: 12 },
    };
    expect(await s.pass()).toBeNull();
    expect(await s.pass()).toBeNull();
    expect(s.asked.inputs).toHaveLength(2);
    expect(await s.pass()).toMatchObject([
      { state: "skipped", reason: "unavailable" },
    ]);
  });

  test("a turn whose read was refused is skipped with why, with no second try", async () => {
    const s = setup();
    await s.pass();
    s.world.outcome = { outcome: "completed", text: "" };
    s.world.turn = { state: "decided", decision: "no_reply", read: null };
    s.world.shut.C1 = "channel_off";
    expect(await s.pass()).toMatchObject([
      { state: "skipped", reason: "channel_off" },
    ]);
    expect(s.asked.inputs).toHaveLength(1);
  });

  test("a turn written and never queued is its writer's while its claim holds, then taken over", async () => {
    const s = setup();
    await s.pass();
    s.world.outcome = null;
    s.world.turn = { state: "running", decision: null, read: null };
    s.world.now += CLAIM_MS - 1;
    await s.pass();
    expect(s.asked.ended).toHaveLength(0);
    s.world.now += 1;
    await s.pass();
    expect(s.asked.ended).toHaveLength(1);
  });

  test("an agent whose budget or release runs no turn is waited for, and no longer than the run waits", async () => {
    const s = setup();
    s.world.wakes = "wait";
    expect(await s.pass()).toBeNull();
    s.world.now += LOOK_AROUND_CHANNEL_OPEN_MS - 1;
    expect(await s.pass()).toBeNull();
    s.world.now += 1;
    expect(await s.pass()).toMatchObject([
      { state: "skipped", reason: "unavailable" },
    ]);
  });
});
