import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { Caller } from "../access-control/index.ts";
import { ThreadContinued } from "../sessions/index.ts";
import type { SessionLinkRecord } from "../surface/ports/session-link-store.ts";
import {
  createThreadSessionRouter,
  joinedSession,
  shareScopeOf,
} from "./thread-sessions.ts";

const link = (over: Partial<SessionLinkRecord> = {}): SessionLinkRecord => ({
  id: "link-1",
  workspaceId: "ws",
  installationId: "inst",
  surfaceBindingId: "bind",
  surfaceRef: "C1:1.0",
  channelId: "C1",
  threadId: "1.0",
  openedByTs: "1.0",
  agentId: "agent",
  releaseId: "rel",
  sessionId: null,
  createdBy: "user-1",
  revokedAt: null,
  ...over,
});

const caller = { requestId: "req" } as unknown as Caller;

// Every store call in order, as [method, ...arguments].
function routerOf(options: {
  found?: SessionLinkRecord | null;
  opened?: string | null;
  attachedSession?: string;
  /** The sessions of the thread's closed links, the newest first. */
  closed?: string[];
  /** By an ended session, the one that goes on from it already. */
  goneOnIn?: Record<string, string>;
}) {
  const calls: unknown[][] = [];
  const router = createThreadSessionRouter({
    links: {
      find: async (...args) => {
        calls.push(["find", ...args]);
        return options.found ?? null;
      },
      reserve: async (input) => {
        calls.push(["reserve", input.openedByTs]);
        return { link: link({ openedByTs: input.openedByTs }), reserved: true };
      },
      attachSession: async (linkId, sessionId) => {
        calls.push(["attachSession", linkId, sessionId]);
        return link({ sessionId: options.attachedSession ?? sessionId });
      },
      openedSession: async (found) => {
        calls.push(["openedSession", found.id]);
        return options.opened ?? null;
      },
      openingHold: async () => "free" as const,
      reopen: async (linkId, ts) => {
        calls.push(["reopen", linkId, ts]);
        return link({ openedByTs: ts });
      },
      closedSessions: async () => options.closed ?? [],
    },
    sessions: {
      createSession: async (_caller, input) => {
        calls.push(["createSession", input]);
        const next = options.goneOnIn?.[input.carry?.sessionId ?? ""];
        if (next !== undefined) throw new ThreadContinued(next as never);
        return { session_id: "sess-new" } as never;
      },
      endedInSlack: async (_caller, sessionId, askedOf = sessionId) =>
        sessionId === "sess-open"
          ? null
          : ({ sessionId, turns: [], thread: { askedOf } } as never),
      appendMessage: async (_caller, sessionId, input) => {
        calls.push(["appendMessage", sessionId, input.idempotencyKey]);
        return {} as never;
      },
    },
    conversations: {
      findOrCreateConversation: async (key) => {
        calls.push(["findOrCreateConversation", key]);
        return { ...key, id: "conv-1" } as never;
      },
      findOrCreateThreadTopic: async (conversationId, thread) => {
        calls.push(["findOrCreateThreadTopic", conversationId, thread]);
        return { id: "topic-1" } as never;
      },
      findOrCreateFloorTopic: async (conversationId, place) => {
        calls.push(["findOrCreateFloorTopic", conversationId, place]);
        return "floor-1" as never;
      },
    },
  });
  return { router, calls };
}

