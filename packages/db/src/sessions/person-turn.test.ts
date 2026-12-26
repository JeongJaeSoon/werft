import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  conversationTurnIdSchema,
  type WebSessionId,
} from "@werft-ai/contracts";
import { type Caller, callerFor, providerCallGrade } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { providerCallGradeOf } from "../conversations/provider-call-grade.ts";
import { askProviderLineFor } from "../conversations/provider-line-ask.ts";
import { createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork } from "../index.ts";
import { keepProviderThrottle } from "../limits/provider-throttles.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { apiKeys, providerCallLine, turns } from "../schema.ts";
import { slackSessionInputParticipation } from "../surface/session-input-participation.ts";
import {
  type SlackAcceptanceStage,
  slackAcceptanceStage,
  slackReply,
  slackStart,
  slackTask,
} from "../testing/slack-acceptance.ts";
import { fixtureRelease } from "../testing/spec-pins.ts";
import { personTurn, turnPersonFlags } from "./queue-keys.ts";
import { sessionCallTargetOf } from "./session-connection.ts";

// Whether a person sent a turn's input themselves, as each entrance writes
// it: such a turn waits in line as short work however long its session ran.

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterEach(async () => {
  await client.close();
});

const uow = () =>
  createPostgresSessionUnitOfWork(db, slackSessionInputParticipation);
const LEGACY_OWNER = "00000000-0000-4000-8000-00000000000a";

async function personFlags(sessionId: string) {
  return db
    .select({ sent: turns.sentByPerson, from: turns.fromPersonMessage })
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(asc(turns.sequence));
}

async function sentByPerson(sessionId: string) {
  return (await personFlags(sessionId)).map((row) => row.sent);
}

async function fromPersonMessage(sessionId: string) {
  return (await personFlags(sessionId)).map((row) => row.from);
}

/** The grade of a model call the session's last turn makes as it runs. */
async function lastTurnCallGrade(sessionId: string) {
  const attemptId = await lastTurnRunning(sessionId);
  return providerCallGradeOf(db, { sessionId, attemptId });
}

/** The session's last turn as an attempt runs it; that attempt's id. */
async function lastTurnRunning(sessionId: string) {
  const attemptId = randomUUID();
  const [last] = await db
    .select({ sequence: turns.sequence })
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(desc(turns.sequence))
    .limit(1);
  await db
    .update(turns)
    .set({ status: "running", attemptId, startedAt: new Date() })
    .where(
      and(
        eq(turns.sessionId, sessionId),
        eq(turns.sequence, last?.sequence ?? 0),
      ),
    );
  return attemptId;
}

async function started(
  input: Parameters<ReturnType<typeof uow>["acceptInputAtomic"]>[0],
) {
  const made = await uow().acceptInputAtomic(input);
  if (made.outcome !== "accepted") throw new Error(made.outcome);
  return made.response.session_id;
}

const fromConsole = (s: SlackAcceptanceStage): Caller =>
  callerFor(
    {
      kind: "user",
      id: s.userId,
      workspace_id: s.workspaceId,
      role: "member",
      scopes: ["sessions:read", "sessions:write"],
    },
    { kind: "web" },
    randomUUID(),
    undefined,
    randomUUID() as WebSessionId,
  );

async function key(
  workspaceId: string | null,
  kind: "personal" | "agent" | "operator",
  by: { userId?: string; agentId?: string },
) {
  const id = randomUUID();
  await db.insert(apiKeys).values({
    id,
    keyHash: Buffer.from(randomUUID()),
    ownerId: workspaceId ?? LEGACY_OWNER,
    workspaceId,
    kind,
    scopes: ["sessions:read", "sessions:write"],
    createdByUserId: by.userId ?? null,
    agentId: by.agentId ?? null,
  });
  return callerFor(
    {
      kind: "api_key",
      id,
      owner_id: workspaceId ?? LEGACY_OWNER,
      workspace_id: workspaceId,
      scopes: ["sessions:read", "sessions:write"],
    },
    { kind: "api" },
    randomUUID(),
    { creatorId: by.userId ?? null, agentId: by.agentId ?? null, kind },
  );
}

