import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  type AgentGitHubSettingsRow,
  type ConversationRuntimeTurn,
  type ConversationTurnId,
  conversationIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  GITHUB_CEILING_NONE,
  GITHUB_FEATURES_NONE,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  activeAgentsMd,
  agentReleases,
  agentVersions,
  type Database,
} from "@werft-ai/db";
import {
  activateRelease,
  makeFixtureRelease,
  releaseAgent,
  TEST_MODEL,
} from "@werft-ai/db/testing/spec-pins";
import {
  type AgentRecord,
  type ConversationChannelBinding,
  type ConversationToolTurn,
  createGitHubGate,
  type GitHubApi,
  type GitHubConnection,
  type GitHubGateReceipt,
  type SessionCatalog,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createSlackChannelSharingReader } from "./chat-slack.ts";
import {
  wireConversationReads,
  wireConversationRepositoryReads,
} from "./conversation-repository-reads.ts";
import { wireGitHubAgentContext } from "./github-agent-context.ts";

const NOW = Date.parse("2026-12-15T00:00:00.000Z");
const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
// Made here: no file holds a value shaped like a commit.
const sha = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(20)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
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
  pushApproval: false,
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
          password: ["made", "for", "this", "test"].join("-"),
        },
        fresh: true,
      };
    },
    api: () => api,
  };
  const gate = createGitHubGate({
    store: {
      context: async () => null,
      findDispatch: async () => null,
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
            ? ({ active_release: null } as unknown as AgentRecord)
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
      recordRepositoryRead: async (_turnId, place) => {
        places.push(place);
        return "recorded";
      },
      tallyRepositoryRead: async () => {},
    },
    // The reader the API asks with: the agent's own app and bot token.
    sharing: createSlackChannelSharingReader({
      apps: { findForAgent: async () => ({ id: "app-1" }) as never },
      secrets: { get: async () => "bot-token-test" as never },
      slack: {
        channelSharing: async (_token, channelId) => {
          asked.push(channelId);
          return state.slack;
        },
      },
      bindings: {
        recordExternalShared: async (agentId, channelId, shared) => {
          written.push([agentId, channelId, shared]);
          return true;
        },
      },
    }),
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

describe("the instructions a topic's turn starts from", () => {
  test("are the active release's at that turn: never a draft's, and an earlier release's again after a rollback", async () => {
    const client = await migratedPGlite();
    const db = drizzle(client, { schema }) as unknown as Database;
    const workspaceId = crypto.randomUUID();
    const first = await makeFixtureRelease(db, {
      workspaceId,
      card: { agents_md: "Answer in Korean." },
    });
    const { agentId } = await releaseAgent(db, first);
    const last: { turnId: ConversationTurnId | null } = { turnId: null };
    const { topicSessionChecks } = wireConversationReads({
      db,
      contexts: {
        assemble: async (_topic: unknown, input: { instructions: string }) => ({
          outcome: "assembled",
          text: input.instructions,
          sources: { keys: [], overflow: false },
        }),
        recordsDeletedAt: async () => null,
        anyDeleted: async () => false,
      },
      store: {
        previousTurn: async () =>
          last.turnId === null
            ? null
            : {
                turnId: last.turnId,
                ended: true,
                sources: [],
                overflow: false,
              },
      },
      // Read by the read tools and the repository reads, which no turn here uses.
    } as unknown as Parameters<typeof wireConversationReads>[0]);
    const scope = {
      workspace_id: workspaceId,
      agent_id: agentId,
      conversation_id: conversationIdSchema.parse(crypto.randomUUID()),
      topic_id: conversationTopicIdSchema.parse(crypto.randomUUID()),
    };
    const turn = async () => {
      const turnId = conversationTurnIdSchema.parse(crypto.randomUUID());
      const out = await topicSessionChecks.handOut({
        turn_id: turnId,
        scope,
        input: { text: "hi" },
        fresh_input: { text: "hi" },
      } as ConversationRuntimeTurn);
      topicSessionChecks.ended(turnId, true);
      last.turnId = turnId;
      return [out.topic_session, out.fresh_input.text];
    };

    expect(await turn()).toEqual(["drop", "Answer in Korean."]);

    // A draft: a later version and its release, not made active.
    const [release] = await db
      .select()
      .from(agentReleases)
      .where(eq(agentReleases.id, first));
    if (!release) throw new Error("release vanished");
    const versionId = crypto.randomUUID();
    await db.insert(agentVersions).values({
      id: versionId,
      agentId,
      versionNo: 2,
      card: { model: TEST_MODEL, agents_md: "Answer in Japanese." },
      contentSha256: createHash("sha256").update(versionId).digest("hex"),
    });
    const draft = `sha256:${createHash("sha256").update("draft").digest("hex")}`;
    await db.insert(agentReleases).values({ ...release, id: draft, versionId });
    expect(await turn()).toEqual(["keep", "Answer in Korean."]);

    await activateRelease(db, draft);
    expect(await turn()).toEqual(["drop", "Answer in Japanese."]);

    await activateRelease(db, first);
    expect(await turn()).toEqual(["drop", "Answer in Korean."]);
    expect(await activeAgentsMd(db, crypto.randomUUID(), agentId)).toBe("");
    await client.close();
  }, 60_000);
});
