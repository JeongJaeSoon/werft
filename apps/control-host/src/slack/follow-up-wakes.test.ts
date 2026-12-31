import { describe, expect, test } from "bun:test";
import {
  type AgentRelease,
  type ConversationTurnId,
  SCHEDULED_TURN_GRACE_MS,
} from "@werft-ai/contracts";
import { FOLLOW_UP_TOOL } from "@werft-ai/contracts/follow-ups";
import type {
  DueFollowUp,
  FollowUpPlaceRead,
  FollowUpRecord,
  FollowUpWake,
  FollowUpWakeInput,
} from "@werft-ai/platform";
import { TURN_TAKE_MS } from "../api/conversation-runtime.ts";
import {
  TEST_CONNECTION_ID,
  TEST_MODEL,
  testCatalog,
} from "../testing/catalog.ts";
import { createFollowUpWakes, slackFollowUpStep } from "./follow-up-wakes.ts";

const NOW = new Date("2026-12-15T09:00:00.000Z");
const CLAIM_MS = 120_000;

function dueFollowUp(): DueFollowUp {
  const followUp = {
    id: crypto.randomUUID(),
    workspaceId: crypto.randomUUID(),
    agentId: crypto.randomUUID(),
    conversationId: crypto.randomUUID(),
    topicId: crypto.randomUUID(),
    armedTurnId: crypto.randomUUID(),
    askedBy: { kind: "slack_user", id: "U0ASKER" },
    sourceTs: "1700000000.000200",
    dueAt: NOW.getTime() - 60_000,
    note: "check whether the pull request merged",
    state: "pending",
    endReason: null,
    endedByUserId: null,
    wokenTurnId: null,
    createdAt: NOW.getTime() - 3_600_000,
    endedAt: null,
    heldAt: null,
  } as FollowUpRecord;
  return {
    followUp,
    channelId: "C0FOLLOW",
    binding: {
      installationId: crypto.randomUUID(),
      private: false,
      externalShared: false,
      sharingObservedAt: null,
    },
  };
}

const release = (snapshot: Record<string, unknown> = {}) =>
  ({
    id: crypto.randomUUID(),
    connection_id: TEST_CONNECTION_ID,
    runtime_config_snapshot: { model: TEST_MODEL, ...snapshot },
  }) as unknown as AgentRelease;

/** The wiring over fakes that keep what each was asked. */
function wiring(
  options: {
    judged?: FollowUpWake;
    issued?: Awaited<
      ReturnType<Parameters<typeof createFollowUpWakes>[0]["issue"]>
    >;
    queued?: "queued" | "duplicate" | "ended" | Error;
    /** The channel's listening, as the default issue read it. */
    listen?: "free" | "mention" | "off";
  } = {},
) {
  const turnToken = crypto.randomUUID();
  const asked = {
    judged: [] as FollowUpWakeInput[],
    late: [] as unknown[],
    issue: [] as Parameters<
      Parameters<typeof createFollowUpWakes>[0]["issue"]
    >[0][],
    enqueue: [] as { turn: Record<string, unknown>; how: unknown }[],
    ended: [] as string[],
    released: [] as string[],
  };
  const wake = createFollowUpWakes({
    followUps: {
      async wakeAtomic(input) {
        asked.judged.push(input);
        return options.judged ?? { outcome: "would_wake" };
      },
    },
    async late(followUp, input) {
      asked.late.push({ id: followUp.id, ...input });
      return { outcome: "dropped", reason: "server_down", line: null };
    },
    async issue(input) {
      asked.issue.push(input);
      return (
        options.issued ?? {
          outcome: "issued",
          token: turnToken,
          turnId: input.turnId,
          expiresAt: new Date(NOW.getTime() + input.ttlMs),
          place: "channel",
          listen: options.listen ?? "free",
        }
      );
    },
    async endTurn(turnId) {
      asked.ended.push(turnId);
    },
    queue: {
      async enqueue(turn, how) {
        asked.enqueue.push({ turn: turn as Record<string, unknown>, how });
        if (options.queued instanceof Error) throw options.queued;
        return options.queued ?? "queued";
      },
    },
    statuses: {
      async releaseReset(turnId) {
        asked.released.push(turnId);
      },
    },
    catalog: testCatalog(),
    runtimeKinds: ["claude_agent_sdk"],
    claimMs: CLAIM_MS,
    now: () => NOW,
  });
  return { wake, asked, turnToken };
}

const how = (
  place: Partial<FollowUpPlaceRead> = {},
  overrides: { attempt?: number; late?: boolean; dryRun?: boolean } = {},
) => ({
  attempt: 1,
  late: false,
  dryRun: false,
  place: {
    block: null,
    asker: null,
    sharing: "internal" as const,
    release: release(),
    ...place,
  },
  text: "the follow-up's input",
  ...overrides,
});

