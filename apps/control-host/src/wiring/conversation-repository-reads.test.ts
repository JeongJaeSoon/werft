import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type AgentGitHubSettingsRow,
  CONVERSATION_TOPIC_SESSION_MAX_BYTES,
  type ConversationRuntimeTurn,
  type ConversationTurnId,
  conversationCallKeySchema,
  conversationIdSchema,
  conversationInstructionsRoom,
  conversationRuntimeIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  GITHUB_CEILING_NONE,
  GITHUB_FEATURES_NONE,
} from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import {
  activateRelease,
  makeFixtureRelease,
  releaseAgent,
  TEST_MODEL,
} from "@werft-ai/db/testing/spec-pins";
import { turnReported, turnTaken } from "@werft-ai/db/testing/topic-turn-rows";
import {
  type AgentRecord,
  type ConversationChannelBinding,
  type ConversationToolTurn,
  conversationAgentText,
  createGitHubGate,
  type GitHubApi,
  type GitHubConnection,
  type GitHubGateReceipt,
  type SessionCatalog,
  TASK_REACH_TEXT,
} from "@werft-ai/platform";
import { defaultSwitches } from "@werft-ai/platform/testing/session-tools";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createTopicSessionsMoved } from "../api/api-metrics.ts";
import {
  PRESS_CATALOG,
  proposalPressStage,
} from "../testing/proposal-press.ts";
import { createSlackChannelSharingReader } from "./chat-slack.ts";
import {
  agentServersOn,
  wireConversationReads,
  wireConversationRepositoryReads,
} from "./conversation-repository-reads.ts";
import { wireGitHubAgentContext } from "./github-agent-context.ts";

