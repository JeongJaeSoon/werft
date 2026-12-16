import { describe, expect, test } from "bun:test";
import {
  conversationIdSchema,
  conversationInputIdSchema,
  conversationJudgmentIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
} from "@werft-ai/contracts";
import {
  type ConversationCalls,
  type ConversationTurnQueue,
  OVERHEARD_FRESH_MS,
  PERSON_TURN_TAKE_MS,
  type UnsolicitedTurnRequest,
} from "@werft-ai/platform";
import {
  createUnsolicitedConversationTurns,
  OPERATOR_TURN_MAX_TOKENS,
  OPERATOR_TURN_TAKE_MS,
} from "./conversation-runtime.ts";

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const PERMIT = "unasked-permit";

type Issue = Awaited<ReturnType<ConversationCalls["issueUnsolicitedTurn"]>>;
type Enqueued = Parameters<ConversationTurnQueue["enqueue"]>;

function harness(
  options: {
    issue?: Issue;
    queued?: "queued" | "duplicate" | "ended";
    release?: unknown;
    /** What a try again reads; null when its input is no longer kept. */
    kept?: (UnsolicitedTurnRequest & { attempt: number }) | null;
  } = {},
) {
  const issued: Parameters<ConversationCalls["issueUnsolicitedTurn"]>[0][] = [];
  const enqueued: Enqueued[] = [];
  const ended: string[] = [];
  const released: string[] = [];
  const turns = createUnsolicitedConversationTurns({
    calls: {
      async issueUnsolicitedTurn(input) {
        issued.push(input);
        return (
          options.issue ?? {
            outcome: "issued",
            token: PERMIT,
            expiresAt: new Date(Date.now() + 180_000),
            place: "channel",
          }
        );
      },
      async endTurn(turnId) {
        ended.push(turnId);
        return {
          ended: "recorded",
          state: "no_decision",
          refusal: null,
          limit: null,
        };
      },
    },
    queue: {
      async enqueue(...args) {
        enqueued.push(args);
        return options.queued ?? "queued";
      },
    },
    statuses: {
      async releaseReset(turnId) {
        released.push(turnId);
      },
    },
    agents: {
      async get(workspaceId: string, agentId: string) {
        if (workspaceId !== WORKSPACE || agentId !== AGENT) return null;
        return {
          active_release:
            "release" in options
              ? options.release
              : {
                  id: "release-1",
                  connection_id: "anthropic",
                  runtime_config_snapshot: { model: "claude-haiku-5" },
                },
        };
      },
    } as never,
    catalog: {
      connections: {
        anthropic: {
          provider: {
            kind: "anthropic",
            endpoint: "https://api.anthropic.com",
          },
        },
      },
    } as never,
    runtimeKinds: ["claude_agent_sdk"],
    retries: { unaskedRequestOf: async () => options.kept ?? null },
  });
  const request: UnsolicitedTurnRequest = {
    judgmentId: conversationJudgmentIdSchema.parse(crypto.randomUUID()),
    priorityClass: "overheard",
    workspaceId: WORKSPACE,
    agentId: AGENT,
    conversationId: conversationIdSchema.parse(crypto.randomUUID()),
    topicId: conversationTopicIdSchema.parse(crypto.randomUUID()),
    teamId: "T1",
    channelId: "C1",
    target: {
      inputId: conversationInputIdSchema.parse(crypto.randomUUID()),
      ts: "100.000002",
    },
    text: "where is the deploy doc?",
    sources: ["100.000002", "100.000001"],
  };
  return { turns, request, issued, enqueued, ended, released };
}

