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
  FollowUpListed,
  FollowUpPageInput,
  FollowUpStore,
  FollowUpsSeen,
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

/**
 * Allows exactly the listed "action id person" lines; a conversation it does
 * not is "not_found", any other "role". A viewer is in every listed one.
 */
function policy(allowed: readonly string[]): AuthorizationPolicy {
  return {
    authorize: async (request: AuthorizationRequest) =>
      (allowed.includes(
        `${request.action} ${request.resource.id} ${request.subject.principal?.id}`,
      )
        ? { outcome: "allow", reason_code: "ok", effective_scopes: [] }
        : {
            outcome: "deny",
            reason_code:
              request.action === "conversation.view" ? "not_found" : "role",
            effective_scopes: [],
          }) as unknown as AuthorizationDecision,
    conversationViewerOf: async (subject, _ownerScope, agentIds) => {
      const userId = subject.principal?.id ?? "";
      return {
        userId,
        agentIds,
        presentIn: [PUBLIC, PRIVATE, SEEN_PRIVATE, ELSEWHERE].filter((id) =>
          allowed.includes(`conversation.view ${id} ${userId}`),
        ),
      };
    },
  };
}

// The owner administers the agent and is a member of SEEN_PRIVATE. The member
// sees the agent and is one too; the asker sees the agent and the public
// channel; the outsider sees nothing.
const RULES = [
  `agent.read ${AGENT} ${ADMIN}`,
  `routine.pause ${AGENT} ${ADMIN}`,
  `conversation.view ${PUBLIC} ${ADMIN}`,
  `conversation.view ${SEEN_PRIVATE} ${ADMIN}`,
  `agent.read ${AGENT} ${MEMBER}`,
  `conversation.view ${PUBLIC} ${MEMBER}`,
  `conversation.view ${SEEN_PRIVATE} ${MEMBER}`,
  `agent.read ${AGENT} ${ASKER}`,
  `conversation.view ${PUBLIC} ${ASKER}`,
  `agent.read ${OTHER_AGENT} ${ADMIN}`,
  `routine.pause ${OTHER_AGENT} ${ADMIN}`,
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
    sessionId: SESSION,
    workStopped: false,
    thread: {
      teamId: "T0FOLLOW",
      channelId: "C0FOLLOW",
      ts: "1700000000.0001",
    },
    ...overrides,
  };
}

