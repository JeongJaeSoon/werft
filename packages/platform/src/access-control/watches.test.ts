import { describe, expect, test } from "bun:test";
import {
  type AgentId,
  type AuthorizationDecision,
  type AuthorizationRequest,
  type ConversationId,
  type ConversationTurnId,
  type SessionId,
  scopesForRole,
  type UserId,
  type WaitId,
  type WorkspaceId,
} from "@werft-ai/contracts";
import type { WatchItem } from "@werft-ai/contracts/watches-api";
import { testCaller } from "@werft-ai/testkit/callers";
import type { PageRow } from "../conversations/ports/follow-up-store.ts";
import type { InboundEvent } from "../inbound/ports/inbound-event-store.ts";
import type { ChannelMembership } from "../surface/ports/channel-member-checkable.ts";
import type {
  StoppedWait,
  WaitListed,
  WaitListScope,
  WaitListStore,
} from "../waits/ports/wait-list-store.ts";
import type { ConversationFollowUpService } from "./conversation-follow-ups.ts";
import { type AuthorizationPolicy, type Caller, callerFor } from "./policy.ts";
import { SessionServiceError } from "./service-errors.ts";
import { createStoppedWaitService, createWatchService } from "./watches.ts";

const WORKSPACE = crypto.randomUUID() as WorkspaceId;
const AGENT = crypto.randomUUID() as AgentId;
const OPEN_SESSION = crypto.randomUUID() as SessionId;
const PRIVATE_SESSION = crypto.randomUUID() as SessionId;
const OPEN_CONVERSATION = crypto.randomUUID() as ConversationId;
const ADMIN = crypto.randomUUID() as UserId;
// Reads every wait of the agent, and may not turn one off.
const READER = crypto.randomUUID() as UserId;
const ASKER = crypto.randomUUID() as UserId;
const MEMBER = crypto.randomUUID() as UserId;
const STRANGER = crypto.randomUUID() as UserId;
const CHANNEL = crypto.randomUUID();
const RECEIPT = crypto.randomUUID();
const GUEST = { publicIn: [], dms: false };

const person = (id: string): Caller =>
  callerFor(
    {
      kind: "user",
      id,
      workspace_id: WORKSPACE,
      role: "member",
      scopes: [...scopesForRole("member")],
    },
    { kind: "web" },
    crypto.randomUUID(),
  );

const RULES = [
  ...[ADMIN, MEMBER].map((id) => `agent.read ${AGENT} ${id}`),
  `routine.pause ${AGENT} ${ADMIN}`,
  ...[ADMIN, READER].map((id) => `conversation_turn.read ${AGENT} ${id}`),
  ...[ADMIN, READER, ASKER, MEMBER].map(
    (id) => `session.read ${OPEN_SESSION} ${id}`,
  ),
  ...[ADMIN, ASKER].map((id) => `conversation.view ${OPEN_CONVERSATION} ${id}`),
];

const authorization: AuthorizationPolicy = {
  authorize: async (request: AuthorizationRequest) =>
    ({
      outcome: RULES.includes(
        `${request.action} ${request.resource.id} ${request.subject.principal?.id}`,
      )
        ? "allow"
        : "deny",
      reason_code: "role",
      effective_scopes: [],
    }) as unknown as AuthorizationDecision,
  // The member is a guest in one private channel; another's list is still
  // being read.
  privateChannelsOf: async ({ principal }) =>
    principal?.id === MEMBER
      ? {
          conversationIds: [CHANNEL],
          agentIds: [AGENT],
          guest: GUEST,
          pending: true,
        }
      : { conversationIds: [], agentIds: [], pending: false },
};

function event(overrides: Partial<InboundEvent>): InboundEvent {
  return {
    id: crypto.randomUUID(),
    workspaceId: WORKSPACE,
    agentId: AGENT,
    source: "github_read",
    kind: "pr_checks",
    dedupeKey: "k",
    target: { kind: "none" },
    originRef: null,
    facts: {},
    state: "received",
    reason: null,
    turn: null,
    receivedAt: new Date(Date.UTC(2026, 11, 15)),
    settledAt: null,
    ...overrides,
  };
}