describe("an unasked turn's start (v1-b/U1)", () => {
  test("gets no permit on an active release a removed runtime made, though a current connection took its id", async () => {
    const on = (kind: string) =>
      harness({
        release: {
          id: "release-1",
          connection_id: "anthropic",
          runtime_config_snapshot: {
            model: "claude-haiku-5",
            runtime: { kind, version: "0.9.0" },
          },
        },
      });
    const codex = on("codex_app_server");
    expect(await codex.turns.start(codex.request)).toEqual({
      outcome: "connection_unavailable",
    });
    expect(codex.issued).toEqual([]);
    expect(codex.enqueued).toEqual([]);
    const claude = on("claude_agent_sdk");
    expect((await claude.turns.start(claude.request)).outcome).toBe("queued");
    expect(claude.issued).toHaveLength(1);
  });

  test("writes it on the judgment, queues it as the named post's first try, to answer, stay quiet or propose a task", async () => {
    const h = harness();
    const started = await h.turns.start(h.request);
    expect(started.outcome).toBe("queued");
    expect(h.issued).toHaveLength(1);
    expect(h.issued[0]).toMatchObject({
      judgmentId: h.request.judgmentId,
      topicId: h.request.topicId,
      teamId: "T1",
      channelId: "C1",
      sources: ["100.000002", "100.000001"],
      releaseId: "release-1",
      connectionId: "anthropic",
      model: "claude-haiku-5",
    });
    const [[turn, at] = []] = h.enqueued;
    expect(turn).toMatchObject({
      turn_id: h.issued[0]?.turnId,
      scope: { topic_id: h.request.topicId },
      provider: { auth: { kind: "egress_token", token: PERMIT } },
      call: { max_tokens: OPERATOR_TURN_MAX_TOKENS },
      input: { id: h.request.target.inputId, text: h.request.text },
      decision_tools: ["reply", "no_reply", "propose_task"],
    });
    expect(at).toMatchObject({ inputId: h.request.target.inputId, attempt: 1 });
    expect(h.released).toEqual([h.issued[0]?.turnId as string]);
    expect(h.ended).toEqual([]);
  });

  test("the agent's own turn in a channel is queued with the repository read tools; one whose place is a DM with none", async () => {
    const h = harness();
    await h.turns.start(h.request);
    expect(h.enqueued[0]?.[0].repository_read_tools).toEqual([
      "list_repositories",
      "read_repository_tree",
      "read_repository_file",
      "read_pull_request",
      "read_ci_status",
    ]);
    // Nobody asked it: it sets no follow-up.
    expect(h.enqueued[0]?.[0]).not.toHaveProperty("follow_up_tools");
    const dm = harness({
      issue: {
        outcome: "issued",
        token: ["wec", "dm"].join("_"),
        expiresAt: new Date(Date.now() + 180_000),
        place: "dm",
      },
    });
    await dm.turns.start(dm.request);
    expect(dm.enqueued).toHaveLength(1);
    expect(dm.enqueued[0]?.[0]).not.toHaveProperty("repository_read_tools");
  });

  test("an overheard post's turn is to be handed out within three minutes of the post, however long it waited; a reply's turn in an engaged thread has no such time and waits on", async () => {
    const posted = Date.now() - 100_000;
    const ts = `${Math.floor(posted / 1000)}.000200`;
    const queuedAs = async (priorityClass: "overheard" | "engaged") => {
      const h = harness();
      await h.turns.start({
        ...h.request,
        priorityClass,
        target: { ...h.request.target, ts },
      });
      const [[, entry] = []] = h.enqueued;
      return {
        priorityClass: entry?.priorityClass,
        leaseBy: entry?.leaseBy,
        // As the permit's end once was: no bound of a wait any more.
        bounded: entry !== undefined && "usableUntil" in entry,
      };
    };

    expect(await queuedAs("overheard")).toEqual({
      priorityClass: "overheard",
      // From the post's own time, not from when the turn was queued.
      leaseBy: new Date(Math.floor(posted / 1000) * 1000 + OVERHEARD_FRESH_MS),
      bounded: false,
    });
    expect(OVERHEARD_FRESH_MS).toBe(3 * 60_000);
    expect(await queuedAs("engaged")).toEqual({
      priorityClass: "engaged",
      leaseBy: undefined,
      bounded: false,
    });
  });

  test("a person's reply in a thread the agent is in is queued to wait 30 min for a runtime, as a mention's try is; an overheard post's, 30 s", async () => {
    const waitOf = async (priorityClass: "overheard" | "engaged") => {
      const h = harness();
      await h.turns.start({ ...h.request, priorityClass });
      const [[, entry] = []] = h.enqueued;
      if (entry === undefined) throw new Error("nothing was queued");
      return entry.takeBy.getTime() - (entry.now?.getTime() ?? Number.NaN);
    };

    expect(await waitOf("engaged")).toBe(PERSON_TURN_TAKE_MS);
    expect(await waitOf("overheard")).toBe(OPERATOR_TURN_TAKE_MS);
    expect([PERSON_TURN_TAKE_MS, OPERATOR_TURN_TAKE_MS]).toEqual([
      30 * 60_000,
      30_000,
    ]);
  });

  test("a post queued before: the permit is ended unused, and it is a duplicate", async () => {
    const h = harness({ queued: "duplicate" });
    expect(await h.turns.start(h.request)).toEqual({ outcome: "duplicate" });
    expect(h.ended).toEqual([h.issued[0]?.turnId as string]);
    expect(h.released).toEqual([h.issued[0]?.turnId as string]);
  });

  test("ended as it was queued (a stop): the channel stopped", async () => {
    const h = harness({ queued: "ended" });
    expect(await h.turns.start(h.request)).toEqual({
      outcome: "channel_stopped",
    });
  });

  test("names why a turn was not made, and queues nothing", async () => {
    const cases: [Issue, string][] = [
      [{ outcome: "rollout_off" }, "rollout_off"],
      [{ outcome: "duplicate" }, "duplicate"],
      [{ outcome: "source_deleted" }, "source_deleted"],
      [{ outcome: "no_binding" }, "channel_stopped"],
      [{ outcome: "channel_stopped" }, "channel_stopped"],
      [{ outcome: "unknown_conversation" }, "unknown_conversation"],
      [
        { outcome: "unavailable", reason: "unknown_connection" } as never,
        "connection_unavailable",
      ],
    ];
    for (const [issue, outcome] of cases) {
      const h = harness({ issue });
      expect((await h.turns.start(h.request)).outcome).toBe(outcome as never);
      expect(h.enqueued).toEqual([]);
    }
  });

  test("a try again of a turn refused its topic's place is the post's next attempt, in the class it was queued in, the judgment moved to it, under an input id of its own", async () => {
    for (const priorityClass of ["engaged", "overheard"] as const) {
      const first = harness();
      const kept = { ...first.request, priorityClass, attempt: 4 };
      const h = harness({ kept });
      const followed = conversationTurnIdSchema.parse(crypto.randomUUID());

      const started = await h.turns.retry(followed);

      expect(started.outcome).toBe("queued");
      expect(h.issued[0]).toMatchObject({
        judgmentId: kept.judgmentId,
        retryOf: followed,
      });
      const [[turn, entry] = []] = h.enqueued;
      expect(entry).toMatchObject({
        inputId: kept.target.inputId,
        attempt: 5,
        priorityClass,
        requester: { kind: "agent", id: AGENT },
      });
      // The engine skips a message id it has seen: a try again is its own.
      expect(turn?.input.id).not.toBe(kept.target.inputId);
      expect(turn?.input.text).toBe(kept.text);
    }
  });

  test("a try again with no input kept writes nothing", async () => {
    const h = harness({ kept: null });
    expect(
      await h.turns.retry(conversationTurnIdSchema.parse(crypto.randomUUID())),
    ).toEqual({ outcome: "input_gone" });
    expect(h.issued).toEqual([]);
    expect(h.enqueued).toEqual([]);
  });

  test("before any permit: an unknown agent, no release, or a text too long", async () => {
    const unknown = harness();
    expect(
      (await unknown.turns.start({ ...unknown.request, agentId: WORKSPACE }))
        .outcome,
    ).toBe("unknown_agent");
    const noRelease = harness({ release: null });
    expect((await noRelease.turns.start(noRelease.request)).outcome).toBe(
      "no_active_release",
    );
    const long = harness();
    expect(
      (
        await long.turns.start({
          ...long.request,
          text: "x".repeat(1_000_000),
        })
      ).outcome,
    ).toBe("too_long");
    for (const h of [unknown, noRelease, long]) expect(h.issued).toEqual([]);
  });
});