const apiStart = (s: SlackAcceptanceStage, caller: Caller) => {
  const { origin: _o, parentConversationId: _p, ...plain } = slackStart(s);
  return {
    ...plain,
    principal: caller,
    callerSubject: caller.subject,
    channel: "api" as const,
  };
};

describe("whether a person sent the turn, as each entrance writes it", () => {
  test("a Slack mention and a reply in its thread are a person's", async () => {
    const s = await slackAcceptanceStage(db);
    const sessionId = await started(slackStart(s));
    expect(
      (await uow().appendInputAtomic(slackReply(s, sessionId))).outcome,
    ).toBe("accepted");
    expect(await sentByPerson(sessionId)).toEqual([true, true]);
    expect(await fromPersonMessage(sessionId)).toEqual([false, false]);
    expect(await lastTurnCallGrade(sessionId)).toBe("first");
  });

  test("a web message is a person's", async () => {
    const s = await slackAcceptanceStage(db);
    const by = fromConsole(s);
    const sessionId = await started({ ...apiStart(s, by), channel: "web" });
    const { origin: _o, ...reply } = slackReply(s, sessionId);
    const appended = await uow().appendInputAtomic({
      ...reply,
      principal: by,
      callerSubject: by.subject,
      channel: "web",
    });
    expect(appended.outcome).toBe("accepted");
    expect(await sentByPerson(sessionId)).toEqual([true, true]);
  });

  test("a personal key's input is a person's", async () => {
    const s = await slackAcceptanceStage(db);
    const personal = await key(s.workspaceId, "personal", { userId: s.userId });
    const sessionId = await started(apiStart(s, personal));
    expect(await sentByPerson(sessionId)).toEqual([true]);
  });

  test("an agent key's input is no person's", async () => {
    const s = await slackAcceptanceStage(db);
    const agentKey = await key(s.workspaceId, "agent", { agentId: s.agentId });
    const sessionId = await started(apiStart(s, agentKey));
    expect(await sentByPerson(sessionId)).toEqual([false]);
  });

  test("an operator key's input is no person's", async () => {
    const s = await slackAcceptanceStage(db);
    const operator = await key(null, "operator", {});
    const sessionId = await started({
      ...apiStart(s, operator),
      agentReleaseId: await fixtureRelease(db),
    });
    expect(await sentByPerson(sessionId)).toEqual([false]);
  });

  test("a task a Slack conversation opened is no person's", async () => {
    const s = await slackAcceptanceStage(db);
    const sessionId = await started(slackStart(s, { task: slackTask() }));
    expect(await sentByPerson(sessionId)).toEqual([false]);
  });

  test("a task turn a person's mention handed on makes first-grade model calls", async () => {
    const s = await slackAcceptanceStage(db);
    const sessionId = await started(slackStart(s, { task: slackTask() }));
    expect(await fromPersonMessage(sessionId)).toEqual([true]);
    expect(await lastTurnCallGrade(sessionId)).toBe("first");
  });

  test("a task turn the agent opened itself makes second-grade model calls, read by its own attempt only", async () => {
    const s = await slackAcceptanceStage(db);
    const agentKey = await key(s.workspaceId, "agent", { agentId: s.agentId });
    const sessionId = await started(apiStart(s, agentKey));
    expect(await personFlags(sessionId)).toEqual([
      { sent: false, from: false },
    ]);
    expect(await lastTurnCallGrade(sessionId)).toBe("second");
    expect(
      await providerCallGradeOf(db, { sessionId, attemptId: randomUUID() }),
    ).toBe("first");
  });

  test("an input a conversation turn hands on is no person's, a reply beside it is", async () => {
    const s = await slackAcceptanceStage(db);
    const sessionId = await started(slackStart(s));
    const turnId = randomUUID();
    const handed = await uow().appendInputAtomic(
      slackReply(s, sessionId, {
        idempotencyKey: `conversation_route:${turnId}`,
        conversationTurnId: conversationTurnIdSchema.parse(turnId),
      }),
    );
    expect(handed.outcome).toBe("accepted");
    expect(await sentByPerson(sessionId)).toEqual([true, false]);
    expect(await fromPersonMessage(sessionId)).toEqual([false, true]);
    expect(await lastTurnCallGrade(sessionId)).toBe("first");
  });

  test("a task turn's model calls stand in the provider's line as one row of its turn, in the turn's grade", async () => {
    const s = await slackAcceptanceStage(db);
    const person = await started(slackStart(s));
    const agentKey = await key(s.workspaceId, "agent", { agentId: s.agentId });
    const own = await started(apiStart(s, agentKey));
    const target = await sessionCallTargetOf(db, person);
    await keepProviderThrottle(db, {
      connectionId: target?.connectionId as string,
      model: target?.model as string,
      retryAfterSeconds: 30,
    });
    const asks = {
      sessionId: person,
      attemptId: await lastTurnRunning(person),
    };
    // The engine's call, and the same call sent again as a new exchange.
    for (let sent = 0; sent < 2; sent += 1) {
      expect(await askProviderLineFor(db, asks, randomUUID())).toMatchObject({
        go: false,
        grade: "first",
      });
    }
    expect(
      await askProviderLineFor(
        db,
        { sessionId: own, attemptId: await lastTurnRunning(own) },
        randomUUID(),
      ),
    ).toMatchObject({ go: false, grade: "second" });
    const [personTurnRow] = await db
      .select({ id: turns.id })
      .from(turns)
      .where(eq(turns.sessionId, person));
    const line = await db
      .select({ key: providerCallLine.lineKey, grade: providerCallLine.grade })
      .from(providerCallLine)
      .orderBy(asc(providerCallLine.grade));
    expect(line).toHaveLength(2);
    expect(line[0]).toEqual({
      key: `turn:${personTurnRow?.id}`,
      grade: "first",
    });
    expect(line[1]?.grade).toBe("second");
  });

  test("a session call between its attempt's turns stands second in the provider's line; before the attempt ended a turn, or in a person's turn, first", async () => {
    const s = await slackAcceptanceStage(db);
    const sessionId = await started(slackStart(s));
    expect(
      (await uow().appendInputAtomic(slackReply(s, sessionId))).outcome,
    ).toBe("accepted");
    const target = await sessionCallTargetOf(db, sessionId);
    await keepProviderThrottle(db, {
      connectionId: target?.connectionId as string,
      model: target?.model as string,
      retryAfterSeconds: 30,
    });
    const ran = randomUUID();
    const asks = (attemptId: string) =>
      askProviderLineFor(db, { sessionId, attemptId }, randomUUID());
    const turnIs = (
      sequence: number,
      set: Partial<typeof turns.$inferInsert>,
    ) =>
      db
        .update(turns)
        .set(set)
        .where(
          and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)),
        );

    await turnIs(1, {
      status: "running",
      attemptId: ran,
      startedAt: new Date(),
    });
    expect(await asks(ran)).toMatchObject({ go: false, grade: "first" });

    await turnIs(1, { status: "completed", endedAt: new Date() });
    expect(await asks(ran)).toMatchObject({ go: false, grade: "second" });
    expect(await asks(randomUUID())).toMatchObject({
      go: false,
      grade: "first",
    });

    // A turn the attempt ran that waits on its input has not ended.
    const waits = randomUUID();
    await turnIs(2, {
      status: "needs_input",
      attemptId: waits,
      startedAt: new Date(),
    });
    expect(await asks(waits)).toMatchObject({ go: false, grade: "first" });

    const [between] = await db
      .select({ grade: providerCallLine.grade })
      .from(providerCallLine)
      .where(eq(providerCallLine.lineKey, `attempt:${ran}`));
    expect(between).toEqual({ grade: "second" });
  });

  test("a task turn's row in the provider's line is under its turn's slot owner: a person's turn the person's, the agent's own the agent's, and an attempt running no turn no one's", async () => {
    const s = await slackAcceptanceStage(db);
    const person = await started(slackStart(s));
    const agentKey = await key(s.workspaceId, "agent", { agentId: s.agentId });
    const own = await started(apiStart(s, agentKey));
    const target = await sessionCallTargetOf(db, person);
    await keepProviderThrottle(db, {
      connectionId: target?.connectionId as string,
      model: target?.model as string,
      retryAfterSeconds: 30,
    });
    const idle = randomUUID();
    for (const asks of [
      { sessionId: person, attemptId: await lastTurnRunning(person) },
      { sessionId: own, attemptId: await lastTurnRunning(own) },
      { sessionId: own, attemptId: idle },
    ]) {
      expect((await askProviderLineFor(db, asks, randomUUID())).go).toBe(false);
    }
    const owners = Object.fromEntries(
      (
        await db
          .select({
            key: providerCallLine.lineKey,
            owner: providerCallLine.ownerKey,
          })
          .from(providerCallLine)
      ).map((row) => [row.key, row.owner]),
    );
    const turnOf = async (sessionId: string) =>
      (
        await db
          .select({ id: turns.id, owner: turns.queueOwner })
          .from(turns)
          .where(eq(turns.sessionId, sessionId))
      )[0];
    const personTurnRow = await turnOf(person);
    const ownTurnRow = await turnOf(own);
    expect(personTurnRow?.owner as string | undefined).toBe(`user:${s.userId}`);
    expect(ownTurnRow?.owner as string | undefined).toBe(`agent:${s.agentId}`);
    expect(owners).toEqual({
      [`turn:${personTurnRow?.id}`]: `user:${s.userId}`,
      [`turn:${ownTurnRow?.id}`]: `agent:${s.agentId}`,
      [`attempt:${idle}`]: null,
    });
  });
});