function wait(overrides: Partial<WaitListed> = {}): WaitListed {
  return {
    id: crypto.randomUUID() as WaitId,
    workspaceId: WORKSPACE,
    agentId: AGENT,
    place: { sessionId: OPEN_SESSION },
    state: "waiting",
    followsReviews: false,
    heldReason: null,
    heldCause: null,
    connectionRefused: false,
    endReason: null,
    target: {
      kind: "pr_checks",
      repository: "acme/api",
      pullRequestNumber: 491,
      commitSha: null,
      url: "https://github.com/acme/api/pull/491",
      dueAt: null,
    },
    askedBy: { kind: "user", id: ASKER },
    createdAt: new Date(Date.UTC(2026, 11, 14)),
    expiresAt: new Date(Date.UTC(2026, 11, 21)),
    heldAt: null,
    endedAt: null,
    canTurnOn: false,
    thread: { teamId: "T0WAIT", channelId: "C0WAIT", ts: "1700000000.0001" },
    note: "fix the failing test",
    events: [],
    ...overrides,
  };
}

const FOLLOW_UP: Extract<WatchItem, { type: "follow_up" }>["follow_up"] = {
  id: crypto.randomUUID(),
  state: "pending",
  end_reason: null,
  due_at: "2026-12-16T00:00:00.000Z",
  created_at: "2026-12-15T00:00:00.000Z",
  ended_at: null,
  held_at: null,
  asked_by: { kind: "slack_user" },
  ended_by_user_id: null,
  armed_turn_id: crypto.randomUUID() as ConversationTurnId,
  woken_turn_id: null,
  slack_thread: null,
  note: null,
};

type Timed = Awaited<ReturnType<ConversationFollowUpService["rows"]>>;

function service(
  waits: PageRow<WaitListed>[],
  timed: Timed = { rows: [], open: 0, ended: 0 },
  goesOn = false,
  membership: ChannelMembership = "member",
) {
  const asked: WaitListScope[] = [];
  const timedPages: unknown[] = [];
  const cancelled: WaitId[] = [];
  const turnedOn: WaitId[] = [];
  const store: WaitListStore = {
    page: async ({ state: _, cursor: __, limit, ...scope }) => {
      asked.push(scope);
      return waits.slice(0, limit);
    },
    counts: async () => ({ open: waits.length, ended: 7 }),
    agentOfSession: async (_workspaceId, sessionId) =>
      sessionId === OPEN_SESSION ? AGENT : null,
    find: async (workspaceId, id) =>
      waits.find(({ row }) => row.id === id && row.workspaceId === workspaceId)
        ?.row ?? null,
    cancelAudited: async ({ id }) => {
      cancelled.push(id);
      const found = waits.find(({ row }) => row.id === id)?.row;
      return found === undefined
        ? null
        : {
            wait: {
              ...found,
              state: "ended",
              endReason: "cancelled_by_person",
              note: null,
            },
            receiptId: RECEIPT,
            turnGoesOn: goesOn,
          };
    },
    askerOf: async () => ({ userId: ASKER, channelIds: [CHANNEL] }),
    turnOnAudited: async ({ id }) => {
      turnedOn.push(id);
      return { wait: wait({ followsReviews: true }), receiptId: RECEIPT };
    },
  };
  const watches = createWatchService({
    authorization,
    followUps: {
      rows: async (_caller, scope, page) => {
        timedPages.push({ ...scope, ...page });
        return { ...timed, rows: timed.rows.slice(0, page.limit) };
      },
      isInside: async (caller) =>
        [ADMIN, READER].includes(caller.actor?.userId as UserId),
    },
    waits: store,
    members: {
      membership: async ({ userId, channelId }) =>
        userId === ASKER && channelId === CHANNEL ? membership : "member",
    },
  });
  return { watches, asked, timedPages, cancelled, turnedOn };
}

