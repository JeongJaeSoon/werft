import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CONVERSATION_TURN_DECISION_VALUES,
  CONVERSATION_TURN_LEASE_MS,
  calledModel,
  conversationCallKeySchema,
  conversationDecisionToolsKnown,
  conversationIdSchema,
  conversationInputIdSchema,
  conversationJudgmentIdSchema,
  conversationRuntimeIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  TASK_PROPOSAL_OPEN_FOR_MS,
  TURN_MAX_TOKENS,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import {
  type ConversationCalls,
  type ConversationTurnQueue,
  createConversationCalls,
  createConversationReadTools,
  createUnsolicitedTurnSpeaker,
  inboundHandling,
  type M1Judge,
  OVERHEARD_FRESH_MS,
  runReplyJudgments,
  SecretKey,
  UNTOLD_TURN_TAKE_MS,
  type UnsolicitedTurnRequest,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  createUnsolicitedConversationTurns,
  TURN_TAKE_MS,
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
    /** What Slack granted the agent's app. */
    botScopes?: readonly string[];
  } = {},
) {
  const issued: Parameters<ConversationCalls["issueUnsolicitedTurn"]>[0][] = [];
  const enqueued: Enqueued[] = [];
  const ended: string[] = [];
  const released: string[] = [];
  const turns = createUnsolicitedConversationTurns({
    slackGrant: async () => ({ botScopes: options.botScopes ?? [] }),
    calls: {
      async issueUnsolicitedTurn(input) {
        issued.push(input);
        return (
          options.issue ?? {
            outcome: "issued",
            token: PERMIT,
            expiresAt: new Date(Date.now() + 180_000),
            place: "channel",
            listen: "free",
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
          active_settings:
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

describe("an unasked turn's start", () => {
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

  test("is granted and run on the model its card's family name calls", async () => {
    const h = harness({
      release: {
        id: "release-1",
        connection_id: "anthropic",
        runtime_config_snapshot: { model: "sonnet" },
      },
    });
    expect((await h.turns.start(h.request)).outcome).toBe("queued");
    const model = calledModel("sonnet");
    expect(h.issued[0]).toMatchObject({ model });
    expect(h.enqueued[0]?.[0]).toMatchObject({ model });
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
      call: { max_tokens: TURN_MAX_TOKENS },
      input: { id: h.request.target.inputId, text: h.request.text },
      decision_tools: ["reply", "no_reply", "propose_task"],
    });
    expect(at).toMatchObject({ inputId: h.request.target.inputId, attempt: 1 });
    expect(h.released).toEqual([h.issued[0]?.turnId as string]);
    expect(h.ended).toEqual([]);
  });

  test("the agent's own turn in a channel that hears mentions alone is queued to answer or stay quiet, not to propose", async () => {
    for (const listen of ["mention", "off"] as const) {
      const h = harness({
        issue: {
          outcome: "issued",
          token: `wec_${crypto.randomUUID()}`,
          expiresAt: new Date(Date.now() + 180_000),
          place: "channel",
          listen,
        },
      });
      expect((await h.turns.start(h.request)).outcome).toBe("queued");
      expect(h.enqueued[0]?.[0].decision_tools).toEqual(["reply", "no_reply"]);
    }
  });

  test("the agent's own turn in a channel is queued with the repository read tools; one whose place is a DM with none", async () => {
    const h = harness();
    await h.turns.start(h.request);
    expect(h.enqueued[0]?.[0].repository_read_tools).toEqual([
      "list_repositories",
      "read_repository_tree",
      "read_repository_file",
      "read_pull_request",
      "read_pull_request_files",
      "read_ci_status",
      "read_ci_log",
    ]);
    // Nobody asked it: it sets no follow-up.
    expect(h.enqueued[0]?.[0]).not.toHaveProperty("follow_up_tools");
    const dm = harness({
      issue: {
        outcome: "issued",
        token: `wec_${crypto.randomUUID()}`,
        expiresAt: new Date(Date.now() + 180_000),
        place: "dm",
        listen: "free",
      },
    });
    await dm.turns.start(dm.request);
    expect(dm.enqueued).toHaveLength(1);
    expect(dm.enqueued[0]?.[0]).not.toHaveProperty("repository_read_tools");
  });

  test("a reply in a thread the agent is in, and a By The Way question in one of work going on, get the channel read tools; a post it only overheard gets none", async () => {
    const given = async (
      priorityClass: "overheard" | "engaged" | "called",
      botScopes: readonly string[] = [],
    ) => {
      const h = harness({ botScopes });
      await h.turns.start({ ...h.request, priorityClass });
      return h.enqueued[0]?.[0].channel_read_tools;
    };
    expect(await given("engaged")).toEqual(["read_channel"]);
    expect(await given("called")).toEqual(["read_channel"]);
    const searches = ["search:read.public"];
    expect(await given("engaged", searches)).toEqual([
      "read_channel",
      "search_channels",
    ]);
    expect(await given("overheard", searches)).toBeUndefined();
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

  test("a person's reply in a thread the agent is in, which ends untaken with nothing said, is queued to wait 30 min for a runtime; an overheard post's, 30 s", async () => {
    const waitOf = async (priorityClass: "overheard" | "engaged") => {
      const h = harness();
      await h.turns.start({ ...h.request, priorityClass });
      const [[, entry] = []] = h.enqueued;
      if (entry === undefined) throw new Error("nothing was queued");
      return entry.takeBy.getTime() - (entry.now?.getTime() ?? Number.NaN);
    };

    expect(await waitOf("engaged")).toBe(UNTOLD_TURN_TAKE_MS);
    expect(await waitOf("overheard")).toBe(TURN_TAKE_MS);
    expect([UNTOLD_TURN_TAKE_MS, TURN_TAKE_MS]).toEqual([30 * 60_000, 30_000]);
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

describe("an agent's own proposal by the channel's listening, through the real stores", () => {
  const TEAM = "T0LISTEN";
  const CHANNEL = "C0LISTEN";
  const APP = "A0LISTEN";
  const MODEL = "claude-haiku-4-5";
  const THREAD = "100.000001";
  const REPLY = "100.000002";
  const WORDS = "The nightly build keeps failing. I can look into it.";
  type Listen = "free" | "mention" | "off";

  let client: PGlite;
  let db: schema.Database;
  const secretKey = SecretKey.fromHex(
    randomBytes(32).toString("hex"),
    "TEST_KEY",
  );

  beforeEach(async () => {
    client = await migratedPGlite();
    await client.exec("SET session_replication_role = replica");
    db = drizzle(client, { schema: tables }) as unknown as schema.Database;
  }, 60_000);
  afterEach(() => client.close());

  /** An active agent, rollout on, bound to a channel as `listen` says. */
  async function place(listen: Listen) {
    const workspaceId = crypto.randomUUID();
    const agentId = crypto.randomUUID();
    const teamId = crypto.randomUUID();
    const installationId = crypto.randomUUID();
    const topicId = conversationTopicIdSchema.parse(crypto.randomUUID());
    const conversationId = conversationIdSchema.parse(crypto.randomUUID());
    await client.query(
      "INSERT INTO member_teams (id, workspace_id, name) VALUES ($1, $2, 'team')",
      [teamId, workspaceId],
    );
    await fixtureAgent(db, {
      id: agentId,
      workspaceId,
      managingTeamId: teamId,
      slug: "agent",
      name: "agent",
      status: "active",
      conversationRollout: "on",
    });
    await client.query(
      "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, $3, $4)",
      [installationId, workspaceId, APP, TEAM],
    );
    await client.query(
      "INSERT INTO slack_apps (id, workspace_id, kind, state, redirect_url, app_id, client_id, agent_id) VALUES ($1, $2, 'agent', 'created', 'https://console.example/slack', $3, 'client', $4)",
      [crypto.randomUUID(), workspaceId, APP, agentId],
    );
    await client.query(
      `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
         installation_id, external_surface_id, surface_kind, mode, listen,
         ceiling_actions, ceiling_disclosure, status, m1_judgments_per_hour)
       VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'on', $6, '{}',
         'full', 'ready', 12)`,
      [
        crypto.randomUUID(),
        workspaceId,
        agentId,
        installationId,
        CHANNEL,
        listen,
      ],
    );
    await client.query(
      "INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id) VALUES ($1, $2, $3, 'channel', $4, $5)",
      [conversationId, workspaceId, agentId, TEAM, CHANNEL],
    );
    await client.query(
      "INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id, conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts) VALUES ($1, $2, $3, $4, 'channel', $5, $6, $7)",
      [topicId, workspaceId, agentId, conversationId, TEAM, CHANNEL, THREAD],
    );
    return { workspaceId, agentId, topicId };
  }

  /**
   * A person's unmentioned reply in a thread the agent took part in, taken
   * as the api and slack roles do: held, judged to speak, made a turn,
   * queued, and leased by a runtime that knows every decision tool.
   */
  async function replied(listen: Listen) {
    const at = await place(listen);
    const handling = inboundHandling({
      place: "channel",
      work: "none",
      engaged: true,
      input: "reply",
      rollout: "on",
      mode: "on",
      listen,
      lifecycleStop: null,
    });
    await db.transaction((tx) =>
      schema.holdBufferedInput(
        tx,
        { workspaceId: at.workspaceId, agentId: at.agentId, teamId: TEAM },
        {
          topicId: at.topicId,
          channelId: CHANNEL,
          ts: REPLY,
          buffered: { body: "the nightly failed again", slackUserId: "U0P" },
          judgment: "m1_engaged",
        },
      ),
    );
    const catalog = {
      connections: {
        anthropic: {
          provider: {
            kind: "anthropic",
            endpoint: "https://api.anthropic.com",
          },
          models: [MODEL],
        },
      },
    } as never;
    const queue = schema.createPostgresConversationTurnQueue(db, secretKey);
    const turns = createUnsolicitedConversationTurns({
      slackGrant: async () => null,
      calls: createConversationCalls({
        store: schema.createPostgresConversationCalls(db),
        catalog,
      }),
      queue,
      statuses: schema.createPostgresMentionTurnStatuses(db),
      agents: {
        get: async () => ({
          active_settings: {
            id: "release-1",
            connection_id: "anthropic",
            runtime_config_snapshot: { model: MODEL },
          },
        }),
      } as never,
      catalog,
      runtimeKinds: ["claude_agent_sdk"],
    });
    const judge: Pick<M1Judge, "judge"> = {
      judge: async (subject) => ({
        record: {
          verdict: {
            outcome: "judged",
            decision: "speak",
            reason: "needs_agent",
          },
          refs: subject.posts.map((post) => post.ts),
          sources: { keys: [], overflow: false },
          releaseId: null,
          callKey: conversationCallKeySchema.parse(`${subject.key}:m1`),
          attempts: 1,
          summary: null,
          target: REPLY,
        },
        left: [],
        modelCalled: true,
      }),
    };
    await runReplyJudgments({
      store: schema.createPostgresM1JudgmentStore(db),
      judge,
      speaker: createUnsolicitedTurnSpeaker({
        start: (request) => turns.start(request),
        answers: schema.createPostgresJudgmentAnswers(db),
        logger: { info: () => {} },
      }),
      logger: { warn: () => {}, info: () => {} },
      deadline: Number.POSITIVE_INFINITY,
    });
    const runtimeId = conversationRuntimeIdSchema.parse(crypto.randomUUID());
    const leased = await queue.lease({
      runtimeId,
      now: new Date(),
      leaseMs: CONVERSATION_TURN_LEASE_MS,
    });
    return { ...at, handling, runtimeId, leased };
  }

  const unused = new Proxy(
    {},
    {
      get: () => () => {
        throw new Error("not part of a proposal");
      },
    },
  ) as never;

  /** The turn ends on propose_task, then the slack role's pass runs its effect. */
  async function proposes(scene: Awaited<ReturnType<typeof replied>>) {
    if (scene.leased === null) throw new Error("no turn was handed out");
    const { turn_id: turnId, lease_id: leaseId } = scene.leased;
    const decided = await createConversationReadTools({
      store: schema.createPostgresConversationReadToolStore(db),
      threads: unused,
      door: unused,
      contexts: unused,
      sharingOf: unused,
    }).decide({
      runtimeId: scene.runtimeId,
      turnId,
      leaseId,
      decision: {
        tool: "propose_task",
        body: WORDS,
        goal: "find why the nightly build fails",
        done_when: "the cause is written up in the thread",
        reason: "it failed again",
      },
    });
    const posted = await schema
      .createPostgresConversationReplies(
        db,
        schema.createPostgresSlackOutboxStore(db),
        schema.createPostgresConversationProposals(db, {
          openForMs: async () => TASK_PROPOSAL_OPEN_FOR_MS,
        }),
        schema.createPostgresConversationRoutineProposals(db, {
          openForMs: async () => TASK_PROPOSAL_OPEN_FOR_MS,
        }),
      )
      .post(turnId);
    const { rows } = await client.query(
      `SELECT o.kind, o.thread_ts, o.body ->> 'text' AS text, t.task_effect
       FROM conversation_turns t
       LEFT JOIN slack_outbox o ON o.conversation_turn_id = t.id
       WHERE t.id = $1`,
      [turnId],
    );
    return { decided, posted, rows };
  }

  const leasedTools = (scene: Awaited<ReturnType<typeof replied>>) =>
    conversationDecisionToolsKnown(
      scene.leased?.decision_tools ?? [],
      CONVERSATION_TURN_DECISION_VALUES,
    );

  test("listen 'mention', a thread the agent took part in: the turn may reply or stay quiet, and is not handed propose_task", async () => {
    const scene = await replied("mention");
    // The reply still passes the channel's listening, as before.
    expect(scene.handling).toEqual({ kind: "table", handling: "m1" });
    expect(leasedTools(scene)).toEqual(["reply", "no_reply"]);
  }, 60_000);

  test("listen 'mention': a propose_task decision posts nothing, and the turn says why", async () => {
    const scene = await replied("mention");
    expect(await proposes(scene)).toEqual({
      decided: { outcome: "accepted" },
      posted: "none",
      rows: [
        {
          kind: null,
          thread_ts: null,
          text: null,
          task_effect: "channel_mention_only",
        },
      ],
    });
  }, 60_000);

  test("listen turned to 'mention' after the turn was handed out: the proposal reaches no outbox", async () => {
    const scene = await replied("free");
    expect(leasedTools(scene)).toEqual(["reply", "no_reply", "propose_task"]);
    await client.query(
      "UPDATE surface_bindings SET listen = 'mention' WHERE agent_id = $1",
      [scene.agentId],
    );
    const done = await proposes(scene);
    expect(done.posted).toBe("none");
    expect(done.rows).toEqual([
      {
        kind: null,
        thread_ts: null,
        text: null,
        task_effect: "channel_mention_only",
      },
    ]);
  }, 60_000);

  test("listen 'free': the turn is handed propose_task, and its proposal reaches the Slack outbox", async () => {
    const scene = await replied("free");
    expect(leasedTools(scene)).toEqual(["reply", "no_reply", "propose_task"]);
    expect(await proposes(scene)).toEqual({
      decided: { outcome: "accepted" },
      posted: "enqueued",
      rows: [
        {
          kind: "task_proposal",
          thread_ts: THREAD,
          text: WORDS,
          task_effect: "proposed",
        },
      ],
    });
  }, 60_000);

  test("listen 'off' hands out no turn of the same reply", async () => {
    const scene = await replied("off");
    expect(scene.handling).toEqual({ kind: "table", handling: "drop" });
    expect(scene.leased).toBeNull();
  }, 60_000);
});
