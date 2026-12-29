import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { PostSessionAnswerRequest } from "@werft-ai/contracts";
import type { Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import { attemptRequestersOf } from "./sessions/attempt-requesters.ts";
import {
  type AskingWorld,
  answerAs,
  askingSession,
  askingWorld,
  onSlack,
  PERMISSION,
  QUESTION,
  seenBy,
  toldPerson,
} from "./testing/asking-session.ts";
import { idOf } from "./testing/people.ts";

// What an answer keeps of who gave it, and how the attempt that asked counts
// it: an answer to a question is input to the turn, an approval is not.

let client: PGlite;
let db: Database;
let world: AskingWorld;
let asker: Caller;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await askingWorld(db);
  asker = await toldPerson(db, world, "member", "member");
}, 60_000);

afterEach(() => client.close());

const chosen = (requestId: string): PostSessionAnswerRequest => ({
  request_id: requestId,
  kind: "question",
  answers: [{ question_id: "q0", selected_option_ids: ["q0o0"] }],
});
const typed = (requestId: string): PostSessionAnswerRequest => ({
  request_id: requestId,
  kind: "question",
  answers: [
    { question_id: "q0", selected_option_ids: [], free_text: "the test one" },
  ],
});
const kept = async (requestId: string) => {
  const [row] = await db
    .select({
      kind: schema.pendingRequests.answeredByKind,
      at: schema.pendingRequests.answeredAt,
    })
    .from(schema.pendingRequests)
    .where(eq(schema.pendingRequests.requestId, requestId));
  return { kind: row?.kind, answered: row?.at !== null };
};

test("an attempt counts whoever answered its question, by a button or in words", async () => {
  for (const body of [chosen, typed]) {
    for (const [kind, counted] of [
      ["member", "inside"],
      ["guest", "outside"],
    ] as const) {
      const at = await askingSession(db, world, asker, QUESTION);
      const before = await attemptRequestersOf(db, at);
      expect(before.attemptRequesters).toBe("inside");
      const by = await toldPerson(db, world, kind);
      await seenBy(db, at.sessionId, by);
      const answer = body(at.requestId);
      expect(await answerAs(db, by, at.sessionId, answer)).toBe("ok");
      expect(await kept(at.requestId)).toEqual({ kind, answered: true });
      const after = await attemptRequestersOf(db, at);
      expect(after.attemptRequesters).toBe(counted);
    }
  }
});