const at = <T>(when: string, row: T): PageRow<T> => ({
  at: when,
  cursor: `after ${when}`,
  row,
});
const QUERY = { agent_id: AGENT, state: "open", limit: 50 } as const;
const idOfItem = (item: WatchItem) =>
  item.type === "wait" ? item.wait.id : item.follow_up.id;
const codeOf = (call: Promise<unknown>) =>
  call.then(
    () => "ok",
    (error) => (error instanceof SessionServiceError ? error.code : error),
  );

describe("what a person sees watched", () => {
  test("follow-ups and waits come in one list, newest first, and a page goes on from its last row of either kind", async () => {
    const newer = wait();
    const older = wait();
    const timed = {
      rows: [
        at("200.5", {
          agent_id: AGENT,
          session_id: null,
          follow_up: FOLLOW_UP,
        }),
      ],
      open: 4,
      ended: 1,
    };
    const { watches, timedPages } = service(
      [at("300.5", newer), at("100.5", older)],
      timed,
    );
    const first = await watches.list(person(ADMIN), { ...QUERY, limit: 2 });
    expect(first.items.map(idOfItem)).toEqual([newer.id, FOLLOW_UP.id]);
    expect(first.next_cursor).toBe("after 200.5");
    expect(first).toMatchObject({ open_count: 6, ended_count: 8 });
    const all = await watches.list(person(ADMIN), { ...QUERY, limit: 3 });
    expect(all.items.map(idOfItem)).toEqual([newer.id, FOLLOW_UP.id, older.id]);
    expect(all.next_cursor).toBeNull();
    await watches.list(person(ADMIN), { ...QUERY, state: "ended" });
    expect(timedPages).toMatchObject([
      { agentId: AGENT, state: "pending", limit: 3 },
      { state: "pending" },
      { state: "ended" },
    ]);
  });

  test("a wait says who asked and links the thread it was asked in, when there is one", async () => {
    const [threaded, bare] = [wait(), wait({ thread: null })];
    const { watches } = service([at("300.5", threaded), at("100.5", bare)]);
    const { items } = await watches.list(person(ADMIN), QUERY);
    expect(items).toMatchObject([
      {
        wait: {
          asked_by: { kind: "user", user_id: ASKER },
          slack_thread: { channel_id: "C0WAIT", thread_ts: "1700000000.0001" },
        },
      },
      { wait: { slack_thread: null } },
    ]);
  });

  test("two armed at one time are ordered by id, as the stores page them", async () => {
    const [low, high] = [wait(), wait()].sort((a, b) => (a.id < b.id ? -1 : 1));
    if (low === undefined || high === undefined) throw new Error("no waits");
    const { watches } = service([at("100.5", low), at("100.5", high)]);
    const { items } = await watches.list(person(ADMIN), QUERY);
    expect(items.map(idOfItem)).toEqual([high.id, low.id]);
  });

  test("someone inside an agent reads all its waits; anyone else those they asked for", async () => {
    const { watches, asked } = service([]);
    await watches.list(person(ADMIN), QUERY);
    await watches.list(person(MEMBER), QUERY);
    await watches.list(person(ADMIN), { state: "open", limit: 50 });
    const any = { workspaceId: WORKSPACE, sessionId: null };
    expect(asked.map(({ viewer: _, ...scope }) => scope)).toEqual([
      { ...any, agentId: AGENT, askedBy: null },
      { ...any, agentId: AGENT, askedBy: MEMBER },
      { ...any, agentId: null, askedBy: ADMIN },
    ]);
  });

  test("a session's are read whole by whoever may open the session, whoever asked for them", async () => {
    const { watches, asked, timedPages } = service([]);
    const read = (id: string, session_id: SessionId) =>
      codeOf(
        watches.list(person(id), { session_id, state: "open", limit: 50 }),
      );
    expect(await read(ADMIN, OPEN_SESSION)).toBe("ok");
    expect(await read(MEMBER, OPEN_SESSION)).toBe("ok");
    const its = { agentId: AGENT, sessionId: OPEN_SESSION };
    expect(asked).toMatchObject([
      { ...its, askedBy: null },
      { ...its, askedBy: null },
    ]);
    // Each as who they are to sessions, which is what let them read this one.
    expect(timedPages).toMatchObject([
      {
        agentId: AGENT,
        session: { id: OPEN_SESSION, viewer: { userId: ADMIN, presentIn: [] } },
      },
      {
        agentId: AGENT,
        session: {
          id: OPEN_SESSION,
          viewer: { userId: MEMBER, presentIn: [CHANNEL], guest: GUEST },
        },
      },
    ]);
    expect(await read(STRANGER, OPEN_SESSION)).toBe("FORBIDDEN");
    expect(await read(ADMIN, PRIVATE_SESSION)).toBe("FORBIDDEN");
    expect(asked).toHaveLength(2);
  });

  test("waits are read as the reader sees sessions, with the private channels they are in now; the answer is the same whether or not another is still being confirmed", async () => {
    const { watches, asked } = service([]);
    const list = (id: string) => watches.list(person(id), QUERY);
    expect(await list(MEMBER)).toStrictEqual(await list(ADMIN));
    expect(asked.map(({ viewer }) => viewer)).toEqual([
      {
        userId: MEMBER,
        apiKeyId: null,
        agentIds: [AGENT],
        privateChannels: [CHANNEL],
        guest: GUEST,
      },
      { userId: ADMIN, apiKeyId: null, agentIds: [], privateChannels: [] },
    ]);
  });

  test("each thing that came in says what it was and what became of it", async () => {
    const row = wait({
      events: [
        event({
          facts: { failed_count: 2, failed: ["unit", "lint"], head_sha: "x" },
          state: "delivered",
          turn: { sessionId: OPEN_SESSION, sequence: 3 },
        }),
        event({
          kind: "pr_review",
          facts: { author: "mona", review_state: "COMMENTED" },
          state: "dropped",
          reason: "not_repository_writer",
        }),
        event({ kind: "pr_merged", facts: { merged: false } }),
        event({ state: "failed", reason: "turn_refused" }),
        ...(["pr_checks", "pr_review", "pr_merged"] as const).map((kind) =>
          event({ kind, facts: { push_failure: "head_moved" } }),
        ),
      ],
    });
    const { watches } = service([at("1", row)]);
    const { items } = await watches.list(person(ADMIN), QUERY);
    const none = {
      checks: null,
      review: null,
      merged: null,
      push_failure: null,
    };
    const pushFailed = { ...none, push_failure: "head_moved" };
    expect(items[0]?.type === "wait" && items[0].wait.events).toMatchObject([
      {
        ...none,
        state: "delivered",
        turn_id: "3",
        drop_reason: null,
        checks: { failed_count: 2, failed: ["unit", "lint"] },
      },
      {
        ...none,
        turn_id: null,
        drop_reason: "not_repository_writer",
        review: { author: "mona", state: "COMMENTED" },
      },
      { ...none, merged: false },
      { state: "failed", drop_reason: null },
      pushFailed,
      pushFailed,
      pushFailed,
    ]);
  });
});

