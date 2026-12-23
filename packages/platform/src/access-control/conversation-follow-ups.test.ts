import { describe, expect, test } from "bun:test";
import {
  type AuthorizationDecision,
  type AuthorizationRequest,
  type ConversationId,
  type ConversationTopicId,
  type ConversationTurnId,
  type SessionId,
  scopesForRole,
  type UserId,
} from "@werft-ai/contracts";
import { testCaller } from "@werft-ai/testkit/callers";
import type { AgentRecord } from "../agents/ports/agent-store.ts";
import type {
  FollowUpConversation,
  FollowUpListed,
  FollowUpPageInput,
  FollowUpStore,
} from "../conversations/ports/follow-up-store.ts";
import { createConversationFollowUpService } from "./conversation-follow-ups.ts";
import { type AuthorizationPolicy, type Caller, callerFor } from "./policy.ts";
import { SessionServiceError } from "./service-errors.ts";

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const OTHER_AGENT = crypto.randomUUID();
const ADMIN = crypto.randomUUID() as UserId;
const ASKER = crypto.randomUUID() as UserId;
const MEMBER = crypto.randomUUID();
const OUTSIDER = crypto.randomUUID();
const PUBLIC = crypto.randomUUID() as ConversationId;
const PRIVATE = crypto.randomUUID() as ConversationId;
const SEEN_PRIVATE = crypto.randomUUID() as ConversationId;
const ELSEWHERE = crypto.randomUUID() as ConversationId;
const SESSION = crypto.randomUUID() as SessionId;
const RECEIPT = crypto.randomUUID();

// Roles are the fake policy's to judge; every caller is a plain member.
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

/** Allows exactly the listed "action id person" lines; any other is "role". */
function policy(allowed: readonly string[]): AuthorizationPolicy {
  return {
    authorize: async (request: AuthorizationRequest) =>
      (allowed.includes(
        `${request.action} ${request.resource.id} ${request.subject.principal?.id}`,
      )
        ? { outcome: "allow", reason_code: "ok", effective_scopes: [] }
        : {
            outcome: "deny",
            reason_code: "role",
            effective_scopes: [],
          }) as unknown as AuthorizationDecision,
  };
}

// The admin sees the agent and its turns, and is a member of SEEN_PRIVATE.
// The member sees the agent and may view the public channel and SEEN_PRIVATE;
// the asker sees the agent and views nothing; the outsider sees nothing.
const RULES = [
  `agent.read ${AGENT} ${ADMIN}`,
  `conversation_turn.read ${AGENT} ${ADMIN}`,
  `routine.manage ${AGENT} ${ADMIN}`,
  `conversation.view ${SEEN_PRIVATE} ${ADMIN}`,
  `agent.read ${AGENT} ${MEMBER}`,
  `conversation.view ${PUBLIC} ${MEMBER}`,
  `conversation.view ${SEEN_PRIVATE} ${MEMBER}`,
  `agent.read ${AGENT} ${ASKER}`,
  `agent.read ${OTHER_AGENT} ${ADMIN}`,
  `routine.manage ${OTHER_AGENT} ${ADMIN}`,
];

function listed(
  conversationId: ConversationId,
  overrides: Partial<FollowUpListed> = {},
): FollowUpListed {
  return {
    id: crypto.randomUUID(),
    workspaceId: WORKSPACE,
    agentId: AGENT,
    conversationId,
    topicId: crypto.randomUUID() as ConversationTopicId,
    armedTurnId: crypto.randomUUID() as ConversationTurnId,
    askedBy: { kind: "user", id: ASKER },
    sourceTs: "1700000000.000200",
    dueAt: Date.UTC(2026, 11, 16),
    note: "check whether the pull request merged",
    state: "pending",
    endReason: null,
    endedByUserId: null,
    wokenTurnId: null,
    createdAt: Date.UTC(2026, 11, 15),
    endedAt: null,
    heldAt: null,
    closed: conversationId !== PUBLIC,
    sessionId: SESSION,
    thread: {
      teamId: "T0FOLLOW",
      channelId: "C0FOLLOW",
      ts: "1700000000.0001",
    },
    ...overrides,
  };
}

const CONVERSATIONS: FollowUpConversation[] = [
  { conversationId: PUBLIC, closed: false, pending: 2 },
  { conversationId: PRIVATE, closed: true, pending: 3 },
  { conversationId: SEEN_PRIVATE, closed: true, pending: 1 },
].map((of) => ({ ...of, agentId: AGENT, ended: 0 }));

