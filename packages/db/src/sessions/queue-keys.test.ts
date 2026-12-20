import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { WebSessionId } from "@werft-ai/contracts";
import { type Caller, callerFor } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agentReleases, apiKeys, turns } from "../schema.ts";
import { slackSessionInputParticipation } from "../surface/session-input-participation.ts";
import {
  type SlackAcceptanceStage,
  slackAcceptanceStage,
  slackReply,
  slackStart,
  slackTask,
} from "../testing/slack-acceptance.ts";
import { fixtureRelease } from "../testing/spec-pins.ts";
import { turnQueueRead } from "./queue-keys.ts";

// Every turn a caller queues records whose share of the slots it counts
// against, which of their lines it waits in, and since when. Nothing reads
// them yet; the order the line takes is not changed.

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
// Keys from before workspaces partition on this.
const LEGACY_OWNER = "00000000-0000-4000-8000-00000000000a";

/** Each turn's owner and source, and whether it joined the line as it was made. */
async function queued(sessionId: string) {
  const rows = await db
    .select({
      owner: turns.queueOwner,
      source: turns.queueSource,
      since: turns.queueSince,
      createdAt: turns.createdAt,
    })
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(asc(turns.sequence));
  return rows.map(({ owner, source, since, createdAt }) => ({
    owner: owner as string | null,
    source: source as string | null,
    // Both are the clock as the insert ran.
    sinceNow:
      since !== null && Math.abs(since.getTime() - createdAt.getTime()) < 1_000,
  }));
}

async function started(
  input: Parameters<ReturnType<typeof uow>["acceptInputAtomic"]>[0],
) {
  const made = await uow().acceptInputAtomic(input);
  if (made.outcome !== "accepted") throw new Error(made.outcome);
  return made.response.session_id;
}

/** The stage's member, from the console. */
const console = (s: SlackAcceptanceStage): Caller =>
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
  const caller = callerFor(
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
  return { id, caller };
}

/** A plain start from `caller`, as the API takes it. */
const apiStart = (s: SlackAcceptanceStage, caller: Caller) => {
  const { origin: _o, parentConversationId: _p, ...plain } = slackStart(s);
  return {
    ...plain,
    principal: caller,
    callerSubject: caller.subject,
    channel: "api" as const,
  };
};

describe("a turn's place in line, as each entrance writes it", () => {
  test("a Slack mention's turn is its person's, from chat", async () => {
    const s = await slackAcceptanceStage(db);
    const sessionId = await started(slackStart(s));
    expect(
      (await uow().appendInputAtomic(slackReply(s, sessionId))).outcome,
    ).toBe("accepted");
    const mine = { owner: `user:${s.userId}`, source: "chat", sinceNow: true };
    expect(await queued(sessionId)).toEqual([mine, mine]);
  });

  test("a task a Slack conversation opened is the requester's, from chat", async () => {
    const s = await slackAcceptanceStage(db);
    const sessionId = await started(slackStart(s, { task: slackTask() }));
    expect(await queued(sessionId)).toEqual([
      { owner: `user:${s.userId}`, source: "chat", sinceNow: true },
    ]);
  });

  test("a web message's turn is its person's, from chat", async () => {
    const s = await slackAcceptanceStage(db);
    const by = console(s);
    const sessionId = await started({ ...apiStart(s, by), channel: "web" });
    const { origin: _o, ...reply } = slackReply(s, sessionId);
    const appended = await uow().appendInputAtomic({
      ...reply,
      principal: by,
      callerSubject: by.subject,
      channel: "web",
    });
    expect(appended.outcome).toBe("accepted");
    const mine = { owner: `user:${s.userId}`, source: "chat", sinceNow: true };
    expect(await queued(sessionId)).toEqual([mine, mine]);
  });

  test("a personal key's turn is its creator's, from that key", async () => {
    const s = await slackAcceptanceStage(db);
    const personal = await key(s.workspaceId, "personal", { userId: s.userId });
    const sessionId = await started(apiStart(s, personal.caller));
    expect(await queued(sessionId)).toEqual([
      {
        owner: `user:${s.userId}`,
        source: `key:${personal.id}`,
        sinceNow: true,
      },
    ]);
  });

  test("an agent key's turn is the agent's, from that key", async () => {
    const s = await slackAcceptanceStage(db);
    const agentKey = await key(s.workspaceId, "agent", { agentId: s.agentId });
    const sessionId = await started(apiStart(s, agentKey.caller));
    expect(await queued(sessionId)).toEqual([
      {
        owner: `agent:${s.agentId}`,
        source: `key:${agentKey.id}`,
        sinceNow: true,
      },
    ]);
  });

  // An owner decision: what neither a person nor an agent key asked for is
  // the session's agent's.
  test("an operator key's turn is its session's agent's, from that key", async () => {
    const s = await slackAcceptanceStage(db);
    const releaseId = await fixtureRelease(db);
    const [release] = await db
      .select({ agentId: agentReleases.agentId })
      .from(agentReleases)
      .where(eq(agentReleases.id, releaseId));
    const operator = await key(null, "operator", {});
    const sessionId = await started({
      ...apiStart(s, operator.caller),
      agentReleaseId: releaseId,
    });
    expect(await queued(sessionId)).toEqual([
      {
        owner: `agent:${release?.agentId}`,
        source: `key:${operator.id}`,
        sinceNow: true,
      },
    ]);
  });

  test("a call with no login is its session's agent's, from chat", async () => {
    const s = await slackAcceptanceStage(db);
    const releaseId = await fixtureRelease(db);
    const [release] = await db
      .select({ agentId: agentReleases.agentId })
      .from(agentReleases)
      .where(eq(agentReleases.id, releaseId));
    const none = callerFor(
      {
        kind: "api_key",
        id: LEGACY_OWNER,
        owner_id: LEGACY_OWNER,
        workspace_id: null,
        scopes: ["sessions:read", "sessions:write"],
      },
      { kind: "api" },
      randomUUID(),
    );
    const sessionId = await started({
      ...apiStart(s, none),
      agentReleaseId: releaseId,
    });
    expect(await queued(sessionId)).toEqual([
      { owner: `agent:${release?.agentId}`, source: "chat", sinceNow: true },
    ]);
  });

  test("a turn with no owner stored is read as its session's own", async () => {
    const s = await slackAcceptanceStage(db);
    const sessionId = await started(slackStart(s));
    // As a release from before the columns writes it.
    await db
      .update(turns)
      .set({ queueOwner: null, queueSource: null, queueSince: null })
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1)));
    const [read] = await db
      .select({
        owner: turnQueueRead.owner,
        source: turnQueueRead.source,
        since: turnQueueRead.since,
        createdAt: turns.createdAt,
      })
      .from(turns)
      .where(eq(turns.sessionId, sessionId));
    expect(read).toEqual({
      owner: `session:${sessionId}`,
      source: "chat",
      since: read?.createdAt,
      createdAt: read?.createdAt,
    } as never);
  });
});
