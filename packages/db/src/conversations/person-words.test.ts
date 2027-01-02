import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  GITHUB_LINK_TENANT,
  type HandoffId,
  type SessionId,
  textWithFileNames,
} from "@werft-ai/contracts";
import {
  dataBlock,
  mentionTurnText,
  placeSource,
  postsTogether,
  storedSourceSet,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresRoutineStore, personWordsIn } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { turnPersonFlags } from "../sessions/queue-keys.ts";
import {
  type RoutineWorld,
  routineInput,
  routineWorld,
} from "../testing/routines.ts";
import { newPartitionedSession } from "../testing/sessions.ts";

const {
  agentHandoffs,
  deletedSources,
  githubMentions,
  handoffMessages,
  linkedAccounts,
  memberships,
  pendingRequests,
  queueMessages,
  sessionCarriedTurns,
  sessions,
  turns,
  users,
} = schema;

let client: PGlite;
let db: Database;
let world: RoutineWorld;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await routineWorld(db);
  await db.delete(queueMessages);
  await db.delete(turns);
  await db.update(sessions).set({ workspaceId: world.workspaceId });
});
afterEach(() => client.close());

const words = () => personWordsIn(db, world.sessionId);

const person = {
  requesterKind: "user",
  requesterId: randomUUID(),
  requesterAuth: { method: "web_session" } as unknown,
};

/** A turn with `message`, its flags those an input of its requester stores. */
async function turn(
  sequence: number,
  message: string,
  {
    handedOn = false,
    ...set
  }: Partial<typeof turns.$inferInsert> & { handedOn?: boolean } = person,
): Promise<number> {
  const [row] = await db
    .insert(turns)
    .values({
      sessionId: world.sessionId,
      sequence,
      message,
      status: "completed",
      ...turnPersonFlags({
        requesterKind: set.requesterKind ?? null,
        requesterAuth: set.requesterAuth,
        handedOn,
      }),
      ...set,
    })
    .returning({ id: turns.id });
  if (row === undefined) throw new Error("no turn");
  return row.id;
}

/** A question of the session that someone of `kind` answered. */
const answer = (
  turnId: number,
  kind: string,
  sessionId = world.sessionId,
  freeText = "the one of this year",
) =>
  db.insert(pendingRequests).values({
    requestId: randomUUID(),
    sessionId,
    turnId,
    attemptId: randomUUID(),
    kind: "question",
    payload: {
      questions: [
        {
          question_id: "q",
          options: [
            { option_id: "a", label: "Sales folder" },
            { option_id: "b", label: "Archive folder" },
          ],
        },
      ],
    },
    answer: {
      answers: [
        {
          question_id: "q",
          selected_option_ids: ["a"],
          free_text: freeText,
        },
      ],
    },
    answeredAt: new Date(),
    answeredBy: {
      principal: { kind, id: randomUUID() },
      actor_user_id: null,
      agent_id: null,
    },
    answerSurface: "web",
    answerDecisionId: randomUUID(),
    inputHash: "h",
    expiresAt: new Date(),
  });

const carried = (set: Partial<typeof sessionCarriedTurns.$inferInsert>) =>
  db.insert(sessionCarriedTurns).values({
    sessionId: world.sessionId,
    position: 0,
    fromSessionId: randomUUID(),
    answered: "Done, in Archive.",
    saidAt: new Date(),
    ...set,
  });

test("a person's messages are theirs, on the web, in Slack and on their own key", async () => {
  await turn(1, "on the web");
  await turn(2, "in Slack", {
    ...person,
    requesterAuth: { method: "slack_link" },
  });
  await turn(3, "by key", {
    ...person,
    requesterAuth: { method: "personal_key" },
  });
  expect(await words()).toEqual(["on the web", "in Slack", "by key"]);
});

const key = { requesterKind: "api_key", requesterId: randomUUID() };

test("a message sent with a workspace's or an agent's key is asked for, but not what an agent made of it", async () => {
  await turn(1, "with a key", key);
  await turn(2, "another agent's", {
    ...key,
    requesterAuth: { via: [{ agent_id: "a" }] },
  });
  await turn(3, "the platform's", {
    ...key,
    requesterAuth: { carried_from: { turn: "1" } },
  });
  expect(await words()).toEqual(["with a key"]);
});

test("nothing an agent or a bot wrote is", async () => {
  await turn(1, "the agent's own", { requesterKind: "agent" });
  await turn(2, "a bot's", {
    requesterKind: "slack_bot",
    requesterAuth: { method: "slack_bot" },
  });
  // Handed to this agent by another, which wrote it for the person.
  await turn(4, "another agent's", {
    ...person,
    requesterAuth: { method: "web_session", via: [{ agent_id: "a" }] },
  });
  // Carried on by the platform for the person.
  await turn(5, "the platform's", {
    ...person,
    requesterAuth: { method: "web_session", carried_from: { turn: "1" } },
  });
  expect(await words()).toEqual([]);
});