function service(
  rows: readonly FollowUpListed[] = [],
  more: readonly string[] = [],
) {
  const paged: FollowUpPageInput[] = [];
  const cancelled: Parameters<FollowUpStore["cancelAudited"]>[0][] = [];
  const store: Pick<
    FollowUpStore,
    "find" | "page" | "conversations" | "cancelAudited"
  > = {
    find: async (workspaceId, id) =>
      rows.find((row) => row.workspaceId === workspaceId && row.id === id) ??
      null,
    conversations: async ({ workspaceId, agentId, askedBy }) =>
      agentId === null
        ? rows
            .filter((row) => row.askedBy.id === askedBy)
            .map(({ conversationId, agentId, closed }) => ({
              conversationId,
              agentId,
              closed,
              pending: 1,
              ended: 2,
            }))
        : workspaceId === WORKSPACE && agentId === AGENT
          ? CONVERSATIONS
          : [],
    page: async (input) => {
      paged.push(input);
      return rows
        .filter(
          (row) =>
            (input.conversationIds === null ||
              input.conversationIds.includes(row.conversationId)) &&
            (input.askedBy === undefined || row.askedBy.id === input.askedBy),
        )
        .slice(0, input.limit)
        .map((row) => ({ at: "1", cursor: `after ${row.id}`, row }));
    },
    cancelAudited: async (input) => {
      cancelled.push(input);
      const row = rows.find((r) => r.id === input.id);
      if (row === undefined) return null;
      return row.state === "pending"
        ? {
            followUp: {
              ...row,
              state: "cancelled",
              endReason: "cancelled_by_person",
              endedByUserId: input.userId,
              note: null,
              endedAt: Date.UTC(2026, 11, 15, 1),
            },
            receiptId: RECEIPT,
          }
        : { followUp: row, receiptId: null };
    },
  };
  const followUps = createConversationFollowUpService({
    authorization: policy([...RULES, ...more]),
    agents: {
      get: async (workspaceId, agentId) =>
        workspaceId === WORKSPACE &&
        (agentId === AGENT || agentId === OTHER_AGENT)
          ? ({ id: agentId } as unknown as AgentRecord)
          : null,
    },
    store,
  });
  return { followUps, paged, cancelled };
}

const codeOf = (error: unknown) =>
  error instanceof SessionServiceError ? error.code : error;