describe("the thread session router", () => {
  test("a thread with no link routes to no session", async () => {
    const { router, calls } = routerOf({});
    expect(await router.route("inst", "C1:1.0")).toEqual({
      link: null,
      sessionId: null,
    });
    expect(calls).toEqual([["find", "inst", "C1:1.0"]]);
  });

  test("a revoked link routes nowhere and asks for no session", async () => {
    const { router, calls } = routerOf({
      found: link({ revokedAt: new Date(0) }),
    });
    expect(await router.route("inst", "C1:1.0")).toBe("revoked");
    expect(calls).toEqual([["find", "inst", "C1:1.0"]]);
  });

  test("a link that never learned its session routes to the one made under its id", async () => {
    const { router, calls } = routerOf({ found: link(), opened: "sess-made" });
    expect(await router.route("inst", "C1:1.0")).toEqual({
      link: link(),
      sessionId: "sess-made",
    });
    expect(calls).toEqual([
      ["find", "inst", "C1:1.0"],
      ["openedSession", "link-1"],
    ]);
  });

  test("a link holding its session routes to it without asking", async () => {
    const { router, calls } = routerOf({
      found: link({ sessionId: "sess-1" }),
    });
    expect(await router.route("inst", "C1:1.0")).toEqual({
      link: link({ sessionId: "sess-1" }),
      sessionId: "sess-1",
    });
    expect(calls).toEqual([["find", "inst", "C1:1.0"]]);
  });

  test("the opening message's own retry claims the link as it is", async () => {
    const { router, calls } = routerOf({});
    expect(await router.claim(link(), "1.0")).toEqual({
      link: link(),
      reopened: false,
    });
    expect(calls).toEqual([]);
  });

  test("another message keeps the session the opening made before it gave out", async () => {
    const { router, calls } = routerOf({ opened: "sess-made" });
    expect(await router.claim(link(), "2.0")).toEqual({
      link: link({ sessionId: "sess-made" }),
      reopened: false,
    });
    expect(calls).toEqual([
      ["openedSession", "link-1"],
      ["attachSession", "link-1", "sess-made"],
    ]);
  });

  test("another message takes the opening when the opening made no session", async () => {
    const { router, calls } = routerOf({});
    expect(await router.claim(link(), "2.0")).toEqual({
      link: link({ openedByTs: "2.0" }),
      reopened: true,
    });
    expect(calls).toEqual([
      ["openedSession", "link-1"],
      ["reopen", "link-1", "2.0"],
    ]);
  });

  test("a session made under the link's id fills the link; with none made nothing is filled", async () => {
    const { router, calls } = routerOf({ opened: "sess-made" });
    expect(await router.made(link())).toBe("sess-made");
    expect(calls).toEqual([
      ["openedSession", "link-1"],
      ["attachSession", "link-1", "sess-made"],
    ]);
    const none = routerOf({});
    expect(await none.router.made(link())).toBeNull();
    expect(none.calls).toEqual([["openedSession", "link-1"]]);
  });

  test("opening makes the session under the link's id, then fills the link", async () => {
    const { router, calls } = routerOf({});
    await router.open(caller, link(), {
      message: "hello",
      shareScope: "private_channel",
      parent: { conversationId: "conv-1" as never, placeObserved: ["C1"] },
      origin: { kind: "origin" } as never,
    });
    expect(calls).toEqual([
      [
        "createSession",
        {
          idempotencyKey: "link-1",
          threadLinkId: "link-1",
          body: { agent_release_id: "rel", message: "hello" },
          shareScope: "private_channel",
          parentConversationId: "conv-1",
          placeObserved: ["C1"],
          origin: { kind: "origin" },
        },
      ],
      ["attachSession", "link-1", "sess-new"],
    ]);
  });

  test("opening with no parent and no share scope names neither", async () => {
    const { router, calls } = routerOf({});
    await router.open(caller, link(), {
      message: "hello",
      shareScope: undefined,
      parent: null,
      origin: { kind: "origin" } as never,
    });
    expect(calls[0]).toEqual([
      "createSession",
      {
        idempotencyKey: "link-1",
        threadLinkId: "link-1",
        body: { agent_release_id: "rel", message: "hello" },
        origin: { kind: "origin" },
      },
    ]);
  });

  test("an opening that names its session gives the name as the session's title; one that does not leaves it to the message", async () => {
    const { router, calls } = routerOf({});
    await router.open(caller, link(), {
      message: "hello",
      title: "Monday pull requests",
      shareScope: undefined,
      parent: null,
    });
    expect(calls[0]).toEqual([
      "createSession",
      {
        idempotencyKey: "link-1",
        threadLinkId: "link-1",
        body: {
          agent_release_id: "rel",
          message: "hello",
          title: "Monday pull requests",
        },
      },
    ]);
  });

  test("a task's opening names its repository and terms, under a parent with no place observed", async () => {
    const { router, calls } = routerOf({});
    const made = await router.open(caller, link(), {
      message: "fix the build",
      titleFrom: "the build",
      repositoryId: "repo-1",
      shareScope: "private",
      closedToGuests: { channels: ["C0READ"] },
      foundBySearch: { history: [], search: [] },
      parent: { conversationId: "conv-1" as never },
      origin: { kind: "origin" } as never,
      readBefore: { kind: "read" } as never,
      task: { requestText: "fix the build" } as never,
    });
    expect(made).toBe("sess-new");
    expect(calls).toEqual([
      [
        "createSession",
        {
          idempotencyKey: "link-1",
          threadLinkId: "link-1",
          body: {
            agent_release_id: "rel",
            message: "fix the build",
            repository_id: "repo-1",
          },
          titleFrom: "the build",
          shareScope: "private",
          closedToGuests: { channels: ["C0READ"] },
          foundBySearch: { history: [], search: [] },
          parentConversationId: "conv-1",
          origin: { kind: "origin" },
          readBefore: { kind: "read" },
          task: { requestText: "fix the build" },
        },
      ],
      ["attachSession", "link-1", "sess-new"],
    ]);
  });

  test("an opening's trace context is its session's first turn's", async () => {
    const { router, calls } = routerOf({});
    const traceContext = `00-${randomBytes(16).toString("hex")}-${randomBytes(8).toString("hex")}-01`;
    await router.open(caller, link(), {
      message: "hello",
      shareScope: undefined,
      parent: null,
      origin: { kind: "origin" } as never,
      traceContext,
    });
    expect(calls[0]).toEqual([
      "createSession",
      {
        idempotencyKey: "link-1",
        threadLinkId: "link-1",
        body: { agent_release_id: "rel", message: "hello" },
        origin: { kind: "origin" },
        traceContext,
      },
    ]);
  });

  test("a link that already holds another session fails the opening", async () => {
    const { router } = routerOf({ attachedSession: "sess-other" });
    await expect(
      router.open(caller, link(), {
        message: "hello",
        shareScope: undefined,
        parent: null,
        origin: { kind: "origin" } as never,
      }),
    ).rejects.toThrow("Slack thread link-1 already holds another session");
  });

  test("reserving answers the link the store holds", async () => {
    const { router, calls } = routerOf({});
    const reserved = await router.reserveLink({
      workspaceId: "ws",
      installationId: "inst",
      surfaceBindingId: "bind",
      surfaceRef: "C1:1.0",
      channelId: "C1",
      threadId: "1.0",
      openedByTs: "1.0",
      agentId: "agent",
      releaseId: "rel",
      createdBy: "user-1",
    });
    expect(reserved).toEqual(link());
    expect(calls).toEqual([["reserve", "1.0"]]);
  });

  test("a DM with a person is the person's conversation; one with none has none", async () => {
    const { router, calls } = routerOf({});
    const agent = { workspaceId: "ws", agentId: "agent" };
    expect(
      await router.conversationOf(
        { dm: true, personUserId: null, channelId: "D1" },
        "T1",
        agent,
      ),
    ).toBeNull();
    await router.conversationOf(
      { dm: true, personUserId: "user-1", channelId: "D1" },
      "T1",
      agent,
    );
    await router.conversationOf(
      { dm: false, personUserId: null, channelId: "C1" },
      "T1",
      agent,
    );
    expect(calls).toEqual([
      [
        "findOrCreateConversation",
        {
          kind: "dm",
          workspaceId: "ws",
          agentId: "agent",
          personUserId: "user-1",
        },
      ],
      [
        "findOrCreateConversation",
        {
          kind: "channel",
          workspaceId: "ws",
          agentId: "agent",
          teamId: "T1",
          channelId: "C1",
        },
      ],
    ]);
  });

  test("a thread's topic is found in its conversation", async () => {
    const { router, calls } = routerOf({});
    const topic = await router.topicOf(
      { dm: false, personUserId: null, channelId: "C1" },
      "T1",
      "1.0",
      { workspaceId: "ws", agentId: "agent" },
    );
    expect(topic).toBe("topic-1" as never);
    expect(calls[1]).toEqual([
      "findOrCreateThreadTopic",
      "conv-1",
      { teamId: "T1", channelId: "C1", threadTs: "1.0" },
    ]);
  });
});