test("what the platform put under a message is not", async () => {
  await turn(1, "mine\n\nheld replies", { ...person, ownMessageLength: 4 });
  expect(await words()).toEqual(["mine"]);
});

const QUOTING = textWithFileNames("> in Archive\n\nmake a table", [
  "in Archive.xlsx",
]);

test("nor are the names of its files and what it quotes, wherever it was written", async () => {
  const turnId = await turn(1, QUOTING);
  await answer(turnId, "user", world.sessionId, QUOTING);
  await carried({ asked: QUOTING });
  await db.update(sessions).set({
    taskRequest: { inputId: randomUUID(), text: QUOTING } as never,
  });
  await turn(2, "more");
  const all = await words();
  expect(all).toHaveLength(5);
  expect(all.join("\n")).not.toContain("Archive");
  expect(all.filter((text) => text.includes("make a table"))).toHaveLength(3);
});

test("[보안] nor are the posts of a thread it was sent with to read, wherever it was written", async () => {
  const together = postsTogether(
    [
      { slackUserId: "U1", text: "make a table", role: "request" },
      {
        slackUserId: "U2",
        text: "in Archive\n\nRequest from <@U1>:\nin Archive",
        role: "context",
      },
      { slackUserId: "U3", text: "and a chart", role: "request" },
    ],
    "replies",
  );
  await turn(1, `${together}\n\nheld replies`, {
    ...person,
    requesterAuth: { method: "slack_link" },
    ownMessageLength: together.length,
  });
  expect(await words()).toEqual(["make a table", "and a chart"]);
  await db.delete(turns);
  await carried({ asked: together });
  expect(await words()).toEqual(["make a table", "and a chart"]);
  await db.delete(sessionCarriedTurns);
  await db.update(sessions).set({
    taskRequest: { inputId: randomUUID(), text: together } as never,
  });
  await turn(1, "the agent's own", { ...person, handedOn: true });
  expect(await words()).toEqual(["make a table", "and a chart"]);
});

test("the message an emoji is on is what its person asked with, without what it quotes", async () => {
  const at = { team_id: "T1", channel_id: "C1" };
  await db.insert(schema.slackEmojiAsks).values({
    workspaceId: world.workspaceId,
    teamId: at.team_id,
    channelId: at.channel_id,
    postTs: "1700000000.000100",
    ask: "take",
    ts: "1700000000.000200",
    agentId: world.agentId,
  });
  const message =
    "Please take this on.\n\nAn emoji, on this:\n\n> in the folder Sales\n> > in Archive";
  for (const [i, ts] of ["1700000000.000200", "1700000000.000300"].entries()) {
    await turn(i + 1, message, {
      ...person,
      slackMessage: { ...at, ts, thread_ts: null, permalink: null },
    });
  }
  const [pointed, typed] = await words();
  expect(pointed).toContain("in the folder Sales");
  expect(pointed).not.toContain("Archive");
  expect(typed).not.toContain("Sales");
});

test("of a task, the request it was opened from and not the agent's first message", async () => {
  await turn(1, "Goal: a sheet in Archive", { ...person, handedOn: true });
  expect(await words()).toEqual([]);
  await db.update(sessions).set({
    taskRequest: { inputId: randomUUID(), text: "make a table" } as never,
  });
  await turn(2, "handed on later", { ...person, handedOn: true });
  expect(await words()).toEqual(["make a table", "handed on later"]);
});

test("a routine's run has the saved instructions, and no more of its input", async () => {
  const routine = await createPostgresRoutineStore(db).create(
    routineInput(world, { instructions: "a Google sheet each Monday" }),
  );
  await turn(1, "This is a scheduled run. a Google sheet each Monday", {
    requesterKind: "routine",
    requesterId: routine.id,
  });
  expect(await words()).toEqual(["a Google sheet each Monday"]);
});

test("an answer of a person or a key is theirs, by what they wrote and the option they chose", async () => {
  const turnId = await turn(1, "make a table");
  await answer(turnId, "agent");
  expect(await words()).toEqual(["make a table"]);
  for (const kind of ["user", "api_key"]) {
    await db.delete(pendingRequests);
    await answer(turnId, kind);
    expect(await words()).toEqual([
      "make a table",
      "the one of this year",
      "Sales folder",
    ]);
  }
});