describe("who reads an agent's follow-ups", () => {
  const open = listed(PUBLIC);
  const closed = listed(PRIVATE);
  const seen = listed(SEEN_PRIVATE);
  const woken = listed(PRIVATE, {
    state: "woken",
    note: null,
    endedAt: Date.UTC(2026, 11, 15, 2),
  });
  const rows = [open, closed, seen, woken];

  test("an admin reads every one: a closed channel's note withheld unless a member now", async () => {
    const { followUps, paged } = service(rows);
    const page = await followUps.list(person(ADMIN), AGENT, { limit: 50 });
    expect(paged.map((input) => input.conversationIds)).toEqual([null]);
    expect(
      page.items.map((item) => [item.id, item.note, item.withheld]),
    ).toEqual([
      [open.id, "check whether the pull request merged", false],
      [closed.id, null, true],
      [seen.id, "check whether the pull request merged", false],
      [woken.id, null, false],
    ]);
    expect(page.pending_count).toBe(6);
  });

  test("one who sees the agent but is no admin reads only the conversations they may view, and counts only those", async () => {
    const { followUps, paged } = service(rows);
    const page = await followUps.list(person(MEMBER), AGENT, { limit: 50 });
    expect(paged.map((input) => input.conversationIds)).toEqual([
      [PUBLIC, SEEN_PRIVATE],
    ]);
    expect(page.items.map((item) => [item.id, item.withheld])).toEqual([
      [open.id, false],
      [seen.id, false],
    ]);
    expect(page.pending_count).toBe(3);
  });

  test("one who may view none of them reads an empty list counting none", async () => {
    const { followUps, paged } = service(rows);
    const page = await followUps.list(person(ASKER), AGENT, { limit: 50 });
    expect(paged.map((input) => input.conversationIds)).toEqual([[]]);
    expect(page).toEqual({ items: [], next_cursor: null, pending_count: 0 });
  });

  test("one who may not see the agent, or an agent the workspace does not hold, is 404 and reads nothing", async () => {
    // The policy lets the admin read this one; only the workspace lacks it.
    const ghost = crypto.randomUUID();
    const { followUps, paged } = service(rows, [
      `agent.read ${ghost} ${ADMIN}`,
    ]);
    for (const [caller, agentId] of [
      [person(OUTSIDER), AGENT],
      [person(ADMIN), ghost],
    ] as const) {
      expect(
        codeOf(
          await followUps
            .list(caller, agentId, { limit: 50 })
            .catch((error: unknown) => error),
        ),
      ).toBe("NOT_FOUND");
    }
    expect(paged).toEqual([]);
  });

  test("an API key is refused to read or cancel, though it may read the agent", async () => {
    const row = listed(PRIVATE);
    const key = testCaller(WORKSPACE);
    const { followUps, paged, cancelled } = service(
      [row],
      [
        `agent.read ${AGENT} ${WORKSPACE}`,
        `routine.manage ${AGENT} ${WORKSPACE}`,
      ],
    );
    for (const call of [
      () => followUps.list(key, AGENT, { limit: 50 }),
      () => followUps.cancel(key, AGENT, row.id),
    ]) {
      expect(codeOf(await call().catch((error: unknown) => error))).toBe(
        "FORBIDDEN",
      );
    }
    expect(paged).toEqual([]);
    expect(cancelled).toEqual([]);
  });

  test("a page ends at its limit and names the next only when more follow", async () => {
    const { followUps } = service([open, seen]);
    const read = (limit: number) =>
      followUps.list(person(ADMIN), AGENT, { limit });
    expect(await read(1)).toMatchObject({
      items: [{ id: open.id }],
      next_cursor: `after ${open.id}`,
    });
    expect((await read(2)).next_cursor).toBeNull();
  });

  const PAGE = { state: null, cursor: undefined, limit: 50 };

  test("a person reads those they asked for by each agent's own rule: none of an agent or a conversation they may not see", async () => {
    const asked = (
      by: string,
      conversationId: ConversationId,
      agentId = AGENT,
    ) => listed(conversationId, { askedBy: { kind: "user", id: by }, agentId });
    const read = async (
      by: string,
      rows: FollowUpListed[],
      more: string[] = [],
    ) => {
      const { followUps } = service(rows, more);
      const mine = await followUps.rows(person(by), { agentId: null }, PAGE);
      return {
        open: mine.open,
        ended: mine.ended,
        rows: mine.rows.map(({ row }) => [row.follow_up.id, row.session_id]),
      };
    };
    const seenHere = asked(MEMBER, PUBLIC);
    const unseen = asked(MEMBER, PRIVATE);
    const elsewhere = asked(MEMBER, ELSEWHERE, OTHER_AGENT);
    const view = `conversation.view ${ELSEWHERE} ${MEMBER}`;
    const rows = [open, seenHere, unseen, elsewhere];
    expect(await read(MEMBER, rows, [view])).toEqual({
      open: 1,
      ended: 2,
      rows: [[seenHere.id, SESSION]],
    });
    const sees = `agent.read ${OTHER_AGENT} ${MEMBER}`;
    expect(await read(MEMBER, rows, [view, sees])).toEqual({
      open: 2,
      ended: 4,
      rows: [
        [seenHere.id, SESSION],
        [elsewhere.id, SESSION],
      ],
    });
    // An admin of the agent who left the channel is told nothing of it.
    expect(await read(ADMIN, [asked(ADMIN, PRIVATE)])).toEqual({
      open: 0,
      ended: 0,
      rows: [],
    });
  });

  test("of an agent, its admin gets no row, count or page of a closed conversation they may not view", async () => {
    const { followUps, paged } = service(rows);
    const its = { agentId: AGENT };
    const read = await followUps.rows(person(ADMIN), its, PAGE);
    expect(read.rows.map(({ row }) => row.follow_up.id)).toEqual([
      open.id,
      seen.id,
    ]);
    expect(read.open).toBe(3);
    expect(paged.map((input) => input.conversationIds)).toEqual([
      [PUBLIC, SEEN_PRIVATE],
    ]);
    expect(read.rows[0]?.row.follow_up).not.toHaveProperty("withheld");
  });

  test("a key asked for its own is refused", async () => {
    const { followUps } = service([open]);
    const read = followUps.rows(testCaller(WORKSPACE), { agentId: null }, PAGE);
    expect(codeOf(await read.catch((error: unknown) => error))).toBe(
      "FORBIDDEN",
    );
  });

  test("an item names a Werft user who asked, never a Slack one, and its thread's link", async () => {
    const { followUps } = service([
      listed(PUBLIC, { askedBy: { kind: "slack_user", id: "U0ASKER" } }),
    ]);
    const [item] = (await followUps.list(person(ADMIN), AGENT, { limit: 50 }))
      .items;
    expect(item?.asked_by).toEqual({ kind: "slack_user" });
    expect(item?.slack_thread).toEqual({
      team_id: "T0FOLLOW",
      channel_id: "C0FOLLOW",
      thread_ts: "1700000000.0001",
      url: "https://slack.com/archives/C0FOLLOW/p17000000000001",
    });
    expect(item?.due_at).toBe("2026-12-16T00:00:00.000Z");
  });

  test("an item gives the time a held one was held, and null for any other", async () => {
    const { followUps } = service([
      listed(PUBLIC, {
        state: "held",
        endReason: "thread_quiet",
        heldAt: Date.UTC(2026, 11, 14, 3, 4, 5),
      }),
      listed(PUBLIC),
    ]);
    const { items } = await followUps.list(person(ADMIN), AGENT, { limit: 50 });
    expect(items.map((item) => [item.state, item.held_at])).toEqual([
      ["held", "2026-12-14T03:04:05.000Z"],
      ["pending", null],
    ]);
  });
});

