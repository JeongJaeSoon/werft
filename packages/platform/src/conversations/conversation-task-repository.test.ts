import { describe, expect, test } from "bun:test";
import {
  type ConversationTurnId,
  GITHUB_FEATURES_NONE,
  MESSAGE_MAX_BYTES,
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

describe("a spawn_task's task", () => {
  async function openingOf(
    request: string,
    doneWhen = "it passes",
  ): Promise<ThreadOpening | undefined> {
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
        doneWhen,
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
        requestText: async () => request,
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
    return opened[0];
  }

  test("opens on the id of the repository its draft names", async () => {
    expect((await openingOf("the build is red"))?.repositoryId).toBe("sandbox");
  });

  test("is told the person's words first, then how they were read and when it is done; its kept request is the words alone", async () => {
    const opening = await openingOf("the build is red");
    expect(opening?.message).toBe(
      "the build is red\n\nHow the conversation read the request above. The person's own words win wherever this differs from them:\nGoal: fix the build\nDone when: it passes",
    );
    expect(opening?.task?.requestText).toBe("the build is red");
  });

  test("opens on the person's words alone when the reading would take the message past its size, counted in UTF-8 bytes", async () => {
    const long = "가".repeat(4_000);
    const words = "w".repeat(MESSAGE_MAX_BYTES - 12_000);
    expect((await openingOf(words, long))?.message).toBe(words);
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
