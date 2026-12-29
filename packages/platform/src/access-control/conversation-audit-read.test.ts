import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type ConversationInputId,
  conversationAuditReadResponseSchema,
  conversationTurnIdSchema,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import { userPrincipal } from "@werft-ai/testkit/callers";
import type { ThreadPostText } from "../conversations/ports/thread-post-texts.ts";
import {
  type ConversationTurnListStore,
  createConversationTurnListService,
  type StoredConversationTurnDetail,
} from "./conversation-turn-list.ts";
import { callerFor, createAuthorizationPolicy } from "./policy.ts";

const WORKSPACE = randomUUID();
const AGENT = randomUUID();
const CONVERSATION = randomUUID();
const OWNER = randomUUID();
const PERSON = randomUUID();
const SESSION = randomUUID();

const REASON = {
  justification_category: "security_incident" as const,
  justification: "Checking a leaked token",
  justification_reference: "SEC-12",
};

type Message = StoredConversationTurnDetail["message"];
const slackMessage = (ts: string): Message => ({
  id: randomUUID() as ConversationInputId,
  source: "slack",
  sentAt: "2026-12-07T05:00:00.000Z",
  post: { channelId: "D0DIRECT", ts },
});

function turnRow(
  message: Message,
  extra: Partial<StoredConversationTurnDetail & { sessionIds: string[] }> = {},
): StoredConversationTurnDetail & { sessionIds: string[] } {
  return {
    conversationId: CONVERSATION,
    channelId: null,
    item: {
      id: conversationTurnIdSchema.parse(randomUUID()),
      started_at: "2026-12-07T05:00:00.000Z",
      ended_at: "2026-12-07T05:00:09.000Z",
      state: "decided",
      limit: null,
      refusal: null,
      end_reason: null,
      end_detail: null,
      requester: { kind: "user", user_id: PERSON },
      decision: "reply",
      models: [],
      input_tokens: 0,
      output_tokens: 0,
      cost_usd: "0",
      unpriced_calls: 0,
      slack_thread: null,
      thread_task_session_id: null,
      place: "dm",
      decision_reason: "a question answered",
      read_tools: null,
    },
    thread: { teamId: "T0TEAM", channelId: "D0DIRECT", ts: "1.000100" },
    message,
    slackOnly: null,
    proposal: null,
    sessionIds: [],
    ...extra,
  };
}

function world(slackTextHidden = false, recordFails = false, ownThreads = 0) {
  const web = randomUUID() as ConversationInputId;
  const rows = [
    turnRow(
      {
        id: web,
        source: "web",
        sentAt: "2026-12-07T05:00:00.000Z",
        post: null,
      },
      { sessionIds: [SESSION] },
    ),
    turnRow(slackMessage("2.000100")),
    turnRow(slackMessage("3.000100")),
    turnRow(slackMessage("4.000100")),
    turnRow(slackMessage("5.000100")),
    turnRow(null, {
      slackOnly: { post: { channelId: "D0DIRECT", ts: "6.000100" } },
    }),
  ];
  for (let index = 0; index < ownThreads; index += 1) {
    rows.push(
      turnRow(slackMessage("2.000100"), {
        thread: {
          teamId: "T0TEAM",
          channelId: "D0DIRECT",
          ts: `${index + 10}.000100`,
        },
      }),
    );
  }
  const reading = { now: 0, peak: 0 };
  const slack = new Map<string, ThreadPostText>([
    ["2.000100", { state: "read", text: "from Slack" }],
    ["3.000100", { state: "loading" }],
    ["4.000100", { state: "unavailable" }],
    ["5.000100", { state: "deleted" }],
    ["6.000100", { state: "read", text: "let go by Werft" }],
  ]);
  const reads: string[] = [];
  const slackReads: string[][] = [];
  const recorded: { outcome: string; resource: string | null }[] = [];
  const store = {
    conversationPage: async () => {
      reads.push("page");
      return {
        conversation: { id: CONVERSATION, kind: "dm", agent_id: AGENT },
        items: rows,
        nextCursor: "next",
        slackTextHidden,
      };
    },
    texts: async () => {
      reads.push("texts");
      return {
        inputs: new Map([[web, "from the console"]]),
        answer: "the answer",
      };
    },
    repositoryReads: async () => [],
  } as unknown as ConversationTurnListStore;
  const service = createConversationTurnListService({
    authorization: createAuthorizationPolicy({
      identity: {
        reread: async ({ principal }) => ({
          status: "ok",
          principal,
          ...(principal.id === OWNER && { primaryOwner: true as const }),
        }),
      },
      conversations: {
        placeOf: async () => ({
          agentId: AGENT,
          kind: "dm",
          personUserId: PERSON,
        }),
        slackLinked: async () => false,
        isMember: async () => false,
      } as never,
      decisions: {
        record: async ({ request, decision }) => {
          if (recordFails) throw new Error("the audit log is down");
          recorded.push({
            outcome: decision.outcome,
            resource: request.resource.id,
          });
        },
      },
    }),
    agents: { get: async () => null },
    store,
    // The usual screens' reads leave people out: an audit read asks none.
    postTexts: { texts: () => Promise.reject(new Error("not asked here")) },
    channels: () => Promise.reject(new Error("not asked here")),
    auditPostTexts: {
      texts: async ({ posts }) => {
        slackReads.push(posts.map((post) => post.ts));
        reading.now += 1;
        reading.peak = Math.max(reading.peak, reading.now);
        await Bun.sleep(1);
        reading.now -= 1;
        return new Map(
          posts.map((post) => [post.ts, slack.get(post.ts) as ThreadPostText]),
        );
      },
    },
  });
  const read = (
    id: string,
    role: WorkspaceRole,
    reason: Partial<typeof REASON> & { cursor?: string } = REASON,
  ) =>
    service.auditReadConversation(
      callerFor(
        userPrincipal(id, WORKSPACE, role),
        { kind: "web" },
        randomUUID(),
      ),
      CONVERSATION,
      { ...reason, limit: 50 } as never,
    );
  return { read, reads, slack, slackReads, reading, recorded };
}

