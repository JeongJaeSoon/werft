// A DM thread whose task ended: the person's next message there is a
// conversation's turn. The stores and the tools are the real ones; Slack's
// thread is a stand-in that gives back the post the outbox recorded.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  CONFIRMED_HAND_OFF_REQUEST_TOOL,
  CONFIRMED_HAND_OFF_TOOL,
  type ConversationRuntimeId,
  type ConversationTopicId,
  type ConversationTurnLeaseId,
  type SessionId,
  scopesForRole,
  type WebSessionId,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import { answerAs } from "@werft-ai/db/testing/asking-session";
import { FOLLOW_UP_TEAM } from "@werft-ai/db/testing/follow-ups";
import { testWorkerGateway } from "@werft-ai/db/testing/gateway";
import { claimLaunch } from "@werft-ai/db/testing/sessions";
import {
  type Caller,
  callerFor,
  createAuthorizationPolicy,
  createConversationReadTools,
} from "@werft-ai/platform";
import { approvalInputHash } from "@werft-ai/runtime-core";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { testCatalog } from "../testing/catalog.ts";
import { callTool, endLastTurn, toolsOf } from "../testing/handoffs.ts";
import {
  type ThreadHandoffs,
  threadHandoffs,
} from "../testing/thread-handoffs.ts";
import {
  type HeldTurn,
  type WokenTurnWorld,
  wokenTurnWorld,
} from "../testing/woken-turns.ts";

const DM = "D0ASKER";
const ANSWER = "Three open issues: Alpha, Beta and Gamma.";

let w: WokenTurnWorld;
let h: ThreadHandoffs;
let receiver: string;
let dm: string;
let dmBinding: string;

