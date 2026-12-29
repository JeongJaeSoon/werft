import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { callerFor } from "@werft-ai/platform";
import { userPrincipal } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { auditHiddenTitles, auditReads } from "../sessions/audit-reads.ts";
import { partitionedSession } from "../testing/sessions.ts";
import { createPostgresAuditSlackTextSetting } from "./workspace-settings.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterAll(async () => {
  await client.close();
});

async function admin(workspaceId: string) {
  const id = randomUUID();
  await db.insert(schema.users).values({
    id,
    email: `${id}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName: "admin",
  });
  await db
    .insert(schema.memberships)
    .values({ workspaceId, userId: id, role: "owner" });
  return id;
}

async function session(
  workspaceId: string,
  channel: "web" | "slack",
  titleSource: "derived" | "user",
) {
  const id = await partitionedSession(db, `audit-text-${randomUUID()}`, {
    principal: { ownerId: workspaceId },
  });
  await db
    .update(schema.sessions)
    .set({ title: "a title", titleSource })
    .where(eq(schema.sessions.id, id));
  await db
    .update(schema.turns)
    .set({ channel })
    .where(and(eq(schema.turns.sessionId, id), eq(schema.turns.sequence, 1)));
  return id;
}

test("audit read fills a turn whose Slack source was deleted", async () => {
  const workspaceId = randomUUID();
  const id = await session(workspaceId, "slack", "derived");
  await db
    .update(schema.turns)
    .set({ message: "deleted in Slack", terminalReason: "because" })
    .where(eq(schema.turns.sessionId, id));
  const [first] = await db
    .select({ id: schema.turns.id })
    .from(schema.turns)
    .where(eq(schema.turns.sessionId, id));
  const said = (type: string, text: string, parent: string | null = null) => ({
    sessionId: id,
    turnId: first?.id,
    type,
    payload: { type, parent_tool_use_id: parent },
    neutral: { text },
  });
  await db.insert(schema.events).values([
    said("assistant", "the answer"),
    said("assistant", "a subagent's words", "toolu_1"),
    said("tool_result", "a tool's output"),
    said("assistant", ""),
    said("assistant", "and its "),
    {
      ...said("assistant", "end"),
      payload: { type: "assistant", continues: true },
    },
  ]);
  // Its turn has the same number and must stay out of the first one's read.
  const other = await session(workspaceId, "slack", "derived");
  await db
    .update(schema.turns)
    .set({ message: "another session's" })
    .where(eq(schema.turns.sessionId, other));
  const [otherTurn] = await db
    .select({ id: schema.turns.id })
    .from(schema.turns)
    .where(eq(schema.turns.sessionId, other));
  await db.insert(schema.events).values({
    ...said("assistant", "another session's answer"),
    sessionId: other,
    turnId: otherTurn?.id,
  });
  const read = (ownerId: string, sessionId = id) =>
    auditReads(db).auditStoredTexts(ownerId, sessionId, ["1"]);
  expect([...(await read(workspaceId))]).toEqual([
    [
      "1",
      {
        message: "deleted in Slack",
        author_kind: null,
        terminal_reason: "because",
        answer: "the answer\n\nand its end",
        answer_archived: false,
      },
    ],
  ]);
  // Both, since rows of two sessions would come in either order.
  expect((await read(workspaceId, other)).get("1")?.message).toBe(
    "another session's",
  );
  expect(await read(randomUUID())).toEqual(new Map());
});

test("an audit read says who sent an instruction in Slack, as its turn kept it", async () => {
  const workspaceId = randomUUID();
  const kindOf = async (requesterAuth: Record<string, unknown> | null) => {
    const id = await session(workspaceId, "slack", "derived");
    await db
      .update(schema.turns)
      .set({ requesterAuth })
      .where(eq(schema.turns.sessionId, id));
    const read = await auditReads(db).auditStoredTexts(workspaceId, id, ["1"]);
    return read.get("1")?.author_kind;
  };
  const linked = {
    method: "slack_link",
    installation_id: randomUUID(),
    linked_account_id: randomUUID(),
    linked_account_revision: 1,
  };
  for (const kind of ["member", "guest", "external"] as const) {
    expect(await kindOf({ ...linked, slack_user_kind: kind })).toBe(kind);
  }
  // A turn that never kept it is told apart from a member's.
  expect(await kindOf(linked)).toBe("unconfirmed");
  // A routine's words are its own, whoever made it.
  expect(await kindOf({ method: "routine", slack_user_kind: "guest" })).toBe(
    null,
  );
  expect(await kindOf(null)).toBe(null);
});

test("an audit read says which turns have their events in the archive", async () => {
  const workspaceId = randomUUID();
  const archivedAt = new Date("2026-01-02T00:00:00Z");
  const turnOf = async (createdAt: Date, startedAt: Date | null) => {
    const id = await session(workspaceId, "web", "derived");
    await db
      .update(schema.turns)
      .set({ createdAt, startedAt })
      .where(eq(schema.turns.sessionId, id));
    await db.insert(schema.sessionEventArchives).values({
      sessionId: id,
      fromId: 1,
      throughId: 2,
      objectKey: `session-archive/${id}/events`,
      versionId: "1",
      sha256: "0",
      eventCount: 2,
      bytes: 1,
      lastCreatedAt: archivedAt,
      lastOccurredAt: archivedAt,
    });
    const read = await auditReads(db).auditStoredTexts(workspaceId, id, ["1"]);
    return read.get("1")?.answer_archived;
  };
  const before = new Date("2026-01-01T00:00:00Z");
  const after = new Date("2026-01-03T00:00:00Z");
  expect(await turnOf(before, before)).toBe(true);
  // One that never ran wrote nothing to move.
  expect(await turnOf(before, null)).toBe(false);
  expect(await turnOf(after, after)).toBe(false);
});

test("an audit read counts each tool call of the session's turns once", async () => {
  const workspaceId = randomUUID();
  const id = await session(workspaceId, "web", "derived");
  const other = await session(workspaceId, "web", "derived");
  const call = (
    sessionId: string,
    callKey: string,
    toolName: string,
    phase: "asked" | "decided" = "decided",
  ) => ({
    ownerId: workspaceId,
    sessionId,
    turnId: 1,
    attemptId: "attempt",
    callKey,
    phase,
    toolName,
    decision: phase === "asked" ? "require_approval" : "allow",
    basis: phase === "asked" ? "approval_asked" : "trusted_tool",
    source: "platform",
    recordVersion: 1,
  });
  await db.insert(schema.toolCallAudits).values([
    // Asked about and then decided: one call.
    call(id, "t:1", "Bash", "asked"),
    call(id, "t:1", "Bash"),
    call(id, "t:2", "Bash"),
    call(id, "t:3", "Read"),
    call(other, "t:4", "Write"),
    // A turn that was not asked for.
    { ...call(id, "t:5", "Write"), turnId: 2 },
  ]);
  const read = (ownerId: string) =>
    auditReads(db).auditToolCalls(ownerId, id, ["1"]);
  expect(await read(workspaceId)).toEqual(
    new Map([
      [
        "1",
        [
          { name: "Bash", count: 2 },
          { name: "Read", count: 1 },
        ],
      ],
    ]),
  );
  expect(await read(randomUUID())).toEqual(new Map());
});

/** Turns added after a session's first, numbered from 2. */
function turnsOf(sessionId: string) {
  let sequence = 1;
  const newTurn = async (channel: "web" | "slack" = "web") => {
    sequence += 1;
    const [row] = await db
      .insert(schema.turns)
      .values({
        sessionId,
        sequence,
        channel,
        message: "m",
        status: "completed",
      })
      .returning({ id: schema.turns.id });
    return { id: row?.id ?? 0, turnId: String(sequence) };
  };
  // A parked turn with one request per surface, and the turn carrying it on.
  const carrying = async (
    surfaces: ("web" | "slack" | null | "unanswered")[],
  ) => {
    const parked = await newTurn();
    const next = await newTurn();
    await db
      .insert(schema.turnContinuations)
      .values({ turnId: next.id, parkedTurnId: parked.id });
    for (const surface of surfaces) {
      const surfaceKept = surface === "web" || surface === "slack";
      await db.insert(schema.pendingRequests).values({
        requestId: randomUUID(),
        sessionId,
        turnId: parked.id,
        attemptId: "attempt",
        kind: "question",
        payload: {},
        inputHash: "hash",
        expiresAt: new Date(),
        ...(surface !== "unanswered" && {
          answer: {},
          answeredAt: new Date(),
        }),
        ...(surfaceKept && {
          answerSurface: surface,
          answerDecisionId: randomUUID(),
        }),
      });
    }
    return next.turnId;
  };
  return { newTurn, carrying };
}

test("another session's answers say nothing about a turn of the same number", async () => {
  const workspaceId = randomUUID();
  const asked = await session(workspaceId, "web", "derived");
  const plain = turnsOf(asked);
  await plain.newTurn("slack");
  const third = await plain.newTurn("slack");
  const other = await session(workspaceId, "web", "derived");
  expect(await turnsOf(other).carrying(["web"])).toBe(third.turnId);
  expect(
    await auditReads(db).auditAnsweredInSlack(workspaceId, asked, [
      third.turnId,
    ]),
  ).toEqual(new Map());
});

test("a turn that carries answers on counts as Slack text by where they were typed", async () => {
  const workspaceId = randomUUID();
  const sessionId = await session(workspaceId, "web", "derived");
  const { carrying } = turnsOf(sessionId);
  const slack = await carrying(["slack"]);
  const web = await carrying(["web"]);
  const mixed = await carrying(["web", "slack", null]);
  const unknown = await carrying(["web", null]);
  // A request nobody answered has no surface and is not an unknown answer.
  const lapsed = await carrying(["web", "unanswered"]);
  const read = (ownerId: string) =>
    auditReads(db).auditAnsweredInSlack(ownerId, sessionId, [
      "1",
      slack,
      web,
      mixed,
      unknown,
      lapsed,
    ]);

  expect(await read(workspaceId)).toEqual(
    new Map([
      [slack, true],
      [web, false],
      [mixed, true],
      [lapsed, false],
    ]),
  );
  expect(await read(randomUUID())).toEqual(new Map());
});

test("a turn that carries answers on is marked with who answered, never with who asked", async () => {
  const workspaceId = randomUUID();
  const sessionId = await session(workspaceId, "slack", "derived");
  const { carrying } = turnsOf(sessionId);
  type Answered = {
    surface: "web" | "slack" | null;
    kind?: "member" | "guest" | "external" | "unknown";
    account?: string;
  };
  const installation = randomUUID();
  const [asker, bora, kim] = [randomUUID(), randomUUID(), randomUUID()];
  const kindOf = async (
    requester: "member" | "guest",
    ...answered: (Answered | "unanswered")[]
  ) => {
    const turnId = await carrying(
      answered.map((one) => (one === "unanswered" ? one : one.surface)),
    );
    const [carried] = await db
      .update(schema.turns)
      .set({
        channel: "slack",
        requesterAuth: {
          method: "slack_link",
          installation_id: installation,
          linked_account_id: asker,
          linked_account_revision: 1,
          slack_user_kind: requester,
        },
      })
      .where(
        and(
          eq(schema.turns.sessionId, sessionId),
          eq(schema.turns.sequence, Number(turnId)),
        ),
      )
      .returning({ id: schema.turns.id });
    const requests = await db
      .select({ id: schema.pendingRequests.requestId })
      .from(schema.pendingRequests)
      .innerJoin(
        schema.turnContinuations,
        eq(
          schema.turnContinuations.parkedTurnId,
          schema.pendingRequests.turnId,
        ),
      )
      .where(eq(schema.turnContinuations.turnId, carried?.id ?? 0))
      .orderBy(schema.pendingRequests.createdAt);
    for (const [at, one] of answered.entries()) {
      if (one === "unanswered" || !one.kind) continue;
      await db
        .update(schema.pendingRequests)
        .set({
          answeredByKind: one.kind,
          answeredBy: {
            principal: one.account
              ? { kind: "user", id: one.account }
              : { kind: "installation", id: installation },
            actor_user_id: one.account ?? null,
            agent_id: null,
          },
        })
        .where(eq(schema.pendingRequests.requestId, requests[at]?.id ?? ""));
    }
    const read = await auditReads(db).auditStoredTexts(workspaceId, sessionId, [
      turnId,
    ]);
    return read.get(turnId)?.author_kind;
  };
  const slack = (kind: Answered["kind"], account?: string): Answered => ({
    surface: "slack",
    ...(kind && { kind }),
    ...(account && { account }),
  });
  const web = (account: string): Answered => ({
    surface: "web",
    kind: "member",
    account,
  });

  expect(await kindOf("guest", slack("member", bora))).toBe("member");
  expect(await kindOf("member", slack("guest"))).toBe("guest");
  expect(await kindOf("member", slack("external"), "unanswered")).toBe(
    "external",
  );
  // One person's answers are that person's, wherever they gave each.
  expect(
    await kindOf("guest", slack("member", bora), slack("member", bora)),
  ).toBe("member");
  expect(await kindOf("guest", web(bora), slack("member", bora))).toBe(
    "member",
  );
  // More than one person, or two who may be: nobody's kind is said.
  expect(
    await kindOf("member", slack("member", bora), slack("member", kim)),
  ).toBe("unconfirmed");
  expect(await kindOf("member", web(bora), slack("guest", kim))).toBe(
    "unconfirmed",
  );
  expect(await kindOf("member", slack("guest"), slack("guest"))).toBe(
    "unconfirmed",
  );
  expect(
    await kindOf("member", slack("guest", bora), slack("member", bora)),
  ).toBe("unconfirmed");
  // Not kept, or Slack did not say.
  expect(await kindOf("member", slack(undefined))).toBe("unconfirmed");
  expect(await kindOf("member", slack("unknown"))).toBe("unconfirmed");
  expect(await kindOf("member", { surface: null })).toBe("unconfirmed");
  // Nobody wrote it in Slack.
  expect(await kindOf("guest", web(bora))).toBe(null);
  expect(await kindOf("guest", web(bora), web(kim))).toBe(null);
  expect(await kindOf("guest", "unanswered")).toBe(null);
});

test("audit reads hide Slack text only once the primary owner turns it on, with a receipt", async () => {
  const workspaceId = randomUUID();
  await db
    .insert(schema.workspaces)
    .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
  const owner = await admin(workspaceId);
  const other = await admin(workspaceId);
  await db
    .update(schema.workspaces)
    .set({ primaryOwnerUserId: owner })
    .where(eq(schema.workspaces.id, workspaceId));
  const fromSlack = await session(workspaceId, "slack", "derived");
  const named = await session(workspaceId, "slack", "user");
  const fromWeb = await session(workspaceId, "web", "derived");
  const ids = [fromSlack, named, fromWeb];

  expect(await auditHiddenTitles(db, workspaceId, ids)).toBeNull();

  const set = (userId: string) =>
    createPostgresAuditSlackTextSetting(db).setAuditSlackTextHidden({
      workspaceId,
      actorUserId: userId,
      principal: callerFor(
        userPrincipal(userId, workspaceId, "owner"),
        { kind: "web" },
        randomUUID(),
      ),
      hidden: true,
    });
  expect(await set(other)).toBeNull();
  expect(await auditHiddenTitles(db, workspaceId, ids)).toBeNull();

  const receiptId = await set(owner);
  expect(await auditHiddenTitles(db, workspaceId, ids)).toEqual(
    new Set([fromSlack]),
  );
  // Another workspace with the switch on learns nothing about these.
  const elsewhere = randomUUID();
  await db.insert(schema.workspaces).values({
    id: elsewhere,
    slug: `ws-${elsewhere}`,
    name: "ws",
    settings: { audit_slack_text_hidden: true },
  });
  expect(await auditHiddenTitles(db, elsewhere, ids)).toEqual(new Set());
  const receipts = await db
    .select({ id: schema.receipts.id, result: schema.receipts.result })
    .from(schema.receipts)
    .where(eq(schema.receipts.operation, "set_audit_slack_text"));
  expect(receipts).toEqual([
    {
      id: receiptId as string,
      result: {
        audit_slack_text_hidden_before: false,
        audit_slack_text_hidden_after: true,
      },
    },
  ]);
});