describe("the primary owner's audit read of a conversation", () => {
  test("audit read of a conversation returns its turns with text, each Slack text read now or its state named", async () => {
    const { read, slackReads, recorded } = world();
    const page = conversationAuditReadResponseSchema.parse(
      await read(OWNER, "owner"),
    );
    expect(
      page.items.map((item) => {
        const said = item.slack_only ?? item.messages[0];
        return [said?.body, said?.body_state];
      }),
    ).toEqual([
      ["from the console", null],
      ["from Slack", null],
      [null, "loading"],
      [null, "unavailable"],
      [null, "deleted"],
      ["let go by Werft", null],
    ]);
    expect(page.items[0]?.answer?.body).toBe("the answer");
    expect(page.items[0]?.turn.decision_reason).toBe("a question answered");
    expect(page.items.map((item) => item.session_ids)).toEqual([
      [SESSION],
      [],
      [],
      [],
      [],
      [],
    ]);
    expect(page.next_cursor).toBe("next");
    // One read of the thread, whatever the number of turns in it.
    expect(slackReads).toHaveLength(1);
    // Every page is its own decision, on the conversation named.
    await read(OWNER, "owner");
    expect(recorded).toEqual([
      { outcome: "allow", resource: CONVERSATION },
      { outcome: "allow", resource: CONVERSATION },
    ]);
  });

  test("a Slack text that will not come says why, a held message's and a let go one's", async () => {
    const { read, slack } = world();
    slack.set("4.000100", { state: "unavailable", why: "no_access" });
    slack.set("6.000100", { state: "unavailable", why: "no_access" });
    const page = conversationAuditReadResponseSchema.parse(
      await read(OWNER, "owner"),
    );
    expect(page.items[3]?.messages[0]?.body_state).toBe("no_access");
    expect(page.items[5]?.slack_only?.body_state).toBe("no_access");
  });

  test("each Slack text says who wrote it; a console text, one that will not come and a hidden one name nobody", async () => {
    const kindsOf = async ({ read }: ReturnType<typeof world>) =>
      conversationAuditReadResponseSchema
        .parse(await read(OWNER, "owner"))
        .items.map(
          (item) => (item.slack_only ?? item.messages[0])?.author_kind,
        );
    const shown = world();
    shown.slack.set("2.000100", {
      state: "read",
      text: "from a guest",
      authorKind: "guest",
    });
    shown.slack.set("3.000100", {
      state: "read",
      text: "from nobody Slack would name",
      authorKind: "unconfirmed",
    });
    shown.slack.set("6.000100", {
      state: "read",
      text: "let go by Werft",
      authorKind: "external",
    });
    expect(await kindsOf(shown)).toEqual([
      null,
      "guest",
      "unconfirmed",
      null,
      null,
      "external",
    ]);
    expect(await kindsOf(world(true))).toEqual(Array(6).fill(null));
  });

  test("a page of many threads reads eight of them at a time", async () => {
    const { read, slackReads, reading } = world(false, false, 12);
    await read(OWNER, "owner");
    expect(slackReads).toHaveLength(13);
    expect(reading.peak).toBe(8);
  });

  test("a hidden Slack text is not read from Slack", async () => {
    const { read, slackReads } = world(true);
    const page = conversationAuditReadResponseSchema.parse(
      await read(OWNER, "owner"),
    );
    expect(slackReads).toEqual([]);
    expect(
      page.items.map((item) => {
        const said = item.slack_only ?? item.messages[0];
        return [said?.body, said?.body_state];
      }),
    ).toEqual([
      ["from the console", null],
      ...Array.from({ length: 5 }, () => [null, "hidden"]),
    ]);
    // The link and the agent's answer stay.
    expect(page.items[1]?.messages[0]?.slack?.url).toContain("D0DIRECT");
    expect(page.items[1]?.answer?.body).toBe("the answer");
  });

  test("an audit read that cannot be recorded reads nothing", async () => {
    const { read, reads, slackReads } = world(false, true);
    await expect(read(OWNER, "owner")).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect([reads, slackReads]).toEqual([[], []]);
  });

  test("a later page is judged and recorded again", async () => {
    const { read, reads, recorded } = world();
    const later = { ...REASON, cursor: "next" };
    await expect(read(PERSON, "member", later)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(reads).toEqual([]);
    await read(OWNER, "owner", later);
    expect(recorded.map((row) => row.outcome)).toEqual(["deny", "allow"]);
  });

  test("a refused audit read reads nothing, Slack's included", async () => {
    const { read, reads, slackReads, recorded } = world();
    const refused = [
      () => read(randomUUID(), "owner"),
      () => read(PERSON, "member"),
      ...Object.keys(REASON).map(
        (left) => () => read(OWNER, "owner", { ...REASON, [left]: undefined }),
      ),
      // Zero-width, direction and line characters show nothing.
      ...["justification", "justification_reference"].map(
        (field) => () =>
          read(OWNER, "owner", {
            ...REASON,
            [field]: "\u200b\u2060\u00ad\u202e\n",
          }),
      ),
    ];
    for (const attempt of refused) {
      await expect(attempt()).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect([reads, slackReads]).toEqual([[], []]);
    expect(recorded.map((row) => row.outcome)).toEqual(
      refused.map(() => "deny"),
    );
  });
});