beforeEach(async () => {
  w = await wokenTurnWorld(await migratedPGlite());
  h = await threadHandoffs(w);
  receiver = await h.receiver();
  dm = (
    await schema
      .createPostgresConversationStore(w.db)
      .findOrCreateConversation({
        kind: "dm",
        workspaceId: w.world.workspaceId,
        agentId: w.world.agentId,
        personUserId: w.person.userId,
      })
  ).id;
  dmBinding = randomUUID();
  await sql(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
       installation_id, surface_kind, mode, listen, ceiling_actions,
       ceiling_disclosure, status)
     VALUES ($1, $2, $3, 'slack', $4, 'dm', 'on', 'mention',
       '{session.read,session.submit}', 'full', 'ready')`,
    dmBinding,
    w.world.workspaceId,
    w.world.agentId,
    w.place.installationId,
  );
}, 60_000);

afterEach(async () => {
  await w.client.close();
});

const sql = (text: string, ...values: unknown[]) =>
  w.client.query(text, values);

const asker = (): Caller => {
  const caller = callerFor(
    {
      kind: "user",
      id: w.person.userId,
      workspace_id: w.world.workspaceId,
      role: "member",
      scopes: [...scopesForRole("member")],
    },
    { kind: "web" },
    randomUUID(),
  );
  if (caller.actor === undefined) throw new Error("no actor");
  const webSessionId = randomUUID() as WebSessionId;
  return { ...caller, actor: { ...caller.actor, webSessionId } };
};

/** The topic of a thread of the DM. */
const topicAt = async (threadTs: string): Promise<ConversationTopicId> =>
  (
    await schema
      .createPostgresConversationStore(w.db)
      .findOrCreateThreadTopic(dm as never, {
        teamId: FOLLOW_UP_TEAM,
        channelId: DM,
        threadTs,
      })
  ).id;

/** A task of the DM thread that answered there and is over. */
async function endedTask({ ownAccount }: { ownAccount: boolean }) {
  const { workspaceId, agentId } = w.world;
  const { session_id } = await h.sessions.createSession(asker(), {
    idempotencyKey: randomUUID(),
    body: { agent_id: agentId, message: "Which issues are open?" },
    shareScope: "private",
  });
  const sessionId = session_id as SessionId;
  const threadTs = w.nextTs();
  const answerTs = w.nextTs();
  const topicId = await topicAt(threadTs);
  if (ownAccount) {
    await w.db.insert(schema.receipts).values({
      id: randomUUID(),
      ownerId: workspaceId,
      operation: "call_mcp",
      targetRef: { session_id: sessionId },
      result: {
        tool: "list_issues",
        connection_owner: "user",
        connection_user_id: w.person.userId,
      },
    });
  }
  await endLastTurn(w.db, sessionId, "completed", { result: ANSWER });
  await sql(
    `UPDATE events SET payload = payload || '{"type":"assistant","message":{}}'
     WHERE session_id = $1 AND type = 'assistant'`,
    sessionId,
  );
  const [session] = await w.db
    .select({ releaseId: schema.sessions.agentReleaseId })
    .from(schema.sessions)
    .where(eq(schema.sessions.id, sessionId));
  const linkId = randomUUID();
  await w.db.insert(schema.sessionLinks).values({
    id: linkId,
    workspaceId,
    ownerId: workspaceId,
    sessionId,
    installationId: w.place.installationId,
    surfaceBindingId: dmBinding,
    surfaceRef: `${DM}:${threadTs}`,
    channelId: DM,
    threadId: threadTs,
    openedByTs: threadTs,
    agentId,
    releaseId: session?.releaseId as string,
    createdBy: w.person.userId,
    closedAt: new Date(),
    closedReason: "completed",
  });
  const [app] = await w.db
    .select({ id: schema.slackApps.id })
    .from(schema.slackApps)
    .where(eq(schema.slackApps.agentId, agentId));
  await w.db.insert(schema.slackOutbox).values({
    id: randomUUID(),
    workspaceId,
    agentId,
    slackAppId: app?.id as string,
    installationId: w.place.installationId,
    kind: "reply",
    channelId: DM,
    threadTs,
    sessionId,
    sessionLinkId: linkId,
    body: { text: ANSWER } as never,
    dedupeKey: `reply:${linkId}:1`,
    status: "sent",
    slackTs: answerTs,
    sourcesTurn: 1,
  });
  await sql(
    `UPDATE sessions SET admission_state = 'closed',
       parent_conversation_id = $2 WHERE id = $1`,
    sessionId,
    dm,
  );
  return { sessionId, topicId, threadTs, answerTs };
}

type Ended = Awaited<ReturnType<typeof endedTask>>;

/** The turn of the person's next message in the thread. */
async function nextTurn(topicId: ConversationTopicId) {
  const asked = await w.askedTurn(topicId);
  await sql(
    `UPDATE conversation_turns SET conversation_id = $2,
       release_id = (SELECT release_id FROM session_links LIMIT 1),
       slack_subject = jsonb_set(jsonb_set(
         slack_subject #- '{subject,surface,channel_id}',
         '{subject,surface,channel_kind}', '"dm"'),
         '{subject,surface,binding_id}', to_jsonb($3::text))
     WHERE id = $1`,
    asked.turnId,
    dm,
    dmBinding,
  );
  await sql(
    `UPDATE conversation_engagements SET channel_id = $2
     WHERE conversation_turn_id = $1`,
    asked.turnId,
    DM,
  );
  return asked.turnId;
}

const reads = ({ threadTs, answerTs }: Ended) =>
  createConversationReadTools({
    store: schema.createPostgresConversationReadToolStore(w.db),
    threads: {
      read: async () => ({
        outcome: "read",
        withheld: 0,
        messages: [
          {
            ts: threadTs,
            author: { kind: "person", slackUserId: w.person.slackUserId },
            text: "Which issues are open?",
          },
          {
            ts: answerTs,
            author: { kind: "bot", botId: "B0BOT", slackUserId: "U0BOT" },
            text: ANSWER,
          },
        ],
      }),
    } as never,
    door: {} as never,
    contexts: {
      sharing: async () => "internal",
      channelSummary: async () => ({ outcome: "unknown_conversation" }),
    },
    sharingOf: async () => "internal",
  });

const read = async (
  ended: Ended,
  held: HeldTurn,
  tool: "read_thread" | "find_work" | "read_turns",
) => {
  const { turnId, leaseId, runtimeId } = held;
  if (tool === "find_work") {
    return (await h.call(held, tool, { id: ended.sessionId })).text;
  }
  const answer = await reads(ended).call({
    turnId,
    leaseId: leaseId as ConversationTurnLeaseId,
    runtimeId: runtimeId as ConversationRuntimeId,
    tool,
  });
  if (answer.outcome !== "read") throw new Error(JSON.stringify(answer));
  return answer.text;
};

/** The turn's permit with the reads it keeps; `h.within` leaves none behind. */
const keptReads = (turnId: string, tools: string[]) =>
  sql(
    `INSERT INTO conversation_turn_permits (turn_id, token_hash, root_kind,
         connection_id, path, model, max_tokens, max_request_bytes, call_key,
         expires_at, read_tools)
       VALUES ($1::uuid, sha256(convert_to($1::text, 'UTF8')), 'none',
         'conn-messages', '/v1/messages', 'claude-haiku-4-5', 256, 4096,
         $1::text || ':m2', now() + interval '3 minutes', $2)`,
    turnId,
    tools,
  );

const REQUEST = `Look into these: ${ANSWER}`;

describe("a DM's turn after a task that used the person's own account", () => {
  for (const tool of ["read_thread", "find_work"] as const) {
    test(`hands nothing on once ${tool} gave the answer, and is told to open a task`, async () => {
      const ended = await endedTask({ ownAccount: true });
      expect(
        await schema
          .createPostgresHandoffStore(
            w.db,
            () => {},
            () => {},
          )
          .awaiting(ended.sessionId, { agentId: receiver }),
      ).toEqual([w.person.userId]);

      const turnId = await nextTurn(ended.topicId);
      const answer = await h.within(turnId, async (held) => {
        expect(await read(ended, held, tool)).toContain(ANSWER);
        return h.handOff(held, receiver, { request: REQUEST });
      });
      expect(answer).toMatchObject({ isError: true });
      expect(answer.text).toContain("spawn_task");
      expect(await h.given()).toEqual([]);
    });
  }

  test("a turn that read an answer sends no other agent an answer either", async () => {
    const ended = await endedTask({ ownAccount: true });
    const answering = (held: HeldTurn) =>
      h.call(held, "answer_handoff", {
        handoff_id: randomUUID(),
        answer: ANSWER,
      });
    const turnId = await nextTurn(ended.topicId);
    await h.within(turnId, async (held) => {
      expect((await answering(held)).text).not.toContain("spawn_task");
      await read(ended, held, "read_thread");
      expect(await answering(held)).toMatchObject({
        isError: true,
        text: expect.stringContaining("spawn_task"),
      });
    });
  });

  test("a turn that did not read the answer hands work on at once", async () => {
    const ended = await endedTask({ ownAccount: true });
    const turnId = await nextTurn(ended.topicId);
    expect(
      await h.within(turnId, (held) => h.handOff(held, receiver)),
    ).toMatchObject({ isError: false });
  });

  test("a turn that read a task which used nobody's own account hands work on at once", async () => {
    const ended = await endedTask({ ownAccount: false });
    const turnId = await nextTurn(ended.topicId);
    const answer = await h.within(turnId, async (held) => {
      await read(ended, held, "read_thread");
      await read(ended, held, "find_work");
      return h.handOff(held, receiver, { request: REQUEST });
    });
    expect(answer).toMatchObject({ isError: false });
  });

  test("another topic of the DM asks once it read what the topics answered, and not before", async () => {
    const ended = await endedTask({ ownAccount: true });
    const first = await nextTurn(ended.topicId);
    await h.within(first, (held) => read(ended, held, "read_thread"));
    await w.answered(first);
    const other = await topicAt(w.nextTs());
    const turnId = await nextTurn(other);
    await h.within(turnId, async (held) => {
      expect(await h.handOff(held, receiver)).toMatchObject({ isError: false });
    });
    const later = await nextTurn(other);
    await h.within(later, async (held) => {
      await read(ended, held, "read_turns");
      expect(
        await h.handOff(held, receiver, { request: REQUEST }),
      ).toMatchObject({ isError: true });
    });
    // The other topics it read count without the posts they are known by.
    await sql("UPDATE slack_outbox SET slack_ts = '1.1'");
    await keptReads(first, ["read_thread"]);
    await keptReads(later, ["read_turns"]);
    const store = schema.createPostgresHandoffStore(
      w.db,
      () => {},
      () => {},
    );
    expect(await store.readOwnAccounts(other)).toBe(true);
  });

  test("what a topic read counts when it cannot be told whole, and when it cannot be read", async () => {
    const ended = await endedTask({ ownAccount: false });
    const unread: unknown[] = [];
    const store = schema.createPostgresHandoffStore(
      w.db,
      () => {},
      (held) => unread.push(held),
    );
    const turnId = await nextTurn(ended.topicId);
    expect(await store.readOwnAccounts(ended.topicId)).toBe(false);
    await sql(
      `UPDATE conversation_turns
       SET sources = '{"direct": [], "inherited": [], "overflow": true}'
       WHERE id = $1`,
      turnId,
    );
    expect(await store.readOwnAccounts(ended.topicId)).toBe(true);
    await sql("UPDATE conversation_turns SET sources = NULL");
    expect(await store.readOwnAccounts(ended.topicId)).toBe(false);
    expect(unread).toEqual([]);

    await sql("ALTER TABLE conversation_topics RENAME TO topics_away");
    expect(await store.readOwnAccounts(ended.topicId)).toBe(true);
    expect(
      await store.awaiting(ended.sessionId, { agentId: receiver }),
    ).toEqual([w.person.userId]);
    expect(unread).toEqual([
      { topicId: ended.topicId },
      { sessionId: ended.sessionId },
    ]);
  });

  test("a turn whose read tools were not kept counts as one that read the thread", async () => {
    const ended = await endedTask({ ownAccount: true });
    const turnId = await nextTurn(ended.topicId);
    await h.within(turnId, async (held) => {
      await sql("UPDATE conversation_turn_permits SET read_tools = NULL");
      expect(await h.handOff(held, receiver)).toMatchObject({ isError: true });
    });
  });

  test("the task itself is refused until the person allows it", async () => {
    const ended = await endedTask({ ownAccount: true });
    await sql(
      `UPDATE sessions SET admission_state = 'active' WHERE id = $1`,
      ended.sessionId,
    );
    await h.sessions.appendMessage(asker(), ended.sessionId, {
      idempotencyKey: randomUUID(),
      body: { message: "Hand it on.", mode: "enqueue" },
    });
    const refused = await callTool(w.db, h, ended.sessionId, "hand_off_work", {
      agent_id: receiver,
      title: "The issues",
      request: REQUEST,
    });
    expect(refused).toMatchObject({ isError: true });
    expect(refused.text).toContain(CONFIRMED_HAND_OFF_TOOL);
    expect(await h.given()).toEqual([]);
  });

  test("a later turn of the topic asks for what an earlier one read", async () => {
    const ended = await endedTask({ ownAccount: true });
    const first = await nextTurn(ended.topicId);
    await h.within(first, (held) => read(ended, held, "read_thread"));
    await w.answered(first);
    const second = await nextTurn(ended.topicId);
    const answer = await h.within(second, (held) =>
      h.handOff(held, receiver, { request: REQUEST }),
    );
    expect(answer).toMatchObject({ isError: true });
  });

  test("a post read in the DM names its task, whichever thread the task is of", async () => {
    const ended = await endedTask({ ownAccount: true });
    const turnId = await nextTurn(ended.topicId);
    await h.within(turnId, (held) => read(ended, held, "read_thread"));
    await sql("UPDATE conversation_turn_permits SET read_tools = '{}'");
    const readIn = () =>
      schema
        .createPostgresHandoffStore(
          w.db,
          () => {},
          () => {},
        )
        .readOwnAccounts(ended.topicId);
    expect(await readIn()).toBe(true);
    await sql("UPDATE slack_outbox SET slack_ts = '1.1'");
    expect(await readIn()).toBe(false);
  });
});

/** The task a turn of the topic opens once it read the thread's last one. */
async function opensTask(
  ended: Ended,
  tool: "read_thread" | "find_work" | null,
): Promise<SessionId> {
  const turnId = await nextTurn(ended.topicId);
  const runs = randomUUID();
  await keptReads(turnId, []);
  const text = "Have the other agent look into those.";
  await schema.createPostgresConversationTurnQueue(w.db, w.secretKey).enqueue(
    {
      turn_id: turnId,
      scope: {
        workspace_id: w.world.workspaceId,
        agent_id: w.world.agentId,
        conversation_id: dm,
        topic_id: ended.topicId,
      },
      model: "claude-haiku-4-5",
      provider: {
        kind: "anthropic",
        endpoint: "https://provider.invalid",
        auth: { kind: "egress_token", token: randomUUID() },
      },
      call: { max_tokens: 256 },
      input: { id: runs, text },
      fresh_input: { id: randomUUID(), text },
    } as never,
    {
      inputId: runs as never,
      attempt: 1,
      priorityClass: "called",
      requester: { kind: "user", id: w.person.userId },
      takeBy: new Date(Date.now() + 60_000),
    },
  );
  await w.runNext(
    {
      tool: "spawn_task",
      goal: REQUEST,
      done_when: "each is looked into",
      reason: "it needs a task",
    },
    async (held) => tool && read(ended, held, tool),
  );
  expect(await w.tasks().spawn(turnId)).toBe("opened");
  const opened = (
    await sql(
      `SELECT session_id FROM conversation_turn_sessions WHERE turn_id = $1`,
      turnId,
    )
  ).rows as { session_id: SessionId }[];
  const sessionId = opened[0]?.session_id;
  if (sessionId === undefined) throw new Error("no task was opened");
  return sessionId;
}

/** The task answered in the thread and is over. */
async function over(sessionId: SessionId) {
  await endLastTurn(w.db, sessionId, "completed", { result: ANSWER });
  await sql(
    `UPDATE session_links SET closed_at = now(), closed_reason = 'completed'
     WHERE session_id = $1`,
    sessionId,
  );
  await sql(
    "UPDATE sessions SET admission_state = 'closed' WHERE id = $1",
    sessionId,
  );
}

const work = () => ({
  agent_id: receiver,
  title: "The issues",
  request: REQUEST,
});
const handsOn = (sessionId: SessionId) =>
  callTool(w.db, h, sessionId, "hand_off_work", work());

/** The same answer, with the next message in a thread of its own. */
const elsewhere = async (ended: Ended): Promise<Ended> => ({
  ...ended,
  topicId: await topicAt(w.nextTs()),
});

describe("a task a DM's turn opens", () => {
  for (const tool of ["read_thread", "find_work"] as const) {
    test(`asks the person first when the turn read the answer by ${tool}`, async () => {
      const ended = await endedTask({ ownAccount: true });
      const task = await opensTask(await elsewhere(ended), tool);
      expect(await toolsOf(w.db, h, task)).toContain(CONFIRMED_HAND_OFF_TOOL);
      const refused = await handsOn(task);
      expect(refused).toMatchObject({ isError: true });
      expect(refused.text).toContain(CONFIRMED_HAND_OFF_TOOL);
      expect(await h.given()).toEqual([]);
    });
  }

  test("hands on at once when no turn read the answer, or it used nobody's own account", async () => {
    const unread = await elsewhere(await endedTask({ ownAccount: true }));
    expect(await handsOn(await opensTask(unread, null))).toMatchObject({
      isError: false,
    });
    const shared = await endedTask({ ownAccount: false });
    expect(await handsOn(await opensTask(shared, "read_thread"))).toMatchObject(
      { isError: false },
    );
  });

  test("asks in the thread it goes on in, whatever its turn read: what was said there comes with it", async () => {
    const ended = await endedTask({ ownAccount: true });
    expect(await handsOn(await opensTask(ended, null))).toMatchObject({
      isError: true,
    });
  });

  test("asks from its start, before its turn keeps which task it opened", async () => {
    const ended = await endedTask({ ownAccount: true });
    const task = await opensTask(ended, "find_work");
    await sql("DELETE FROM conversation_turn_sessions");
    expect(await handsOn(task)).toMatchObject({ isError: true });
  });

  test("asks when it was opened by one that had to ask, however far back", async () => {
    const ended = await endedTask({ ownAccount: true });
    const first = await opensTask(ended, "read_thread");
    // Only what the last task answered is read from here on.
    await sql("UPDATE conversation_turn_permits SET read_tools = '{}'");
    await sql("UPDATE conversation_turns SET sources = NULL");
    await sql(
      `UPDATE conversation_turn_permits SET read_tools = '{read_thread}'
       WHERE turn_id = (SELECT turn_id FROM conversation_turn_sessions
         WHERE session_id = $1)`,
      first,
    );
    await over(first);
    const topicId = await topicAt(w.nextTs());
    // The next task is opened in another thread, from the first one's post.
    await sql(
      `UPDATE slack_outbox SET session_id = $1 WHERE slack_ts = $2`,
      first,
      ended.answerTs,
    );
    const second = await opensTask({ ...ended, topicId }, "read_thread");
    expect(await handsOn(second)).toMatchObject({ isError: true });
    await over(second);
    const copied = await opensTask(
      { ...ended, topicId: await topicAt(w.nextTs()) },
      null,
    );
    expect(await handsOn(copied)).toMatchObject({ isError: false });
    await sql(
      "UPDATE sessions SET forked_from_session_id = $2 WHERE id = $1",
      copied,
      second,
    );
    expect(await handsOn(copied)).toMatchObject({ isError: true });
  });

  test("asks in the DM thread, and hands on once the person allows it", async () => {
    const ended = await endedTask({ ownAccount: true });
    const task = await opensTask(ended, "read_thread");
    const gateway = testWorkerGateway(w.db, testCatalog(), {
      authorization: createAuthorizationPolicy(),
      pending: schema.createPostgresWorkerPendingStore(w.db),
    });
    const { worker } = await claimLaunch(w.db, gateway, task);
    await sql(
      `UPDATE turns SET status = 'running', attempt_id = $2, started_at = now()
       WHERE session_id = $1`,
      task,
      worker.scope.attempt_id,
    );
    const requestId = `req_${randomUUID()}`;
    await gateway.registerPending(worker.principal, {
      ...worker.scope,
      turn_id: "1",
      request_id: requestId,
      input_hash: approvalInputHash(CONFIRMED_HAND_OFF_REQUEST_TOOL, work()),
      request: {
        kind: "permission",
        tool: CONFIRMED_HAND_OFF_REQUEST_TOOL,
        input: work(),
        remember_offer: [{ tool_name: CONFIRMED_HAND_OFF_REQUEST_TOOL }],
      },
      announce: {
        tool_use_id: `toolu_${requestId}`,
        tool: CONFIRMED_HAND_OFF_REQUEST_TOOL,
      },
    });
    // What the outbox makes a card of, whose link is the session's.
    expect(
      await schema.createPostgresSlackOutboxStore(w.db).unpromptedRequests(10),
    ).toMatchObject([
      {
        channelId: DM,
        threadTs: ended.threadTs,
        sessionId: task,
        requesterSlackUserId: w.person.slackUserId,
        prompt: { requestId },
      },
    ]);

    expect(await h.given()).toEqual([]);
    expect(
      await answerAs(w.db, asker(), task, {
        kind: "permission",
        request_id: requestId,
        decision: "allow",
      }),
    ).toBe("ok");
    expect(
      await callTool(w.db, h, task, CONFIRMED_HAND_OFF_TOOL, work()),
    ).toMatchObject({ isError: false });
    // The same agent is not asked about again in the task.
    expect(await handsOn(task)).toMatchObject({ isError: false });
  });
});
