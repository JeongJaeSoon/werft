import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  conversationTurnIdSchema,
  type WebSessionId,
} from "@werft-ai/contracts";
import { type Caller, callerFor } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { apiKeys, turns } from "../schema.ts";
import { slackSessionInputParticipation } from "../surface/session-input-participation.ts";
import {
  type SlackAcceptanceStage,
  slackAcceptanceStage,
  slackReply,
  slackStart,
  slackTask,
} from "../testing/slack-acceptance.ts";
import { fixtureRelease } from "../testing/spec-pins.ts";
import { createPostgresSessionUnitOfWork } from "./postgres-unit-of-work.ts";
import { personTurn } from "./queue-keys.ts";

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

async function sentByPerson(sessionId: string) {
  const rows = await db
    .select({ sent: turns.sentByPerson })
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(asc(turns.sequence));
  return rows.map((row) => row.sent);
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