describe("an opening that goes on from the thread's last work", () => {
  const opening = {
    message: "and the rest",
    shareScope: undefined,
    parent: { conversationId: "conv-1" as never },
    goesOn: true as const,
  };
  /** Of each try to make the session: what it goes on from, and its talk. */
  const triesOf = (calls: unknown[][]) =>
    calls
      .filter(([call]) => call === "createSession")
      .map(([, input]) => {
        const { carry, talkId } = input as {
          carry?: { sessionId: string; thread: { askedOf: string } };
          talkId?: string;
        };
        return [carry?.sessionId, carry?.thread.askedOf, talkId];
      });

  test("takes the newest of the thread's ended sessions", async () => {
    const { router, calls } = routerOf({ closed: ["sess-2", "sess-1"] });
    await router.open(caller, link(), opening);
    expect(triesOf(calls)).toEqual([["sess-2", "sess-2", undefined]]);
  });

  test("starts anew in a thread that had none, and where nobody asked for it", async () => {
    const first = routerOf({});
    await first.router.open(caller, link(), opening);
    const unasked = routerOf({ closed: ["sess-1"] });
    const { goesOn: _, ...woken } = opening;
    await unasked.router.open(caller, link(), woken);
    const anew = [[undefined, undefined, undefined]];
    expect(triesOf(first.calls)).toEqual(anew);
    expect(triesOf(unasked.calls)).toEqual(anew);
  });

  test("goes on from the one that already did, or anew while that one works", async () => {
    const ended = routerOf({
      closed: ["sess-1"],
      goneOnIn: { "sess-1": "sess-2" },
    });
    await ended.router.open(caller, link(), opening);
    expect(triesOf(ended.calls)).toEqual([
      ["sess-1", "sess-1", undefined],
      ["sess-2", "sess-1", undefined],
    ]);
    const open = routerOf({
      closed: ["sess-1"],
      goneOnIn: { "sess-1": "sess-open" },
    });
    await open.router.open(caller, link(), opening);
    expect(triesOf(open.calls)).toEqual([
      ["sess-1", "sess-1", undefined],
      [undefined, undefined, undefined],
    ]);
  });

  test("is a new thread of the person's own talk in a DM", async () => {
    const { router, calls } = routerOf({ closed: ["sess-1"] });
    await router.open(caller, link(), { ...opening, shareScope: "private" });
    expect(triesOf(calls)).toEqual([["sess-1", "sess-1", "conv-1"]]);
  });
});

