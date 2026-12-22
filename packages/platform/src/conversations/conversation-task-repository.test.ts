import { describe, expect, test } from "bun:test";
import {
  type ConversationTurnId,
  GITHUB_FEATURES_NONE,
} from "@werft-ai/contracts";
import {
  agentRepositoriesOf,
  type PendingConversationTask,
  spawnConversationTask,
} from "./conversation-tasks.ts";
import type { ThreadOpening } from "./thread-sessions.ts";

const sandbox = {
  id: "sandbox",
  repo: { owner: "acme", name: "werft-sandbox" },
};

describe("a spawn_task's drafted repository", () => {
  test("opens the task on the id of the repository it names", async () => {
    const opened: ThreadOpening[] = [];
    const task = {
      turnId: crypto.randomUUID(),
      workspaceId: crypto.randomUUID(),
      agentId: crypto.randomUUID(),
      conversationId: crypto.randomUUID(),
      topicId: crypto.randomUUID(),
      thread: {
        installationId: crypto.randomUUID(),
        appId: "A0APP",
        surfaceBindingId: crypto.randomUUID(),
        teamId: "T0OPS",
        channelId: "C0OPS",
        threadTs: "1761300000.000100",
        messageTs: "1761300000.000100",
      },
      shareScope: null,
      dm: false,
      releaseId: crypto.randomUUID(),
      requesterUserId: crypto.randomUUID(),
      draft: {
        goal: "fix the build",
        doneWhen: "it passes",
        repository: "werft-sandbox",
      },
      subject: { subject: { surface: {} }, slackUserId: "U1" },
      sources: null,
      traceContext: null,
    } as unknown as PendingConversationTask;
    const deps = {
      store: {
        pending: async () => task,
        sourceDeleted: async () => false,
        madeSession: async () => null,
        requestText: async () => "fix the build",
        settle: async () => {},
        dropUnopenedLink: async () => {},
      },
      links: { find: async () => null },
      threads: {
        reserveLink: async () => ({
          openedByTs: task.thread.messageTs,
          sessionId: null,
        }),
        open: async (
          _caller: unknown,
          _link: unknown,
          opening: ThreadOpening,
        ) => {
          opened.push(opening);
          return crypto.randomUUID();
        },
      },
      authorization: { authorize: async () => ({ outcome: "allow" }) },
      repositoriesOf: async () => [sandbox],
      logger: { info() {}, warn() {} },
    } as unknown as Parameters<typeof spawnConversationTask>[0];

    expect(
      await spawnConversationTask(deps, task.turnId as ConversationTurnId),
    ).toBe("opened");
    expect(opened[0]?.repositoryId).toBe("sandbox");
  });
});

describe("agentRepositoriesOf", () => {
  const catalog = {
    repositories: {
      sandbox: {
        url: "https://github.com/acme/werft-sandbox",
        branch: "main",
      },
    },
  };
  const of = (context: unknown) =>
    agentRepositoriesOf({
      agents: { agentContext: async () => context as never },
      catalog,
    })("workspace", "agent");

  test("an agent with no settings row lists its release pin's repositories", async () => {
    expect(
      await of({
        settings: null,
        releasePin: {
          repositories: ["sandbox"],
          features: { ...GITHUB_FEATURES_NONE },
          actions_allow: [],
        },
        repositoryCeiling: {
          repository_ids: ["sandbox"],
          github_app_repositories: "listed",
        },
      }),
    ).toMatchObject([sandbox]);
  });

  test("none for no agent", async () => {
    expect(await of(null)).toEqual([]);
  });
});