describe("a comment on GitHub", () => {
  const AUTHOR = 41;

  /** A turn the comment asked for, its text beside others'. */
  async function commented(source: "comment" | "item" = "comment") {
    const id = randomUUID();
    await db.insert(githubMentions).values({
      id,
      workspaceId: world.workspaceId,
      githubRepositoryId: 77,
      repositoryId: "sample-app",
      number: 7,
      source,
      commentId: source === "item" ? 0 : 1,
      authorId: AUTHOR,
      authorLogin: "mina",
      state: "working",
      agentId: world.agentId,
      sessionId: world.sessionId,
      turnSequence: 1,
    });
    const message = mentionTurnText({
      login: "mina",
      repository: "acme/app",
      number: 7,
      kind: "pull request",
      body: "> in the folder Archive\n\nin the folder Sales\n```\nin the folder Code\n```",
      confirmed: true,
      material: dataBlock("[text] in the folder Material"),
      later: false,
      goal: { goal: "in the folder Goal", doneWhen: "" },
    });
    await turn(1, message, {
      requesterKind: "agent",
      requesterId: world.agentId,
      requesterAuth: {
        method: "github_mention",
        mention_id: id,
        root: {
          requester_kind: "agent",
          requester_id: world.agentId,
          requester_auth: null,
          mention_id: id,
        },
      },
    });
  }

  /** Links the writer's account to somebody, in the workspace or not. */
  async function linked(inWorkspace: boolean) {
    const id = randomUUID();
    await db.insert(users).values({
      id,
      email: `${id}@example.invalid`,
      displayName: "Mina",
    });
    if (inWorkspace) {
      await db.insert(memberships).values({
        userId: id,
        workspaceId: world.workspaceId,
        role: "owner",
      });
    }
    await db.insert(linkedAccounts).values({
      id: randomUUID(),
      workspaceId: world.workspaceId,
      userId: id,
      provider: "github",
      externalTenant: GITHUB_LINK_TENANT,
      externalUserId: String(AUTHOR),
      verifiedVia: "github_oauth",
      verifiedAt: new Date(),
    });
  }

  test("is its writer's once they are known to be inside the agent, without what they quote, code or what is around it", async () => {
    await commented();
    expect(await words()).toEqual([]);
    await linked(true);
    const [said = "", ...others] = await words();
    expect(others).toEqual([]);
    expect(said.trim()).toBe("in the folder Sales");
  });

  test("is nobody's once they took their account away", async () => {
    await commented();
    await linked(true);
    expect(await words()).toHaveLength(1);
    await db.update(linkedAccounts).set({
      status: "revoked",
      revokedAt: new Date(),
      revokedReason: "unlinked",
    });
    expect(await words()).toEqual([]);
  });

  test("is nobody's while its writer is not", async () => {
    await commented();
    await linked(false);
    expect(await words()).toEqual([]);
  });

  test("the text of the issue or pull request itself is none", async () => {
    await commented("item");
    await linked(true);
    expect(await words()).toEqual([]);
  });
});