describe("a question whose answerer must have asked for all of the work", () => {
  let by: Caller;
  beforeEach(async () => {
    by = await toldPerson(db, world, "external");
  });
  type At = Awaited<ReturnType<typeof askingSession>>;
  const answer = (
    at: At,
    options?: Parameters<typeof answerAs>[4],
    as: Caller = by,
  ) => answerAs(db, as, at.sessionId, chosen(at.requestId), options);
  const askedTurn = (at: At, set: Partial<typeof schema.turns.$inferInsert>) =>
    db
      .update(schema.turns)
      .set(set)
      .where(eq(schema.turns.sessionId, at.sessionId));

  test("is answered by them on the web, counted by what they are; not on Slack", async () => {
    const at = await askingSession(db, world, by, QUESTION);
    const clicked = await onSlack(db, world, by, "external");
    expect(await answer(at, {}, clicked)).toBe("FORBIDDEN:external_user");
    expect(await answer(at)).toBe("ok");
    expect(await kept(at.requestId)).toEqual({
      kind: "external",
      answered: true,
    });
    expect((await attemptRequestersOf(db, at)).attemptRequesters).toBe(
      "outside",
    );
  });

  test("is not by one who did not ask, an owner too, judged before the write and in it, on record", async () => {
    const at = await askingSession(db, world, asker, QUESTION);
    await seenBy(db, at.sessionId, by);
    expect(await answer(at)).toBe("FORBIDDEN:role");
    const judgedAs = { kind: "member", external: false } as const;
    expect(await answer(at, { judgedAs })).toBe("FORBIDDEN:role");
    expect(await kept(at.requestId)).toEqual({ kind: null, answered: false });
    const denied = await db
      .select({ reason: schema.authzDecisions.reasonCode })
      .from(schema.authzDecisions)
      .where(eq(schema.authzDecisions.outcome, "deny"));
    expect(denied).toEqual([{ reason: "role" }]);
  });

  test("is not where a routine, a key, another or no one known asked", async () => {
    const at = await askingSession(db, world, by, QUESTION);
    await seenBy(db, at.sessionId, by);
    for (const [requesterKind, requesterId] of [
      ["user", idOf(asker)],
      ["routine", randomUUID()],
      ["api_key", randomUUID()],
      ["agent", randomUUID()],
      ["user", null],
      [null, null],
    ] as const) {
      await askedTurn(at, { requesterKind, requesterId, requesterAuth: null });
      expect([requesterKind, await answer(at)]).toEqual([
        requesterKind,
        "FORBIDDEN:role",
      ]);
    }
  });

  test("a turn with their personal key, or that goes on from theirs, is theirs", async () => {
    const keyId = randomUUID();
    await db.insert(schema.apiKeys).values({
      id: keyId,
      kind: "personal",
      keyHash: Buffer.from(randomUUID()),
      ownerId: world.workspaceId,
      workspaceId: world.workspaceId,
      createdByUserId: idOf(by),
      scopes: ["sessions:write"],
    });
    const root = (requester_id: string) => ({
      requesterKind: "agent",
      requesterId: randomUUID(),
      requesterAuth: {
        method: "wait",
        wait_id: randomUUID(),
        root: {
          requester_kind: "user",
          requester_id,
          requester_auth: null,
          via: [],
        },
      } as never,
    });
    for (const [set, expected] of [
      [
        { requesterKind: "api_key", requesterId: keyId, requesterAuth: null },
        "ok",
      ],
      [root(idOf(by)), "ok"],
      [root(idOf(asker)), "FORBIDDEN:role"],
    ] as const) {
      const at = await askingSession(db, world, by, QUESTION);
      await seenBy(db, at.sessionId, by);
      await askedTurn(at, set);
      expect(await answer(at)).toBe(expected);
    }
  });

  test("is not once another's input or answer is in the turn that asks", async () => {
    // An earlier turn another asked for counts only when its input is carried.
    for (const [prependedTurn, prependSkipReason, expected] of [
      [null, null, "ok"],
      [0, null, "FORBIDDEN:role"],
      [0, "retry", "ok"],
    ] as const) {
      const at = await askingSession(db, world, by, QUESTION);
      await seenBy(db, at.sessionId, by);
      await db.insert(schema.turns).values({
        sessionId: at.sessionId,
        sequence: 0,
        message: "",
        status: "failed",
        requesterKind: "user",
        requesterId: idOf(asker),
      });
      await db
        .update(schema.turns)
        .set({ prependedTurn, prependSkipReason })
        .where(
          and(
            eq(schema.turns.sessionId, at.sessionId),
            eq(schema.turns.sequence, 1),
          ),
        );
      expect(await answer(at)).toBe(expected);
    }
    const at = await askingSession(db, world, by, QUESTION);
    await seenBy(db, at.sessionId, by);
    const [request] = await db
      .select()
      .from(schema.pendingRequests)
      .where(eq(schema.pendingRequests.requestId, at.requestId));
    if (!request) throw new Error("no request");
    await db.insert(schema.pendingRequests).values({
      ...request,
      requestId: `req_${randomUUID()}`,
      answeredAt: new Date(),
      answeredBy: { actor_user_id: idOf(asker) } as never,
      answeredByKind: "member",
      answerSurface: "web",
      answerDecisionId: randomUUID(),
    });
    expect(await answer(at)).toBe("FORBIDDEN:role");
  });
});

test("an approval keeps who gave it, and counts nobody", async () => {
  const at = await askingSession(db, world, asker, PERMISSION);
  expect(
    await answerAs(db, asker, at.sessionId, {
      request_id: at.requestId,
      kind: "permission",
      decision: "allow",
    }),
  ).toBe("ok");
  expect(await kept(at.requestId)).toEqual({ kind: "member", answered: true });
  await db
    .update(schema.pendingRequests)
    .set({ answeredByKind: "guest" })
    .where(eq(schema.pendingRequests.requestId, at.requestId));
  expect((await attemptRequestersOf(db, at)).attemptRequesters).toBe("inside");
});

test("whoever could not answer a question still cannot", async () => {
  const at = await askingSession(db, world, asker, QUESTION);
  for (const kind of ["member", "guest"] as const) {
    const by = await toldPerson(db, world, kind, "member");
    // Off the agent's team, seeing the session all the same.
    await db
      .delete(schema.memberTeamMembers)
      .where(eq(schema.memberTeamMembers.userId, idOf(by)));
    await seenBy(db, at.sessionId, by);
    expect(await answerAs(db, by, at.sessionId, chosen(at.requestId))).toBe(
      "FORBIDDEN:role",
    );
  }
  const held = await toldPerson(db, world, "guest");
  await seenBy(db, at.sessionId, held);
  expect(
    await answerAs(db, held, at.sessionId, chosen(at.requestId), {
      admitted: false,
    }),
  ).toBe("FORBIDDEN:guest_disabled");
  expect(await kept(at.requestId)).toEqual({ kind: null, answered: false });
});