test("the wait on a session's own pull request says so, and tells a comment there from a review", async () => {
  const comment = event({
    kind: "pr_review",
    facts: { comment_id: 7, author: "mona" },
  });
  const { watches } = service([
    at("300.5", wait({ followsReviews: true, events: [comment] })),
    at("100.5", wait()),
  ]);
  const { items } = await watches.list(person(ADMIN), QUERY);
  const waits = items.map((item) => item.type === "wait" && item.wait);
  expect(waits[0]).toMatchObject({
    follows: true,
    events: [{ review: null, comment: { author: "mona" } }],
  });
  expect(waits[1]).not.toHaveProperty("follows");
});

test("a wait says what its turns were refused only where they were", async () => {
  const held = { state: "held", heldReason: "same_failure" } as const;
  const { watches } = service([
    at("300.5", wait({ ...held, heldCause: "mixed" })),
    at("100.5", wait(held)),
  ]);
  const { items } = await watches.list(person(ADMIN), QUERY);
  const waits = items.map((item) => item.type === "wait" && item.wait);
  expect(waits[0]).toMatchObject({ held_cause: "mixed" });
  expect(waits[1]).not.toHaveProperty("held_cause");
});

describe("the stopped waits of a person's inbox", () => {
  const stopped = {
    id: crypto.randomUUID() as WaitId,
    sessionId: OPEN_SESSION,
    sessionTitle: "Fix the build",
    agentId: AGENT,
    agentName: "deploy",
    reason: "same_failure",
    heldCause: "budget",
    repository: "acme/api",
    pullRequestNumber: 491,
    commitSha: null,
    dueAt: null,
    stoppedAt: new Date(Date.UTC(2026, 11, 15)),
  } as const satisfies StoppedWait;

  function inbox(listed: StoppedWait = stopped) {
    const asked: unknown[] = [];
    const service = createStoppedWaitService({
      authorization,
      stopped: {
        list: async (input) => {
          asked.push(input);
          return [listed];
        },
        markSeen: async (input) => {
          asked.push(input);
          return input.id === listed.id;
        },
      },
    });
    return { service, asked };
  }

  test("are asked for as the signed-in person sees sessions, and say what stopped, why and when", async () => {
    const { service, asked } = inbox();
    expect(await service.list(person(MEMBER))).toEqual([
      {
        wait_id: stopped.id,
        session_id: OPEN_SESSION,
        session_title: "Fix the build",
        agent_id: AGENT,
        agent_name: "deploy",
        reason: "same_failure",
        held_cause: "budget",
        repository: "acme/api",
        pull_request_number: 491,
        commit_sha: null,
        stopped_at: "2026-12-15T00:00:00.000Z",
      },
    ]);
    expect(asked).toEqual([
      {
        workspaceId: WORKSPACE,
        askedBy: MEMBER,
        viewer: {
          userId: MEMBER,
          apiKeyId: null,
          agentIds: [AGENT],
          privateChannels: [CHANNEL],
          guest: GUEST,
        },
        limit: 100,
      },
    ]);
  });

  test("one for a time says when, in place of a repository", async () => {
    const dueAt = new Date(Date.UTC(2026, 11, 14));
    const { service } = inbox({
      ...stopped,
      repository: null,
      pullRequestNumber: null,
      dueAt,
    });
    expect(await service.list(person(MEMBER))).toMatchObject([
      {
        repository: "",
        pull_request_number: null,
        due_at: dueAt.toISOString(),
      },
    ]);
  });

  test("are marked seen as the caller's own; one that is not theirs is 404, and a key is refused", async () => {
    const { service, asked } = inbox();
    await service.markSeen(person(ASKER), stopped.id);
    expect(asked).toEqual([
      { workspaceId: WORKSPACE, askedBy: ASKER, id: stopped.id },
    ]);
    const other = crypto.randomUUID() as WaitId;
    expect(await codeOf(service.markSeen(person(ASKER), other))).toBe(
      "NOT_FOUND",
    );
    const key = testCaller(WORKSPACE);
    expect(await codeOf(service.markSeen(key, stopped.id))).toBe("FORBIDDEN");
    expect(await codeOf(service.list(key))).toBe("FORBIDDEN");
  });
});