describe("whether a requester is a person who sent the input", () => {
  test("a person on the web, on their own key or on Slack", () => {
    for (const method of ["web_session", "personal_key", "slack_link"]) {
      expect(
        personTurn({ requesterKind: "user", requesterAuth: { method } }),
      ).toBe(true);
    }
  });

  test("not a Slack bot, a service or agent key, an agent, or no credential", () => {
    expect(
      personTurn({
        requesterKind: "slack_bot",
        requesterAuth: { method: "slack_bot" },
      }),
    ).toBe(false);
    expect(
      personTurn({
        requesterKind: "api_key",
        requesterAuth: { method: "service_key" },
      }),
    ).toBe(false);
    expect(
      personTurn({
        requesterKind: "api_key",
        requesterAuth: { method: "agent_key" },
      }),
    ).toBe(false);
    expect(
      personTurn({
        requesterKind: "agent",
        requesterAuth: { method: "push_decision" },
      }),
    ).toBe(false);
    expect(personTurn({ requesterKind: "user", requesterAuth: null })).toBe(
      false,
    );
  });

  test("not a routine's run, whose model calls are second-grade", () => {
    for (const requesterAuth of [null, { method: "routine" }]) {
      const flags = turnPersonFlags({
        requesterKind: "routine",
        requesterAuth,
        handedOn: false,
      });
      expect(flags).toEqual({ sentByPerson: false, fromPersonMessage: false });
      expect(
        providerCallGrade({
          call: "session",
          turn: flags,
          attemptEndedTurn: false,
        }),
      ).toBe("second");
    }
  });

  test("not what another agent wrote for the person, who waits on it all the same", () => {
    const flagsVia = (via: unknown[]) =>
      turnPersonFlags({
        requesterKind: "user",
        requesterAuth: { method: "web_session", via },
        handedOn: false,
      });
    expect(flagsVia([{ agent_id: "a" }])).toEqual({
      sentByPerson: false,
      fromPersonMessage: true,
    });
    expect(flagsVia([])).toEqual({
      sentByPerson: true,
      fromPersonMessage: false,
    });
  });

  test("not a person's turn carried on from another", () => {
    expect(
      personTurn({
        requesterKind: "user",
        requesterAuth: {
          method: "web_session",
          carried_from: { turn: "1", reason: "boundary_stop" },
        },
      }),
    ).toBe(false);
  });
});