// What the agent store reads back, as a real agent's card holds.
const CAPABILITIES = { tools: ["Read"], mcp: null, forbidden: [] };
const NOW = Date.parse("2026-12-15T00:00:00.000Z");
const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
// Made here: no file holds a value shaped like a commit.
const sha = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(20)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");
const CATALOG = {
  connections: {},
  repositories: {
    web: {
      url: "https://github.com/acme/web.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
} satisfies SessionCatalog;
const ROW: AgentGitHubSettingsRow = {
  repositories: ["web"],
  features: { ...GITHUB_FEATURES_NONE },
  actionsAllow: [],
  startRepositoryId: null,
  pushAttached: null,
  revision: 2,
  updatedBy: crypto.randomUUID(),
};

/** The reads as the API assembles them, over a GitHub and a Slack double. */
function wired() {
  const commit = sha();
  const root = sha();
  const file = sha();
  const state = {
    binding: {
      channelId: "C1",
      externalShared: false,
      sharingObservedAt: new Date(NOW - 60_000),
    } as ConversationChannelBinding | null,
    slack: "internal" as "internal" | "external",
    /** What the binding heard while Slack was asked; null for nothing. */
    heardMeanwhile: null as "internal" | "external" | null,
  };
  const issued: unknown[] = [];
  const receipts: GitHubGateReceipt[] = [];
  const asked: string[] = [];
  const written: unknown[] = [];
  const api = {
    getRepository: async () => ({
      id: 1,
      defaultBranch: "main",
      private: true,
    }),
    getBranchHead: async () => ({ commitSha: commit, treeSha: root }),
    readTree: async () => ({
      entries: [
        { name: "a.ts", mode: "100644", type: "blob", sha: file, size: 4 },
      ],
      truncated: false,
    }),
    readBlob: async () => new TextEncoder().encode("one\n"),
  } as unknown as GitHubApi;
  const connection: GitHubConnection = {
    kind: "app",
    githubCom: true,
    appId: 7,
    installed: async () => true,
    installedOn: async (repos) =>
      new Map(repos.map((repo) => [`${repo.owner}/${repo.name}`, true])),
    quotaKey: async () => "author:quota",
    credential: async (repo, permissions, use) => {
      issued.push({ repo, permissions, use });
      return {
        credential: {
          username: "x-access-token",
          password: crypto.randomUUID(),
        },
        fresh: true,
      };
    },
    api: () => api,
    writeApi: () => api,
  };
  const gate = createGitHubGate({
    store: {
      context: async () => null,
      findDispatch: async () => null,
      holdForRun: async () => true,
      recordReceipt: async (receipt) => {
        receipts.push(receipt);
        return "receipt-1";
      },
      ownPullRequest: async () => null,
    },
    catalog: CATALOG,
    connections: () => ({ kind: "fixed", connection }),
    agents: wireGitHubAgentContext({
      agents: {
        get: async (workspaceId, agentId) =>
          workspaceId === WORKSPACE && agentId === AGENT
            ? ({ active_settings: null } as unknown as AgentRecord)
            : null,
      },
      store: {
        enabled: async (workspaceId, agentId) =>
          workspaceId === WORKSPACE && agentId === AGENT ? true : null,
        settings: async () => ROW,
        repositoryCeiling: async () => ({
          repository_ids: ["web"],
          github_app_repositories: "listed",
        }),
      },
      githubSettings: {
        get: async () => ({ ceiling: GITHUB_CEILING_NONE, revision: 4 }),
      },
    }),
  });
  const places: unknown[] = [];
  const reads = wireConversationRepositoryReads({
    gate,
    store: {
      channelBinding: async () => state.binding,
      markInternalRead: async () => true,
      recordRepositoryRead: async (_turnId, place) => {
        places.push(place);
        return "recorded";
      },
      closeRepositoryReads: async () => {},
      repositoryReadsClosed: async () => false,
      tallyRepositoryRead: async () => {},
    },
    // The reader the API asks with: the agent's own app and bot token.
    sharing: createSlackChannelSharingReader({
      apps: { findForAgent: async () => ({ id: "app-1" }) as never },
      secrets: { get: async () => "bot-token-test" as never },
      slack: {
        channelSharing: async (_token, channelId) => {
          asked.push(channelId);
          return { sharing: state.slack, organizations: [] };
        },
      },
      bindings: {
        recordExternalShared: async (agentId, channelId, shared) => {
          written.push([agentId, channelId, shared]);
          return state.heardMeanwhile ?? (shared ? "external" : "internal");
        },
      },
    }),
    switchesOf: defaultSwitches,
    catalog: CATALOG,
    now: () => new Date(NOW),
  });
  const turn: ConversationToolTurn = {
    turnId: conversationTurnIdSchema.parse(crypto.randomUUID()),
    workspaceId: WORKSPACE,
    agentId: AGENT,
    conversationId: conversationIdSchema.parse(crypto.randomUUID()),
    topicId: conversationTopicIdSchema.parse(crypto.randomUUID()),
    requester: { kind: "agent", id: AGENT },
    installationId: crypto.randomUUID(),
    place: { kind: "channel", teamId: "T1", channelId: "C1", private: true },
    thread: null,
  };
  const readFile = () =>
    reads.reads.call(turn, {
      tool: "read_repository_file",
      args: { repository: "web", path: "a.ts" },
    });
  return {
    state,
    reads,
    readFile,
    issued,
    receipts,
    asked,
    written,
    places,
    commit,
  };
}

describe("wireConversationRepositoryReads", () => {
  test("the agent's own turn reads a file through the gate judged on the agent's context: a read-only conversation token, and its receipt on the workspace", async () => {
    const w = wired();
    const answered = await w.readFile();
    expect(answered.outcome).toBe("read");
    expect(w.issued).toEqual([
      {
        repo: { owner: "acme", name: "web" },
        permissions: { contents: "read" },
        use: "conversation_read",
      },
    ]);
    expect(w.receipts).toHaveLength(1);
    expect(w.receipts[0]).toMatchObject({
      sessionId: null,
      workspaceId: WORKSPACE,
      operation: "mint_github_token",
      result: {
        agent_id: AGENT,
        repository_id: "web",
        purpose: "conversation_read",
        permissions: { contents: "read" },
      },
    });
    expect(w.places).toEqual([
      {
        kind: "file",
        repository: "web",
        path: "a.ts",
        number: null,
        commit: w.commit,
      },
    ]);
    // Told a minute ago: Slack is not asked.
    expect(w.asked).toEqual([]);
  });

  test("Slack's word from 5 minutes 1 second ago is asked again with the agent's app, once, and the answer is written on the channel's binding", async () => {
    const w = wired();
    w.state.binding = {
      channelId: "C1",
      externalShared: false,
      sharingObservedAt: new Date(NOW - 301_000),
    };
    expect((await w.readFile()).outcome).toBe("read");
    expect(w.asked).toEqual(["C1"]);
    expect(w.written).toEqual([[AGENT, "C1", false]]);
  });

  test("asked again and told the channel is shared now, the share is written on the binding and nothing is read", async () => {
    const w = wired();
    w.state.binding = {
      channelId: "C1",
      externalShared: false,
      sharingObservedAt: null,
    };
    w.state.slack = "external";
    expect(await w.readFile()).toEqual({
      outcome: "refused",
      reason: "external_shared_channel",
    });
    expect(w.written).toEqual([[AGENT, "C1", true]]);
    expect(w.issued).toEqual([]);
    expect(w.places).toEqual([]);
  });

  test("a share heard while Slack was still answering that there is none refuses the read that asked", async () => {
    const w = wired();
    w.state.binding = {
      channelId: "C1",
      externalShared: false,
      sharingObservedAt: null,
    };
    w.state.heardMeanwhile = "external";
    expect(await w.readFile()).toEqual({
      outcome: "refused",
      reason: "external_shared_channel",
    });
    expect(w.issued).toEqual([]);
  });

  test("Slack's word from 4 minutes 59 seconds ago is not asked again, and nothing is written", async () => {
    const w = wired();
    w.state.binding = {
      channelId: "C1",
      externalShared: false,
      sharingObservedAt: new Date(NOW - 299_000),
    };
    expect((await w.readFile()).outcome).toBe("read");
    expect(w.asked).toEqual([]);
    expect(w.written).toEqual([]);
  });

  test("what a turn's agent may read now is asked of the gate with the turn's workspace and agent", async () => {
    const w = wired();
    const scope = (agentId: string) =>
      ({
        scope: { workspace_id: WORKSPACE, agent_id: agentId },
      }) as ConversationRuntimeTurn;
    expect(await w.reads.readable(scope(AGENT))).toBe('[["web"],false]');
    await expect(w.reads.readable(scope(crypto.randomUUID()))).rejects.toThrow(
      "The agent was not found",
    );
    expect(w.issued).toEqual([]);
  });
});

describe("wireConversationReads", () => {
  let client: PGlite;
  let db: Database;
  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  }, 60_000);
  afterAll(async () => {
    await client.close();
  });

  test("a topic's turn is told its agent's active release's instructions: never a draft's, an earlier release's again after a rollback, and none in another workspace", async () => {
    const workspaceId = crypto.randomUUID();
    const first = await makeFixtureRelease(db, {
      workspaceId,
      card: { capabilities: CAPABILITIES, agents_md: "Answer in Korean." },
    });
    const { agentId } = await releaseAgent(db, first);
    let last: unknown = null;
    // An API process each time: what one kept of the session, the next reads.
    const api = (
      topicSessionsMoved: ReturnType<typeof createTopicSessionsMoved>,
    ) =>
      wireConversationReads(topicSessionsMoved, {
        db,
        catalog: PRESS_CATALOG,
        store: { previousTurn: () => Promise.resolve(last) },
        logger: { warn() {} },
      } as unknown as Parameters<typeof wireConversationReads>[1]);
    const conversations = schema.createPostgresConversationStore(db);
    const place = { teamId: "T1", channelId: "C1" };
    const conversation = await conversations.findOrCreateConversation({
      kind: "channel",
      workspaceId,
      agentId,
      ...place,
    });
    const topic = await conversations.findOrCreateThreadTopic(conversation.id, {
      ...place,
      threadTs: "1792800000.000100",
    });
    const scope = {
      workspace_id: workspaceId,
      agent_id: agentId,
      conversation_id: conversation.id,
      topic_id: topic.id,
    };
    const told = async (runtime: string = scope.topic_id) => {
      const turnId = conversationTurnIdSchema.parse(crypto.randomUUID());
      const runtimeId = conversationRuntimeIdSchema.parse(runtime);
      await turnTaken(db, { turn_id: turnId, scope }, runtimeId, new Date());
      const topicSessionsMoved = createTopicSessionsMoved();
      const { topicSessionChecks } = api(topicSessionsMoved);
      const out = await topicSessionChecks.handOut(
        {
          turn_id: turnId,
          scope,
          input: { text: "hi" },
          fresh_input: { text: "hi" },
        } as ConversationRuntimeTurn,
        runtimeId,
        true,
      );
      await turnReported(db, turnId, true, new Date());
      last = {
        turnId,
        ended: true,
        sources: [],
        overflow: false,
        readInternal: false,
        toldNotes: true,
      };
      return {
        started: out.fresh_input.text,
        notice: out.instructions_notice,
        moved: topicSessionsMoved.family().samples[0]?.value,
      };
    };

    const { started } = await told();
    expect(started).toContain('Your name is "fixture agent".');
    expect(started).toContain("Answer in Korean.");
    expect(started).toContain(TASK_REACH_TEXT);

    const [release] = await db
      .select()
      .from(schema.agentReleases)
      .where(eq(schema.agentReleases.id, first));
    if (release === undefined) throw new Error("release vanished");
    const versionId = crypto.randomUUID();
    await db.insert(schema.agentVersions).values({
      id: versionId,
      agentId,
      versionNo: 2,
      card: {
        model: TEST_MODEL,
        capabilities: CAPABILITIES,
        agents_md: "Answer in Japanese.",
      },
      contentSha256: sha256(versionId),
    });
    const draft = `sha256:${sha256("draft")}`;
    await db
      .insert(schema.agentReleases)
      .values({ ...release, id: draft, versionId });
    expect((await told()).notice).toBeUndefined();
    await activateRelease(db, draft);
    expect((await told()).notice).toContain("Answer in Japanese.");
    await activateRelease(db, first);
    expect((await told()).notice).toContain("Answer in Korean.");
    await db
      .update(schema.agents)
      .set({ name: "docs keeper" })
      .where(eq(schema.agents.id, agentId));
    expect(await told()).toMatchObject({
      notice: expect.stringContaining('Your name is "docs keeper".'),
      moved: 0,
    });
    expect((await told(crypto.randomUUID())).moved).toBe(1);

    expect(
      await schema.activeAgentCard(db, crypto.randomUUID(), agentId),
    ).toBeNull();
  });

  test("a turn's open tasks are judged by who is in its channel, and linked to this console", async () => {
    const stage = await proposalPressStage(db);
    // Its channel is one the agent is bound to, on an install verified now.
    await client.query(
      "UPDATE slack_installations SET status = 'verified', verified_at = now(), bot_user_id = 'U0BOT' WHERE workspace_id = $1",
      [stage.workspaceId],
    );
    await client.query(
      "UPDATE surface_bindings SET status = 'ready' WHERE workspace_id = $1",
      [stage.workspaceId],
    );
    const [turn] = (
      await client.query(
        `SELECT ct.id AS "turnId", ct.workspace_id AS "workspaceId",
           ct.agent_id AS "agentId", ct.conversation_id AS "conversationId",
           ct.topic_id AS "topicId",
           json_build_object('kind', 'channel', 'teamId', c.team_id,
             'channelId', c.channel_id, 'private', false) AS place
         FROM conversation_turns ct JOIN conversations c ON c.id = ct.conversation_id
         WHERE ct.id = $1`,
        [stage.turnId],
      )
    ).rows as object[];
    const task = {
      title: null,
      titleSources: [],
      status: "running",
      createdAt: new Date(0),
      threadTs: null,
      pullRequest: null,
    };
    const listed = async (outsiders: "absent" | "present") => {
      const { readTools } = wireConversationReads(createTopicSessionsMoved(), {
        db,
        catalog: PRESS_CATALOG,
        store: {
          admit: async () => ({
            outcome: "admitted",
            turn: {
              ...turn,
              requester: { kind: "operator", id: "op" },
              installationId: crypto.randomUUID(),
              thread: null,
            },
          }),
          askersOf: async () => ({ kind: "none" }),
          openTasks: async () => [
            { ...task, sessionId: "open", closedToGuests: false },
            { ...task, sessionId: "closed", closedToGuests: true },
          ],
          markInternalRead: async () => true,
          readTooMuch: async () => false,
        },
        sharing: { sharingOf: async () => "internal" },
        channels: { outsidersIn: async () => outsiders },
        consoleOrigin: "https://console.example",
        logger: { warn() {} },
      } as unknown as Parameters<typeof wireConversationReads>[1]);
      const read = await readTools.call({ tool: "list_open_tasks" } as never);
      if (read.outcome !== "read") throw new Error(read.outcome);
      return (JSON.parse(read.text).tasks as { link: string }[]).map(
        ({ link }) => link,
      );
    };
    const open = "https://console.example/sessions/open";
    expect(await listed("present")).toEqual([open]);
    expect(await listed("absent")).toEqual([
      open,
      "https://console.example/sessions/closed",
    ]);
  });

  test("a turn is told what holds of every task, and never which servers or repositories its agent has, wherever its channel is", async () => {
    const stage = await proposalPressStage(db);
    await db.insert(schema.workspaceMcpServers).values({
      id: crypto.randomUUID(),
      workspaceId: stage.workspaceId,
      name: "payroll",
      url: "https://payroll.example.com",
      authKind: "none",
      toolDefault: "allow_all",
      tools: [{ name: "post", description: null }],
    });
    const { rows } = await client.query<{
      conversation_id: string;
      topic_id: string;
    }>(
      "SELECT conversation_id, topic_id FROM conversation_turns WHERE id = $1",
      [stage.turnId],
    );
    const told = async () => {
      const { topicSessionChecks } = wireConversationReads(
        createTopicSessionsMoved(),
        {
          db,
          catalog: PRESS_CATALOG,
          store: { previousTurn: () => Promise.resolve(null) },
          sharing: { sharingOf: async () => null },
          logger: { warn() {} },
        } as unknown as Parameters<typeof wireConversationReads>[1],
      );
      const out = await topicSessionChecks.handOut(
        {
          turn_id: conversationTurnIdSchema.parse(crypto.randomUUID()),
          scope: {
            workspace_id: stage.workspaceId,
            agent_id: stage.agentId,
            ...rows[0],
          },
          input: { text: "hi" },
          fresh_input: { text: "hi" },
        } as unknown as ConversationRuntimeTurn,
        conversationRuntimeIdSchema.parse(crypto.randomUUID()),
        true,
      );
      return out.fresh_input.text;
    };
    // Internal, shared, and never heard of.
    for (const [externalShared, externalSharedAt] of [
      [false, new Date()],
      [true, new Date()],
      [false, null],
    ] as const) {
      await db
        .update(schema.surfaceBindings)
        .set({ externalShared, externalSharedAt })
        .where(eq(schema.surfaceBindings.agentId, stage.agentId));
      const text = await told();
      expect(text).toContain(TASK_REACH_TEXT);
      expect(text).not.toContain("payroll");
      expect(text).not.toContain("sandbox");
    }
  });

  test("a turn's permit is raised by the bytes of its agent's stored instructions, for its own calls alone, and never lowered", async () => {
    const stage = await proposalPressStage(db);
    const other = await proposalPressStage(db);
    const permits = schema.conversationTurnPermits;
    const bytesOf = async (turnId: ConversationTurnId) => {
      const [row] = await db
        .select({ bytes: permits.maxRequestBytes })
        .from(permits)
        .where(eq(permits.turnId, turnId));
      return row?.bytes;
    };
    for (const { turnId } of [stage, other]) {
      await db.insert(permits).values({
        turnId,
        tokenHash: Buffer.from(sha256(turnId), "hex"),
        rootKind: "none",
        connectionId: "conn",
        path: "/v1/messages",
        model: TEST_MODEL,
        maxTokens: 1,
        maxRequestBytes: CONVERSATION_TOPIC_SESSION_MAX_BYTES,
        callKey: conversationCallKeySchema.parse(`turn-${turnId}:m2`),
        expiresAt: new Date(),
      });
    }
    const release = await makeFixtureRelease(db, {
      workspaceId: stage.workspaceId,
      card: { capabilities: CAPABILITIES, agents_md: '지침\n"' },
    });
    const { agentId } = await releaseAgent(db, release);
    const { topicSessionChecks } = wireConversationReads(
      createTopicSessionsMoved(),
      {
        db,
        catalog: PRESS_CATALOG,
        store: { previousTurn: () => Promise.resolve(null) },
        logger: { warn() {} },
      } as unknown as Parameters<typeof wireConversationReads>[1],
    );
    const topicId = conversationTopicIdSchema.parse(crypto.randomUUID());
    await topicSessionChecks.handOut(
      {
        turn_id: stage.turnId,
        scope: {
          workspace_id: stage.workspaceId,
          agent_id: agentId,
          conversation_id: conversationIdSchema.parse(crypto.randomUUID()),
          topic_id: topicId,
        },
        input: { text: "hi" },
        fresh_input: { text: "hi" },
      } as ConversationRuntimeTurn,
      conversationRuntimeIdSchema.parse(crypto.randomUUID()),
      true,
      true,
    );
    const raised =
      CONVERSATION_TOPIC_SESSION_MAX_BYTES +
      conversationInstructionsRoom(
        conversationAgentText({
          name: "fixture agent",
          agentsMd: '지침\n"',
          language: null,
        }),
      );
    expect(await bytesOf(stage.turnId)).toBe(raised);
    expect(await bytesOf(other.turnId)).toBe(
      CONVERSATION_TOPIC_SESSION_MAX_BYTES,
    );
    await schema.allowTurnRequestBytes(db, stage.turnId, 1);
    expect(await bytesOf(stage.turnId)).toBe(raised);
  });

  test("the follow-up tool asks Slack whether the turn's channel is shared now, and refuses one where calls are off", async () => {
    const stage = await proposalPressStage(db);
    const asked: string[] = [];
    const turn = {
      turnId: stage.turnId,
      workspaceId: stage.workspaceId,
      agentId: stage.agentId,
      requester: { kind: "slack_user", id: "U0ASKER" },
      place: { kind: "channel" },
    } as unknown as ConversationToolTurn;
    const { followUpTool } = wireConversationReads(createTopicSessionsMoved(), {
      db,
      catalog: PRESS_CATALOG,
      store: {
        admit: async () => ({ outcome: "admitted", turn }),
        channelBinding: async () => ({
          channelId: "C1",
          externalShared: false,
          sharingObservedAt: null,
        }),
      },
      sharing: {
        sharingOf: async (_workspace: string, _agent: string, at: string) => {
          asked.push(at);
          return "external";
        },
      },
      waking: "on",
    } as unknown as Parameters<typeof wireConversationReads>[1]);
    const set = () =>
      followUpTool.call({
        args: { action: "set", after_minutes: 60, note: "look again" },
      } as unknown as Parameters<typeof followUpTool.call>[0]);
    const shared = {
      outcome: "refused",
      reason: "external_shared_channel",
    } as const;
    expect(await set()).not.toEqual(shared);
    await db
      .update(schema.workspaces)
      .set({ settings: { shared_channel_calls: false } })
      .where(eq(schema.workspaces.id, stage.workspaceId));
    expect(await set()).toEqual(shared);
    expect(asked).toEqual(["C1", "C1"]);
  });

  test("the follow-up tool's cancel says so in the turn's thread", async () => {
    const stage = await proposalPressStage(db);
    const id = crypto.randomUUID();
    const { rows } = await client.query<{ topic_id: string }>(
      `INSERT INTO conversation_follow_ups (id, workspace_id, agent_id,
         conversation_id, topic_id, armed_turn_id, asked_by_kind, asked_by_id,
         source_ts, due_at, note, state)
       SELECT $1, workspace_id, agent_id, conversation_id, topic_id, id,
         'slack_user', 'U0ASKER', '1792800000.000200',
         now() + interval '1 hour', 'look again', 'pending'
       FROM conversation_turns WHERE id = $2
       RETURNING topic_id`,
      [id, stage.turnId],
    );
    const turn = {
      turnId: stage.turnId,
      workspaceId: stage.workspaceId,
      agentId: stage.agentId,
      topicId: rows[0]?.topic_id,
      requester: { kind: "slack_user", id: "U0ASKER" },
      place: { kind: "channel" },
    } as unknown as ConversationToolTurn;
    const { followUpTool } = wireConversationReads(createTopicSessionsMoved(), {
      db,
      catalog: PRESS_CATALOG,
      store: { admit: async () => ({ outcome: "admitted", turn }) },
    } as unknown as Parameters<typeof wireConversationReads>[1]);
    expect(
      await followUpTool.call({
        args: { action: "cancel" },
      } as unknown as Parameters<typeof followUpTool.call>[0]),
    ).toEqual({ outcome: "cancelled" });
    const lines = await client.query(
      "SELECT 1 FROM slack_outbox WHERE dedupe_key = $1",
      [`mention_retry_notice:follow-up-cancelled:${id}`],
    );
    expect(lines.rows).toHaveLength(1);
  });

  test("a task's drafted repository is judged by the agent's own list over the database: written as its id, or refused", async () => {
    const stage = await proposalPressStage(db);
    const recorded: unknown[] = [];
    const turn = {
      turnId: stage.turnId,
      workspaceId: stage.workspaceId,
      agentId: stage.agentId,
      requester: { kind: "agent", id: stage.agentId },
      installationId: stage.installationId,
      place: { kind: "channel" },
      thread: null,
    } as unknown as ConversationToolTurn;
    const { readTools } = wireConversationReads(createTopicSessionsMoved(), {
      db,
      catalog: PRESS_CATALOG,
      store: {
        admit: async () => ({ outcome: "admitted", turn }),
        recordDecision: async ({ decision }: { decision: unknown }) => {
          recorded.push(decision);
          return { outcome: "recorded" };
        },
      },
    } as unknown as Parameters<typeof wireConversationReads>[1]);
    const propose = (repository: string) =>
      readTools.decide({
        decision: {
          tool: "propose_task",
          body: "b",
          goal: "g",
          done_when: "d",
          reason: "r",
          repository,
        },
      } as unknown as Parameters<typeof readTools.decide>[0]);

    expect(await propose("acme/werft-sandbox")).toEqual({
      outcome: "accepted",
    });
    expect(await propose("acme/elsewhere")).toEqual({
      outcome: "refused",
      reason: "unknown_repository",
    });
    // Its settings still list it.
    await db
      .update(schema.agents)
      .set({ githubEnabled: false })
      .where(eq(schema.agents.id, stage.agentId));
    expect(await propose("acme/werft-sandbox")).toEqual({
      outcome: "refused",
      reason: "unknown_repository",
    });
    expect(recorded).toEqual([
      expect.objectContaining({ repository: "sandbox" }),
    ]);
  });

  test("a read of another channel goes to the channel reads it was given", async () => {
    const turn = { place: { kind: "channel" } } as ConversationToolTurn;
    const calls: unknown[] = [];
    const { readTools } = wireConversationReads(createTopicSessionsMoved(), {
      db,
      catalog: PRESS_CATALOG,
      store: {
        admit: async () => ({ outcome: "admitted", turn }),
        readTooMuch: async () => false,
      },
      channels: {
        call: async (...asked: unknown[]) => {
          calls.push(asked);
          return { outcome: "read", text: "posts" };
        },
      },
    } as unknown as Parameters<typeof wireConversationReads>[1]);
    const read = { tool: "read_channel", args: { channel: "support" } };
    expect(
      await readTools.call(
        read as unknown as Parameters<typeof readTools.call>[0],
      ),
    ).toEqual({ outcome: "read", text: "posts" });
    expect(calls).toEqual([[turn, expect.objectContaining(read)]]);
  });

  test("a look-around's places are the repositories and the workspace MCP servers the agent has on, over the database", async () => {
    const stage = await proposalPressStage(db);
    const scope = { workspaceId: stage.workspaceId, agentId: stage.agentId };
    const [on, off] = [crypto.randomUUID(), crypto.randomUUID()];
    await db.insert(schema.workspaceMcpServers).values(
      [on, off].map((id) => ({
        id,
        workspaceId: stage.workspaceId,
        name: id === on ? "tracker" : "wiki",
        url: "https://mcp.example.com",
        authKind: "none" as const,
      })),
    );
    await db
      .insert(schema.agentWorkspaceMcpServersOff)
      .values({ ...scope, serverId: off });
    const recorded: unknown[] = [];
    const turn = {
      ...scope,
      requester: { kind: "user", id: crypto.randomUUID() },
      installationId: stage.installationId,
      place: { kind: "channel" },
      thread: null,
    } as unknown as ConversationToolTurn;
    const { readTools } = wireConversationReads(createTopicSessionsMoved(), {
      db,
      catalog: PRESS_CATALOG,
      store: {
        admit: async () => ({ outcome: "admitted", turn }),
        channelBinding: async () => ({
          externalShared: false,
          sharingObservedAt: new Date(),
        }),
        recordDecision: async ({ sources }: { sources: unknown }) => {
          recorded.push(sources);
          return { outcome: "recorded" };
        },
      },
    } as unknown as Parameters<typeof wireConversationReads>[1]);
    const watch = (server: string) =>
      readTools.decide({
        decision: {
          tool: "propose_routine",
          body: "b",
          name: "n",
          instructions: "i",
          schedule: { kind: "daily", time: "09:00" },
          time_zone: "Asia/Seoul",
          sources: [
            { kind: "code", repository: "acme/werft-sandbox" },
            { kind: "connector", server },
          ],
          reason: "r",
        },
      } as unknown as Parameters<typeof readTools.decide>[0]);

    expect(await watch("tracker")).toEqual({ outcome: "accepted" });
    expect(await watch("wiki")).toEqual({
      outcome: "refused",
      reason: "unknown_server",
    });
    expect(recorded).toEqual([
      [
        {
          kind: "code",
          repositoryId: "sandbox",
          name: "acme/werft-sandbox",
        },
        { kind: "connector", serverId: on, name: "tracker" },
      ],
    ]);
  });
});

test("a turn has no server that was imported and not yet connected", async () => {
  const rows = [
    { serverId: "on", on: true },
    { serverId: "off", on: false },
    { serverId: "imported", on: true, unchecked: true },
  ];
  const serversOn = agentServersOn({ list: async () => rows as never });
  expect(
    (await serversOn("workspace", "agent")).map((server) => server.serverId),
  ).toEqual(["on"]);
});