describe("who cancels an agent's follow-up", () => {
  test("an admin cancels it, with its receipt; the person ending it is named", async () => {
    const row = listed(PRIVATE);
    const { followUps, cancelled } = service([row]);
    const result = await followUps.cancel(person(ADMIN), AGENT, row.id);
    expect(result.receipt_id).toBe(RECEIPT);
    expect(result.follow_up).toMatchObject({
      id: row.id,
      state: "cancelled",
      end_reason: "cancelled_by_person",
      ended_by_user_id: ADMIN,
      note: null,
      withheld: false,
    });
    expect(cancelled).toEqual([
      { workspaceId: WORKSPACE, id: row.id, userId: ADMIN },
    ]);
  });

  test("the person who asked cancels their own though no admin", async () => {
    const row = listed(PUBLIC);
    const { followUps, cancelled } = service([row]);
    const result = await followUps.cancel(person(ASKER), AGENT, row.id);
    expect(result.receipt_id).toBe(RECEIPT);
    expect(cancelled.map((input) => input.userId)).toEqual([ASKER]);
  });

  test("anyone else who sees the agent is 403, and one who does not is 404; neither cancels", async () => {
    const row = listed(PUBLIC);
    const { followUps, cancelled } = service([row]);
    expect(
      codeOf(
        await followUps
          .cancel(person(MEMBER), AGENT, row.id)
          .catch((error: unknown) => error),
      ),
    ).toBe("FORBIDDEN");
    expect(
      codeOf(
        await followUps
          .cancel(person(OUTSIDER), AGENT, row.id)
          .catch((error: unknown) => error),
      ),
    ).toBe("NOT_FOUND");
    expect(cancelled).toEqual([]);
  });

  test("a closed channel's line the person may not view is 404 though they asked it, and one they may view is 403 unless they asked or administer", async () => {
    const hidden = listed(PRIVATE);
    const visible = listed(SEEN_PRIVATE);
    const { followUps, cancelled } = service([hidden, visible]);
    for (const [caller, row] of [
      [person(ASKER), hidden],
      [person(MEMBER), hidden],
    ] as const) {
      expect(
        codeOf(
          await followUps
            .cancel(caller, AGENT, row.id)
            .catch((error: unknown) => error),
        ),
      ).toBe("NOT_FOUND");
    }
    expect(
      codeOf(
        await followUps
          .cancel(person(MEMBER), AGENT, visible.id)
          .catch((error: unknown) => error),
      ),
    ).toBe("FORBIDDEN");
    expect(cancelled).toEqual([]);
    expect(hidden.state).toBe("pending");
  });

  test("a Slack person's follow-up has no asker to cancel it from the console", async () => {
    const row = listed(PUBLIC, { askedBy: { kind: "slack_user", id: ASKER } });
    const { followUps, cancelled } = service([row]);
    expect(
      codeOf(
        await followUps
          .cancel(person(ASKER), AGENT, row.id)
          .catch((error: unknown) => error),
      ),
    ).toBe("FORBIDDEN");
    expect(cancelled).toEqual([]);
  });

  test("a follow-up named under another agent, or none, is 404 and nothing is cancelled", async () => {
    const row = listed(PUBLIC);
    const { followUps, cancelled } = service([row]);
    for (const [agentId, id] of [
      [OTHER_AGENT, row.id],
      [AGENT, crypto.randomUUID()],
    ] as const) {
      expect(
        codeOf(
          await followUps
            .cancel(person(ADMIN), agentId, id)
            .catch((error: unknown) => error),
        ),
      ).toBe("NOT_FOUND");
    }
    expect(cancelled).toEqual([]);
  });

  test("one ended already answers as it is, with no receipt", async () => {
    const row = listed(PUBLIC, {
      state: "replaced",
      note: null,
      endedAt: Date.UTC(2026, 11, 15, 2),
    });
    const { followUps } = service([row]);
    const result = await followUps.cancel(person(ADMIN), AGENT, row.id);
    expect(result.receipt_id).toBeNull();
    expect(result.follow_up.state).toBe("replaced");
  });
});
