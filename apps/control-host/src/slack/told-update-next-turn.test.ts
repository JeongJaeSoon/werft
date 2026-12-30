// A channel's thread: a turn that goes on from an answer made of a package
// update closed to guests closes to them what it starts and hands on.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import * as schema from "@werft-ai/db";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { receiverSessionOf } from "../testing/handoffs.ts";
import {
  type ThreadHandoffs,
  threadHandoffs,
} from "../testing/thread-handoffs.ts";
import {
  SPAWN,
  type WokenTurnWorld,
  wokenTurnWorld,
} from "../testing/woken-turns.ts";

let w: WokenTurnWorld;
let h: ThreadHandoffs;
beforeEach(async () => {
  w = await wokenTurnWorld(await migratedPGlite());
  h = await threadHandoffs(w);
}, 60_000);
afterEach(() => w.client.close());

const WORDS = "acme/app still holds lib 2.3.0, high.";

/** A thread whose first turn was told of a closed session and answered. */
async function answeredFrom(update: boolean) {
  const workId = randomUUID();
  await w.client.query(
    `INSERT INTO sessions (id, workspace_id, owner_id, repository_mode,
       closed_to_guests, told_channel_ids)
     VALUES ($1, $2::uuid, $2::uuid::text, 'none', true, '{}')`,
    [workId, w.world.workspaceId],
  );
  if (update) {
    await w.db.insert(schema.catalogRepositories).values({
      id: "app",
      owner: "acme",
      name: "app",
      url: "https://example.invalid/acme/app.git",
      branch: "main",
      authKind: "none",
      source: "console",
    });
    await w.db
      .insert(schema.packageUpdateSessions)
      .values({ sessionId: workId, repositoryId: "app" });
  }
  const thread = await w.newThread();
  const { turnId } = await w.askedTurn(thread.topicId);
  expect(
    await schema
      .createPostgresWorkReadStore(w.db)
      .keepForTurn(turnId, [
        { id: workId, channels: [], sources: [], staysPrivate: false },
      ]),
  ).toBe(true);
  await w.client.query(
    `UPDATE conversation_turns SET state = 'decided', decision = 'reply',
       answer_text = $2, ended_at = now() WHERE id = $1`,
    [turnId, WORDS],
  );
  return thread;
}

const closedToGuests = async (sessionId: string) => {
  const [session] = await w.db
    .select({ closed: schema.sessions.closedToGuests })
    .from(schema.sessions)
    .where(eq(schema.sessions.id, sessionId));
  return session?.closed;
};

describe.each([
  ["a package update", true],
  ["other work", false],
])("[보안] in a thread that was told of %s", (_, update) => {
  test("a task the next turn starts", async () => {
    const { topicId } = await answeredFrom(update);
    const { turnId } = await w.askedTurn(topicId);
    // Queued as a mention is, with the release it runs on.
    await w.client.query(
      `UPDATE conversation_turns t SET release_id = a.active_release_id
       FROM agents a WHERE a.id = t.agent_id AND t.id = $1`,
      [turnId],
    );
    const [inputId, text] = [randomUUID(), "open an issue for that"];
    await schema.createPostgresConversationTurnQueue(w.db, w.secretKey).enqueue(
      {
        turn_id: turnId,
        scope: {
          workspace_id: w.world.workspaceId,
          agent_id: w.world.agentId,
          conversation_id: w.world.conversationId,
          topic_id: topicId,
        },
        model: "claude-haiku-4-5",
        provider: {
          kind: "anthropic",
          endpoint: "https://provider.invalid",
          auth: { kind: "egress_token", token: randomUUID() },
        },
        call: { max_tokens: 256 },
        input: { id: inputId, text },
        fresh_input: { id: randomUUID(), text },
      } as never,
      {
        inputId: inputId as never,
        attempt: 1,
        priorityClass: "called",
        requester: { kind: "user", id: w.person.userId },
        takeBy: new Date(Date.now() + 60_000),
      },
    );
    await h.within(turnId, () =>
      w.runNext({ ...SPAWN, goal: `Open an issue: ${WORDS}` } as never),
    );
    expect(await w.tasks().spawn(turnId)).toBe("opened");
    const [made] = await w.db
      .select({ id: schema.conversationTurnSessions.sessionId })
      .from(schema.conversationTurnSessions)
      .where(eq(schema.conversationTurnSessions.turnId, turnId));
    expect(await closedToGuests(made?.id ?? "")).toBe(update);
  });

  test("work the next turn hands on", async () => {
    const { topicId } = await answeredFrom(update);
    const receiver = await h.receiver();
    const { turnId } = await w.askedTurn(topicId);
    await h.within(turnId, async (held) =>
      expect(
        await h.handOff(held, receiver, { request: `Fix this: ${WORDS}` }),
      ).toMatchObject({ isError: false }),
    );
    await w.answered(turnId);
    await h.apiPass();
    const [handoff] = await h.given();
    if (handoff === undefined) throw new Error("nothing handed on");
    expect(
      await closedToGuests(await receiverSessionOf(w.db, handoff.id)),
    ).toBe(update);
  });
});
