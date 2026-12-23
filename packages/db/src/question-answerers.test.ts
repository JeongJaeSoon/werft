import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { PostSessionAnswerRequest } from "@werft-ai/contracts";
import type { Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import { attemptRequestersOf } from "./sessions/attempt-requesters.ts";
import {
  type AskingWorld,
  answerAs,
  askingSession,
  askingWorld,
  PERMISSION,
  QUESTION,
  seenBy,
  toldPerson,
} from "./testing/asking-session.ts";
import { holdFixtureTeam } from "./testing/fixture-team.ts";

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
  await holdFixtureTeam(db, world.workspaceId);
  for (const kind of ["member", "guest"] as const) {
    const by = await toldPerson(db, world, kind, "member");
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