describe("how the Slack role's pass wakes a due follow-up", () => {
  test("a wake queues the agent's own turn once: scheduled, the agent its requester, keyed by the follow-up and its attempt, handed out no later than the grace after its time", async () => {
    const due = dueFollowUp();
    const { wake, asked, turnToken } = wiring();
    const place = how();
    const woke = await wake(due, place);

    expect(asked.issue).toHaveLength(1);
    const issue = asked.issue[0];
    expect(issue).toMatchObject({
      followUp: due.followUp,
      block: null,
      asker: null,
      sharing: "internal",
      claimMs: CLAIM_MS,
      releaseId: place.place.release?.id,
      connectionId: TEST_CONNECTION_ID,
      model: TEST_MODEL,
    });
    expect(woke).toEqual({
      outcome: "queued",
      turnId: issue?.turnId as ConversationTurnId,
    });
    // Judged where the turn is written, not here.
    expect(asked.judged).toEqual([]);

    expect(asked.enqueue).toHaveLength(1);
    const queued = asked.enqueue[0];
    expect(queued?.how).toEqual({
      inputId: due.followUp.id,
      attempt: 1,
      priorityClass: "scheduled",
      requester: { kind: "agent", id: due.followUp.agentId },
      takeBy: new Date(NOW.getTime() + TURN_TAKE_MS),
      now: NOW,
      leaseBy: new Date(due.followUp.dueAt + SCHEDULED_TURN_GRACE_MS),
    });
    expect(queued?.turn).toMatchObject({
      turn_id: issue?.turnId,
      scope: {
        workspace_id: due.followUp.workspaceId,
        agent_id: due.followUp.agentId,
        conversation_id: due.followUp.conversationId,
        topic_id: due.followUp.topicId,
      },
      model: TEST_MODEL,
      input: { id: due.followUp.id, text: "the follow-up's input" },
    });
    const provider = queued?.turn.provider as { auth: unknown };
    expect(provider.auth).toEqual({ kind: "egress_token", token: turnToken });
    // The claim it was written with is let go once it is queued.
    expect(asked.released).toEqual([issue?.turnId as string]);
    expect(asked.ended).toEqual([]);
  });

  test("a woken turn may answer, stay quiet or propose a task, and start or hand on one only for a Werft user", async () => {
    const { wake, asked } = wiring();
    await wake(dueFollowUp(), how());
    const forUser = dueFollowUp();
    forUser.followUp.askedBy = { kind: "user", id: crypto.randomUUID() };
    await wake(forUser, how());
    expect(
      asked.enqueue.map(({ turn }) =>
        [...(turn.decision_tools as string[])].sort(),
      ),
    ).toEqual([
      ["no_reply", "propose_task", "reply"],
      ["no_reply", "propose_task", "reply", "route_to_task", "spawn_task"],
    ]);
    expect(asked.enqueue[0]?.turn.follow_up_tools).toEqual([FOLLOW_UP_TOOL]);
    // What it asks calls whoever it goes on for.
    expect(asked.enqueue[0]?.turn.reply_calls_asker).toBe(true);
  });

  test("a woken turn in a channel that hears mentions alone may answer or stay quiet, not propose", async () => {
    for (const listen of ["mention", "off"] as const) {
      const { wake, asked } = wiring({ listen });
      expect((await wake(dueFollowUp(), how())).outcome).toBe("queued");
      expect(asked.enqueue[0]?.turn.decision_tools).toEqual([
        "reply",
        "no_reply",
      ]);
    }
  });

  test("a later try is queued under the same follow-up with its own input id", async () => {
    const due = dueFollowUp();
    const { wake, asked } = wiring();
    await wake(due, how({}, { attempt: 2 }));
    const queued = asked.enqueue[0];
    expect(queued?.how).toMatchObject({
      inputId: due.followUp.id,
      attempt: 2,
    });
    const input = queued?.turn.input as { id: string };
    expect(input.id).not.toBe(due.followUp.id);
  });

  test("past its grace nothing is issued or queued: it is closed where its grey line is written", async () => {
    const due = dueFollowUp();
    const { wake, asked } = wiring();
    expect(await wake(due, how({}, { late: true }))).toEqual({
      outcome: "dropped",
      reason: "server_down",
      line: null,
    });
    expect(asked.late).toEqual([
      {
        id: due.followUp.id,
        attempt: 1,
        block: null,
        asker: null,
        sharing: "internal",
        claimMs: CLAIM_MS,
        dryRun: false,
      },
    ]);
    expect(asked.issue).toEqual([]);
    expect(asked.enqueue).toEqual([]);
  });

  test("a dry run judges alone: no turn is issued or queued", async () => {
    const due = dueFollowUp();
    const { wake, asked } = wiring();
    expect(await wake(due, how({}, { dryRun: true }))).toEqual({
      outcome: "would_wake",
    });
    expect(asked.judged).toEqual([
      {
        id: due.followUp.id,
        workspaceId: due.followUp.workspaceId,
        attempt: 1,
        block: null,
        asker: null,
        sharing: "internal",
        claimMs: CLAIM_MS,
        late: false,
        dryRun: true,
        turn: null,
      },
    ]);
    expect(asked.issue).toEqual([]);
    expect(asked.enqueue).toEqual([]);
  });

  for (const [name, place] of [
    ["no release", { release: null }],
    [
      "a release on a connection the catalog does not hold",
      {
        release: {
          ...release(),
          connection_id: "a-connection-of-no-catalog",
        } as AgentRelease,
      },
    ],
    [
      "a release of a runtime this build does not run",
      { release: release({ runtime: { kind: "a-runtime-not-installed" } }) },
    ],
  ] as const) {
    test(`${name}: judged alone, and one that would wake waits for the connection`, async () => {
      const { wake, asked } = wiring();
      expect(await wake(dueFollowUp(), how(place))).toEqual({
        outcome: "wait",
        on: "connection",
      });
      expect(asked.judged).toHaveLength(1);
      expect(asked.judged[0]).toMatchObject({ dryRun: false, turn: null });
      expect(asked.issue).toEqual([]);
      expect(asked.enqueue).toEqual([]);
    });
  }

  test("with no connection, what ends a follow-up still ends it", async () => {
    const dropped: FollowUpWake = {
      outcome: "dropped",
      reason: "agent_stopped",
      line: null,
    };
    const { wake } = wiring({ judged: dropped });
    expect(
      await wake(dueFollowUp(), how({ release: null, block: "agent_stopped" })),
    ).toEqual(dropped);
  });

  test("an issue that found the model off its connection's list is judged alone", async () => {
    const { wake, asked } = wiring({ issued: { outcome: "unavailable" } });
    expect(await wake(dueFollowUp(), how())).toEqual({
      outcome: "wait",
      on: "connection",
    });
    expect(asked.judged).toHaveLength(1);
    expect(asked.enqueue).toEqual([]);
  });

  test("one its wake did not wake is answered as judged: nothing is queued", async () => {
    const dropped: FollowUpWake = {
      outcome: "dropped",
      reason: "conversation_off",
      line: null,
    };
    const { wake, asked } = wiring({ issued: dropped });
    expect(await wake(dueFollowUp(), how())).toEqual(dropped);
    expect(asked.enqueue).toEqual([]);
    expect(asked.ended).toEqual([]);
  });

  test("a try another pass queued already: this turn is ended, and the follow-up waits for its writer", async () => {
    const { wake, asked } = wiring({ queued: "duplicate" });
    expect(await wake(dueFollowUp(), how())).toEqual({
      outcome: "wait",
      on: "writer",
    });
    const turnId = asked.issue[0]?.turnId as string;
    expect(asked.ended).toEqual([turnId]);
    expect(asked.released).toEqual([turnId]);
  });

  test("a turn ended before it was queued is gone: nothing more is done with it", async () => {
    const { wake, asked } = wiring({ queued: "ended" });
    expect(await wake(dueFollowUp(), how())).toEqual({ outcome: "gone" });
    expect(asked.ended).toEqual([]);
  });

  test("a queue that fails ends the turn it was given and lets its claim go, and the failure is the pass's", async () => {
    const { wake, asked } = wiring({ queued: new Error("queue down") });
    await expect(wake(dueFollowUp(), how())).rejects.toThrow("queue down");
    const turnId = asked.issue[0]?.turnId as string;
    expect(asked.ended).toEqual([turnId]);
    expect(asked.released).toEqual([turnId]);
  });
});

describe("the follow-ups' step of the Slack role's pass", () => {
  const logger = () => {
    const lines: { level: string; message: string; fields: unknown }[] = [];
    return {
      lines,
      info: (message: string, fields?: unknown) =>
        void lines.push({ level: "info", message, fields }),
      warn: (message: string, fields?: unknown) =>
        void lines.push({ level: "warn", message, fields }),
    };
  };

  test("a step that fails is logged and does not fail the pass", async () => {
    const log = logger();
    await slackFollowUpStep(() => Promise.reject(new Error("store down")), log);
    expect(log.lines).toEqual([
      {
        level: "warn",
        message: "Slack follow-ups pass failed",
        fields: { error: new Error("store down") },
      },
    ]);
  });

  test("a step that did something says what; one that did nothing says nothing", async () => {
    const log = logger();
    const none = { queued: 0, woken: 0, held: 0, dropped: 0, failed: 0 };
    await slackFollowUpStep(async () => none, log);
    expect(log.lines).toEqual([]);
    await slackFollowUpStep(async () => ({ ...none, dropped: 2 }), log);
    expect(log.lines).toEqual([
      {
        level: "info",
        message: "Slack follow-ups pass",
        fields: { ...none, dropped: 2 },
      },
    ]);
  });
});