describe("who turns a wait off", () => {
  test.each([
    ["the person who asked", ASKER],
    ["one who manages the agent", ADMIN],
  ])("%s does, with its receipt", async (_who, id) => {
    const row = wait();
    const { watches, cancelled } = service([at("1", row)]);
    expect(await watches.cancel(person(id), row.id)).toMatchObject({
      receipt_id: RECEIPT,
      wait: { id: row.id, state: "ended", end_reason: "cancelled_by_person" },
    });
    expect(cancelled).toEqual([row.id]);
  });

  test("the answer says so when a turn the wait had started goes on, and only then", async () => {
    const row = wait();
    for (const goesOn of [true, false]) {
      const { watches } = service([at("1", row)], undefined, goesOn);
      const { turn_goes_on } = await watches.cancel(person(ASKER), row.id);
      expect(turn_goes_on).toBe(goesOn || undefined);
    }
  });

  /** `id` as a press in Slack hands them on; without a link, whoever pressed. */
  const inSlack = (id: UserId, linked: boolean): Caller => {
    const caller = person(id);
    const principal = { kind: "installation" as const, id };
    return {
      ...caller,
      subject: {
        ...caller.subject,
        principal: { ...principal, owner_id: WORKSPACE, scopes: [] } as never,
        surface: { kind: "slack" },
      },
      actor: {
        ...(caller.actor as NonNullable<Caller["actor"]>),
        principal,
        ...(linked && {
          linkedAccount: { id: crypto.randomUUID(), revision: 1 },
        }),
      },
    };
  };

  test("in Slack the linked person who asked does, and another person or an account with no link does not", async () => {
    const row = wait();
    const { watches, cancelled } = service([at("1", row)]);
    const press = (id: UserId, linked: boolean) =>
      codeOf(watches.cancel(inSlack(id, linked), row.id));
    expect(await press(ASKER, false)).toBe("FORBIDDEN");
    expect(await press(MEMBER, true)).toBe("NOT_FOUND");
    expect(cancelled).toEqual([]);
    expect(await press(ASKER, true)).toBe("ok");
    expect(cancelled).toEqual([row.id]);
  });

  test("one armed in a session they may not open is 404 to the agent's manager, and to the person who asked and left its channel", async () => {
    const hidden = wait({ place: { sessionId: PRIVATE_SESSION } });
    const { watches, cancelled } = service([at("1", hidden)]);
    for (const id of [ADMIN, ASKER]) {
      const answer = await codeOf(watches.cancel(person(id), hidden.id));
      expect(answer).toBe("NOT_FOUND");
    }
    expect(cancelled).toEqual([]);
  });

  test("one armed in a thread is judged by who sees the conversation, and names no session", async () => {
    const seen = wait({ place: { conversationId: OPEN_CONVERSATION } });
    const hidden = wait({
      place: { conversationId: crypto.randomUUID() as ConversationId },
    });
    const { watches, cancelled } = service([at("2", seen), at("1", hidden)]);
    for (const id of [ADMIN, ASKER]) {
      const answer = await codeOf(watches.cancel(person(id), hidden.id));
      expect(answer).toBe("NOT_FOUND");
    }
    expect(await codeOf(watches.cancel(person(READER), seen.id))).toBe(
      "NOT_FOUND",
    );
    expect(cancelled).toEqual([]);
    expect(await watches.cancel(person(ASKER), seen.id)).toMatchObject({
      wait: { id: seen.id, session_id: null },
    });
    expect(cancelled).toEqual([seen.id]);
  });

  test("anyone else does not: 403 for one who sees it, 404 for one who does not, for another workspace's and for a key", async () => {
    const row = wait();
    const slack = wait({ askedBy: { kind: "slack_user", id: MEMBER } });
    const foreign = wait({
      workspaceId: crypto.randomUUID() as WorkspaceId,
    });
    const { watches, cancelled } = service([
      at("3", row),
      at("2", slack),
      at("1", foreign),
    ]);
    const cancel = (caller: Caller, id: WaitId) =>
      codeOf(watches.cancel(caller, id));
    expect(await cancel(person(READER), row.id)).toBe("FORBIDDEN");
    expect(await cancel(person(MEMBER), row.id)).toBe("NOT_FOUND");
    expect(await cancel(person(MEMBER), slack.id)).toBe("NOT_FOUND");
    expect(await cancel(person(ADMIN), foreign.id)).toBe("NOT_FOUND");
    expect(await cancel(testCaller(WORKSPACE), row.id)).toBe("FORBIDDEN");
    expect(cancelled).toEqual([]);
  });

  test("whoever may turn one off may turn it on again, and no one else: in the console and in Slack", async () => {
    const off = { state: "ended", followsReviews: true, canTurnOn: true };
    const own = wait(off as Partial<WaitListed>);
    const hidden = wait({
      ...(off as Partial<WaitListed>),
      place: { sessionId: PRIVATE_SESSION },
    });
    const { watches, cancelled, turnedOn } = service([
      at("2", own),
      at("1", hidden),
    ]);
    const answers: Record<string, string> = {};
    for (const [who, caller] of [
      ["manager", person(ADMIN)],
      ["asker", person(ASKER)],
      ["reader", person(READER)],
      ["member", person(MEMBER)],
      ["stranger", person(STRANGER)],
      ["key", testCaller(WORKSPACE)],
      ["asker in Slack", inSlack(ASKER, true)],
      ["asker in Slack, no link", inSlack(ASKER, false)],
      ["member in Slack", inSlack(MEMBER, true)],
    ] as const) {
      answers[who] = await codeOf(watches.turnOn(caller, own.id));
      expect(await codeOf(watches.cancel(caller, own.id))).toBe(
        answers[who] as string,
      );
      expect(await codeOf(watches.turnOn(caller, hidden.id))).not.toBe("ok");
    }
    expect(answers).toEqual({
      manager: "ok",
      asker: "ok",
      reader: "FORBIDDEN",
      member: "NOT_FOUND",
      stranger: "NOT_FOUND",
      key: "FORBIDDEN",
      "asker in Slack": "ok",
      "asker in Slack, no link": "FORBIDDEN",
      "member in Slack": "NOT_FOUND",
    });
    expect(turnedOn).toEqual([own.id, own.id, own.id]);
    expect(turnedOn).toEqual(cancelled);
  });

  test("one that may be turned on again says so, and the answer is the one that goes on", async () => {
    const off = wait({ state: "ended", followsReviews: true, canTurnOn: true });
    const { watches } = service([at("2", off), at("1", wait())]);
    const { items } = await watches.list(person(ADMIN), QUERY);
    const waits = items.map((item) => item.type === "wait" && item.wait);
    expect(waits[0]).toMatchObject({ can_turn_on: true });
    expect(waits[1]).not.toHaveProperty("can_turn_on");
    const on = await watches.turnOn(person(ASKER), off.id);
    expect(on).toMatchObject({
      receipt_id: RECEIPT,
      wait: { state: "waiting" },
    });
    expect(on.wait).not.toHaveProperty("can_turn_on");
  });

  test.each([
    ["their own", ASKER],
    ["a manager's", ADMIN],
  ])(
    "is not turned on while who asked is not in the private channel it is behind, at %s press, which learns only that",
    async (_, by) => {
      const off = wait({
        state: "ended",
        followsReviews: true,
        canTurnOn: true,
      });
      const as = (membership: ChannelMembership) =>
        service([at("1", off)], undefined, false, membership);
      const left = as("not_member");
      const answer = await left.watches.turnOn(person(by), off.id);
      expect(answer).toEqual({
        receipt_id: null,
        wait: expect.objectContaining({ state: "ended", can_turn_on: true }),
      });
      const unknown = as("unconfirmed");
      expect(await codeOf(unknown.watches.turnOn(person(by), off.id))).toBe(
        "BACKEND_UNAVAILABLE",
      );
      expect([...left.turnedOn, ...unknown.turnedOn]).toEqual([]);
    },
  );
});