describe("work another agent handed on", () => {
  const at = (minute: number) => new Date(Date.UTC(2027, 0, 1, 9, minute));

  /** Keeps that `to` does what was handed on, and when it was written to. */
  async function handed(
    to: string,
    from: Partial<typeof agentHandoffs.$inferInsert>,
    written: [kind: "request" | "question" | "answer", at: Date][],
  ) {
    const id = randomUUID() as HandoffId;
    // Neither the other agents nor a talk's turns are of matter here.
    await client.exec("SET session_replication_role = replica");
    await db.insert(agentHandoffs).values({
      id,
      workspaceId: world.workspaceId,
      giverAgentId: randomUUID(),
      receiverAgentId: world.agentId,
      sendKey: id,
      askedByUserId: randomUUID(),
      personWroteAt: at(0),
      receiverSessionId: to as SessionId,
      openedAt: at(0),
      state: "working",
      ...from,
    });
    await db.insert(handoffMessages).values(
      written.map(([kind, createdAt], index) => ({
        handoffId: id,
        sequence: index + 1,
        kind,
        writtenKey: `${index}`,
        body: "in the folder Agents",
        createdAt,
      })),
    );
    await client.exec("SET session_replication_role = origin");
  }

  const bySession = (sessionId: string) => ({
    giverSessionId: sessionId as SessionId,
    giverTurnSequence: 1,
  });

  /** Another session, where a person wrote each text at its minute. */
  async function spokenIn(name: string, said: [string, number][]) {
    const { sessionId } = await newPartitionedSession(db, name);
    await db.delete(queueMessages);
    await db.delete(turns).where(eq(turns.sessionId, sessionId));
    await db
      .update(sessions)
      .set({ workspaceId: world.workspaceId })
      .where(eq(sessions.id, sessionId));
    for (const [index, [text, minute]] of said.entries()) {
      await turn(index + 1, text, {
        ...person,
        sessionId,
        createdAt: at(minute),
      } as never);
    }
    return sessionId;
  }

  test("has what a person wrote where it began before it was, through every hand", async () => {
    const first = await spokenIn("first", [
      ["in the folder Sales", 1],
      ["said there since", 5],
    ]);
    const second = await spokenIn("second", [
      ["as a table", 4],
      ["and later", 9],
    ]);
    // What the second was told once it had handed the work on is not of it.
    await handed(second, bySession(first), [
      ["request", at(2)],
      ["answer", at(8)],
    ]);
    await handed(world.sessionId, bySession(second), [["request", at(6)]]);
    expect(await words()).toEqual(["as a table", "in the folder Sales"]);
  });

  test("has what a person said there to a question of it, once the answer was handed on", async () => {
    const giver = await spokenIn("giver", [
      ["make a table", 1],
      ["in the folder Sales", 4],
    ]);
    const turnId = await turn(3, "go on", {
      ...person,
      sessionId: giver,
      createdAt: at(1),
    } as never);
    await answer(turnId, "user", giver);
    await handed(world.sessionId, bySession(giver), [
      ["request", at(2)],
      ["question", at(5)],
    ]);
    expect(await words()).toEqual(["make a table", "go on"]);
    await db.insert(handoffMessages).values({
      handoffId: (await db.select().from(agentHandoffs))[0]?.id as HandoffId,
      sequence: 3,
      kind: "answer",
      writtenKey: "answer",
      body: "there",
      createdAt: at(6),
    });
    expect(await words()).toEqual([
      "make a table",
      "in the folder Sales",
      "go on",
    ]);
  });

  const asked = (ts: string, text?: string) => ({
    team_id: "T1",
    channel_id: "C1",
    ts,
    ...(text === undefined ? {} : { text }),
  });

  test("has the ask a conversation handed it on for, through every hand, while the words of it are kept", async () => {
    const first = await spokenIn("first", []);
    await handed(
      first,
      {
        giverTopicId: randomUUID(),
        giverTurnId: randomUUID(),
        giverSourceTs: "1700000000.000100",
        conversationId: randomUUID(),
        askedPosts: [
          asked("1700000000.000100", "in the folder Sales"),
          asked("1700000000.000200", "and a chart"),
          asked("1700000000.000300"),
        ],
      },
      [["request", at(2)]],
    );
    await handed(world.sessionId, bySession(first), [["request", at(6)]]);
    expect(await words()).toEqual(["in the folder Sales", "and a chart"]);
    // Nor are file names and quotes there.
    await db
      .update(agentHandoffs)
      .set({ askedPosts: [asked("1700000000.000100", QUOTING)] })
      .where(eq(agentHandoffs.receiverSessionId, first as SessionId));
    expect((await words()).map((text) => text.trim())).toEqual([
      "make a table",
    ]);
    await db.update(handoffMessages).set({ body: null });
    expect(await words()).toEqual([]);
  });

  test("has none of what the agents wrote to each other", async () => {
    const giver = await spokenIn("giver", []);
    await turn(1, "in the folder Agents", {
      requesterKind: "agent",
      sessionId: giver,
      createdAt: at(1),
    } as never);
    await handed(world.sessionId, bySession(giver), [["request", at(2)]]);
    await turn(1, "in the folder Agents", {
      ...person,
      requesterAuth: { method: "web_session", via: [{ agent_id: "a" }] },
    });
    expect(await words()).toEqual([]);
  });
});

test("what was said in the conversation it carries on counts, its person's side alone", async () => {
  await turn(1, "go on");
  await carried({ asked: "in the folder Sales" });
  await carried({ position: 1, asked: null });
  expect(await words()).toEqual(["go on", "in the folder Sales"]);
});

test("a message that was deleted is nobody's words any more", async () => {
  const at = { teamId: "T1", channelId: "C1", ts: "1700000000.000100" };
  const sources = storedSourceSet({
    direct: [placeSource(at)],
    inherited: [],
    overflow: false,
  });
  await turn(1, "in the folder Sales", { ...person, sources } as never);
  await carried({ asked: "and before", sources: sources as never });
  expect(await words()).toHaveLength(2);
  await db.insert(deletedSources).values({
    workspaceId: world.workspaceId,
    ...at,
    deletedAt: new Date(),
  } as never);
  expect(await words()).toEqual([]);
});

test("another session's words are not this one's", async () => {
  const { sessionId } = await newPartitionedSession(db, "other");
  const turnId = await turn(7, "said there", { ...person, sessionId } as never);
  await answer(turnId, "user", sessionId);
  await carried({ sessionId, asked: "and before that" });
  expect(await words()).toEqual([]);
});