function service(
  rows: readonly FollowUpListed[] = [],
  more: readonly string[] = [],
) {
  const paged: FollowUpPageInput[] = [];
  const cancelled: Parameters<FollowUpStore["cancelAudited"]>[0][] = [];
  const seen = ({ viewer, agentIds, askedBy }: FollowUpsSeen) =>
    rows.filter(
      (row) =>
        agentIds.includes(row.agentId) &&
        viewer.presentIn.includes(row.conversationId) &&
        (askedBy === undefined || row.askedBy.id === askedBy),
    );
  const store: Pick<
    FollowUpStore,
    "find" | "page" | "counts" | "agentIdsAskedBy" | "cancelAudited"
  > = {
    find: async (workspaceId, id) =>
      rows.find((row) => row.workspaceId === workspaceId && row.id === id) ??
      null,
    agentIdsAskedBy: async (workspaceId, userId) =>
      workspaceId === WORKSPACE
        ? [
            ...new Set(
              rows
                .filter((row) => row.askedBy.id === userId)
                .map((row) => row.agentId),
            ),
          ]
        : [],
    counts: async (input) => {
      const open = seen(input).filter((row) => row.state === "pending").length;
      return { open, ended: seen(input).length - open };
    },
    page: async (input) => {
      paged.push(input);
      return seen(input)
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

  test("an owner and a member alike read, with its note, what is in the conversations they may view, and count only that", async () => {
    for (const reader of [ADMIN, MEMBER]) {
      const { followUps } = service(rows);
      const page = await followUps.list(person(reader), AGENT, { limit: 50 });
      expect(
        page.items.map((item) => [item.id, item.note, item.withheld]),
      ).toEqual([
        [open.id, "check whether the pull request merged", false],
        [seen.id, "check whether the pull request merged", false],
      ]);
      expect(page.pending_count).toBe(2);
    }
  });

  test("one that ended as its stopped work closed is read with its note, by whoever may view its conversation alone; any other ended one has none", async () => {
    const over = (
      conversationId: ConversationId,
      endReason: FollowUpListed["endReason"],
    ) =>
      listed(conversationId, {
        state: "dropped",
        endReason,
        endedAt: Date.UTC(2026, 11, 15, 2),
      });
    const kept = over(PUBLIC, "work_closed");
    const unseen = over(PRIVATE, "work_closed");
    const others = (["restarted", "thread_left"] as const).map((reason) =>
      over(PUBLIC, reason),
    );
    const { followUps } = service([kept, unseen, ...others]);
    const page = await followUps.list(person(MEMBER), AGENT, { limit: 50 });
    expect(page.items.map((item) => [item.id, item.note])).toEqual([
      [kept.id, "check whether the pull request merged"],
      ...others.map((row) => [row.id, null]),
    ]);
    const cards = await followUps.rows(
      person(MEMBER),
      { agentId: AGENT },
      { state: null, cursor: undefined, limit: 50 },
    );
    expect(cards.rows.map(({ row }) => row.follow_up.note)).toEqual([
      "check whether the pull request merged",
      null,
      null,
    ]);
  });

  test("an answer that leaves some out is the one there would be without them", async () => {
    const answer = async (having: readonly FollowUpListed[]) =>
      await service(having).followUps.list(person(ADMIN), AGENT, { limit: 50 });
    expect(await answer(rows)).toEqual(await answer([open, seen]));
    expect(await answer([closed, woken])).toEqual(await answer([]));
  });

  test("one who may not see the agent, or an agent the workspace does not hold, is 404 and reads nothing", async () => {
    // The policy lets the owner read this one; only the workspace lacks it.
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
        `routine.pause ${AGENT} ${WORKSPACE}`,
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
    const over = { ...asked(MEMBER, PUBLIC), state: "woken" as const };
    const unseen = asked(MEMBER, PRIVATE);
    const elsewhere = asked(MEMBER, ELSEWHERE, OTHER_AGENT);
    const view = `conversation.view ${ELSEWHERE} ${MEMBER}`;
    const rows = [open, seenHere, over, unseen, elsewhere];
    expect(await read(MEMBER, rows, [view])).toEqual({
      open: 1,
      ended: 1,
      rows: [
        [seenHere.id, SESSION],
        [over.id, SESSION],
      ],
    });
    const sees = `agent.read ${OTHER_AGENT} ${MEMBER}`;
    expect(await read(MEMBER, rows, [view, sees])).toEqual({
      open: 2,
      ended: 1,
      rows: [
        [seenHere.id, SESSION],
        [over.id, SESSION],
        [elsewhere.id, SESSION],
      ],
    });
    // A manager of the agent who left the channel is told nothing of it.
    expect(await read(ADMIN, [asked(ADMIN, PRIVATE)])).toEqual({
      open: 0,
      ended: 0,
      rows: [],
    });
  });

  test("of an agent, its owner gets no row, count or page of a closed conversation they may not view", async () => {
    const { followUps } = service(rows);
    const its = { agentId: AGENT };
    const read = await followUps.rows(person(ADMIN), its, PAGE);
    expect(read.rows.map(({ row }) => row.follow_up.id)).toEqual([
      open.id,
      seen.id,
    ]);
    expect([read.open, read.ended]).toEqual([2, 0]);
    expect(read.rows[0]?.row.follow_up).not.toHaveProperty("withheld");
  });

  test("of a session someone reads, they get its rows though they may not see the agent, and only those their view of the session holds", async () => {
    const { followUps, paged } = service(rows);
    const its = (presentIn: readonly ConversationId[]) => ({
      agentId: AGENT,
      session: {
        id: SESSION,
        viewer: { userId: OUTSIDER, agentIds: [], presentIn },
      },
    });
    const ids = async (presentIn: readonly ConversationId[]) =>
      (await followUps.rows(person(OUTSIDER), its(presentIn), PAGE)).rows.map(
        ({ row }) => row.follow_up.id,
      );
    expect(await ids([SEEN_PRIVATE])).toEqual([seen.id]);
    expect(await ids([])).toEqual([]);
    expect(paged.map(({ sessionId }) => sessionId)).toEqual([SESSION, SESSION]);
    // Without the session the agent is as hidden as before.
    const read = followUps.rows(person(OUTSIDER), { agentId: AGENT }, PAGE);
    expect(codeOf(await read.catch((error: unknown) => error))).toBe(
      "NOT_FOUND",
    );
    const keyed = followUps.rows(
      testCaller(WORKSPACE),
      its([SEEN_PRIVATE]),
      PAGE,
    );
    expect(codeOf(await keyed.catch((error: unknown) => error))).toBe(
      "FORBIDDEN",
    );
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

  test("an item says that its work was stopped, and nothing of it where it was not", async () => {
    const { followUps } = service([
      listed(PUBLIC, { workStopped: true }),
      listed(PUBLIC),
    ]);
    const { items } = await followUps.list(person(ADMIN), AGENT, { limit: 50 });
    expect(items.map((item) => item.work_stopped)).toEqual([true, undefined]);
  });
});

describe("who cancels an agent's follow-up", () => {
  test("an owner cancels it, with its receipt; the person ending it is named", async () => {
    const row = listed(SEEN_PRIVATE);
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

  test("the person who asked cancels their own though no owner", async () => {
    const row = listed(PUBLIC);
    const { followUps, cancelled } = service([row]);
    const result = await followUps.cancel(person(ASKER), AGENT, row.id);
    expect(result.receipt_id).toBe(RECEIPT);
    expect(cancelled.map((input) => input.userId)).toEqual([ASKER]);
  });

  test("one who asked and may not see the agent, only where it is, lists and cancels their own, and nobody else's", async () => {
    const own = { askedBy: { kind: "user" as const, id: OUTSIDER } };
    const mine = listed(PUBLIC, own);
    const left = listed(PRIVATE, own);
    const { followUps, cancelled } = service(
      [mine, left, listed(PUBLIC)],
      [`conversation.view ${PUBLIC} ${OUTSIDER}`],
    );
    const outsider = person(OUTSIDER);
    const page = await followUps.list(
      outsider,
      AGENT,
      { limit: 50 },
      { own: true },
    );
    expect(page.items.map((item) => item.id)).toEqual([mine.id]);
    expect(page.pending_count).toBe(1);
    expect(
      codeOf(
        await followUps
          .cancel(outsider, AGENT, left.id)
          .catch((error: unknown) => error),
      ),
    ).toBe("NOT_FOUND");
    expect(cancelled).toEqual([]);
    await followUps.cancel(outsider, AGENT, mine.id);
    expect(cancelled.map((input) => input.id)).toEqual([mine.id]);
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

  test("a line the person may not view is 404 though they asked it or administer the agent, and one they may view is 403 unless they do", async () => {
    const hidden = listed(PRIVATE);
    const visible = listed(SEEN_PRIVATE);
    const { followUps, cancelled } = service([hidden, visible]);
    for (const [caller, row] of [
      [person(ASKER), hidden],
      [person(MEMBER), hidden],
      [person(ADMIN), hidden],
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