describe("a person's own talk with the agent", () => {
  const agent = { workspaceId: "ws", agentId: "agent" };

  test("is found in their DM's conversation, noted where Slack showed the message", async () => {
    const { router, calls } = routerOf({});
    const topic = await router.floorOf(
      { dm: true, personUserId: "user-1", channelId: "D1" },
      "T1",
      agent,
    );
    expect(topic).toBe("floor-1" as never);
    expect(calls[1]).toEqual([
      "findOrCreateFloorTopic",
      "conv-1",
      { teamId: "T1", channelId: "D1" },
    ]);
  });

  test("a channel has none", async () => {
    const { router, calls } = routerOf({});
    await expect(
      router.floorOf(
        { dm: false, personUserId: null, channelId: "C1" },
        "T1",
        agent,
      ),
    ).rejects.toThrow("Only a DM");
    expect(calls.map(([call]) => call)).not.toContain("findOrCreateFloorTopic");
  });
});

describe("which session a message joins", () => {
  test("the opening message opens; another joins the link's session; none yet opens", () => {
    expect(joinedSession(link({ sessionId: "sess-1" }), "1.0")).toBeNull();
    expect(joinedSession(link({ sessionId: "sess-1" }), "2.0")).toBe("sess-1");
    expect(joinedSession(link(), "2.0")).toBeNull();
  });
});

describe("a thread session's share scope", () => {
  test("a DM is private, a private channel its members', any other channel unscoped", () => {
    expect(shareScopeOf({ dm: true, channelKind: "dm" })).toBe("private");
    expect(shareScopeOf({ dm: false, channelKind: "private_channel" })).toBe(
      "private_channel",
    );
    expect(
      shareScopeOf({ dm: false, channelKind: "public_channel" }),
    ).toBeUndefined();
  });
});
