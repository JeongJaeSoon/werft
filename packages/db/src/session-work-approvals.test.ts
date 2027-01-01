import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { PostSessionAnswerRequest } from "@werft-ai/contracts";
import { type Caller, guestUse, turnNoApprover } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { guestsAlone } from "./access-control/guest-work.ts";
import { createPostgresOutsiderReads } from "./access-control/linked-slack-accounts.ts";
import { createPostgresSessionShareStore } from "./access-control/session-shares.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import { slackPeopleKinds } from "./surface/schema-slack-people.ts";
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
import { allowGuests } from "./testing/linked-slack.ts";
import { idOf } from "./testing/people.ts";
import { sendInput } from "./testing/sessions.ts";
import { releaseAgent } from "./testing/spec-pins.ts";

// Whose work a session is, and who gives the approvals it waits on.

let client: PGlite;
let db: Database;
let world: AskingWorld;
let member: Caller;
let guest: Caller;

beforeEach(async () => {
  guestUse.open = true;
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await askingWorld(db);
  await allowGuests(db, world.workspaceId, true);
  member = await toldPerson(db, world, "member");
  guest = await toldPerson(db, world, "guest");
}, 60_000);

afterEach(async () => {
  guestUse.open = false;
  await client.close();
});

type Asking = Awaited<ReturnType<typeof askingSession>>;
const press = (
  by: Caller,
  at: Asking,
  set: Partial<
    Extract<PostSessionAnswerRequest, { kind: "permission"; decision: unknown }>
  > = {},
  options?: Parameters<typeof answerAs>[4],
) =>
  answerAs(
    db,
    by,
    at.sessionId,
    {
      request_id: at.requestId,
      kind: "permission",
      decision: "allow",
      ...set,
    },
    options,
  );
const answered = async (at: Asking) => {
  const [row] = await db
    .select({
      at: schema.pendingRequests.answeredAt,
      by: schema.pendingRequests.answeredBy,
    })
    .from(schema.pendingRequests)
    .where(eq(schema.pendingRequests.requestId, at.requestId));
  return row?.at === null
    ? null
    : (row?.by as { actor_user_id?: string } | null)?.actor_user_id;
};
/** The refusals of an approval the decision log keeps of `by`. */
const refusals = (by: Caller) =>
  db
    .select({
      action: schema.authzDecisions.action,
      reason: schema.authzDecisions.reasonCode,
    })
    .from(schema.authzDecisions)
    .where(
      and(
        eq(schema.authzDecisions.actorUserId, idOf(by)),
        eq(schema.authzDecisions.outcome, "deny"),
      ),
    );
const REFUSED = "FORBIDDEN:member_approval_only";

test("a refused press is on record and leaves the card for one who may answer it", async () => {
  const at = await askingSession(db, world, member, PERMISSION);
  await seenBy(db, at.sessionId, guest);
  for (const decision of ["allow", "deny"] as const) {
    expect(await press(guest, at, { decision })).toBe(REFUSED);
  }
  expect(await answered(at)).toBeNull();
  expect(await refusals(guest)).toEqual([
    { action: "session.approve", reason: "member_approval_only" },
    { action: "session.approve", reason: "member_approval_only" },
  ]);
  expect(await press(member, at)).toBe("ok");
  expect(await answered(at)).toBe(idOf(member));
});

test("in a session kept private too, whose it is may answer only what they may approve", async () => {
  const keptPrivate = async (asker: Caller, holder: Caller) => {
    const at = await askingSession(db, world, asker, PERMISSION);
    await seenBy(db, at.sessionId, holder);
    const { workspaceId } = world;
    const shared = { ownerId: workspaceId, workspaceId, scope: "private" };
    await db
      .insert(schema.sessionShares)
      .values({ sessionId: at.sessionId, ...shared })
      .onConflictDoUpdate({
        target: schema.sessionShares.sessionId,
        set: shared,
      });
    return at;
  };
  const outsider = await toldPerson(db, world, "external");
  const judgedAs = { kind: "member", external: false } as const;
  for (const holder of [guest, outsider]) {
    const others = await keptPrivate(member, holder);
    expect(await press(holder, others)).toBe(REFUSED);
    // Changed between the judgement and the write.
    expect(await press(holder, others, {}, { judgedAs })).toBe(REFUSED);
    // Nor does it fall to the one who asked, an owner here.
    expect(await press(member, others)).toBe("NOT_FOUND:undefined");
    expect(await answered(others)).toBeNull();
  }
  const theirs = await keptPrivate(guest, guest);
  expect(await press(guest, theirs, { remember: "session" })).toBe(REFUSED);
  expect(await press(guest, theirs)).toBe("ok");
  const members = await keptPrivate(guest, member);
  expect(await press(member, members)).toBe("ok");
});

test("a request waits only for someone whose press would be taken", async () => {
  const outsider = await toldPerson(db, world, "external");
  const waitsFor = async (by: Caller, at: Asking, request = PERMISSION) => {
    const [turn] = await db
      .select({ sequence: schema.turns.sequence })
      .from(schema.turns)
      .where(eq(schema.turns.sessionId, at.sessionId));
    const verdict = await turnNoApprover(
      {
        sessions: {
          ...createPostgresSessionShareStore(db),
          // The only one the approver table names.
          approverCandidatePages: async function* () {
            yield [{ userId: idOf(by), role: "owner", agentRelation: null }];
          },
        },
        outsiders: createPostgresOutsiderReads(db),
      },
      {
        sessionId: at.sessionId,
        attemptId: at.attemptId,
        turnId: String(turn?.sequence),
        kind: request.kind,
      },
    );
    return verdict === null;
  };
  const told: Record<string, boolean> = {};
  for (const admitted of [true, false]) {
    for (const [asker, askedBy] of Object.entries({ member, guest })) {
      for (const [name, by] of Object.entries({ member, guest, outsider })) {
        await allowGuests(db, world.workspaceId, true);
        const at = await askingSession(db, world, askedBy, PERMISSION);
        await seenBy(db, at.sessionId, by);
        await allowGuests(db, world.workspaceId, admitted);
        const waits = await waitsFor(by, at);
        expect(await waitsFor(by, at, QUESTION)).toBe(true);
        expect((await press(by, at, {}, { admitted })) === "ok").toBe(waits);
        told[`${asker}'s work, ${name}, guests ${admitted ? "on" : "off"}`] =
          waits;
      }
    }
  }
  expect(told).toEqual({
    "member's work, member, guests on": true,
    "member's work, guest, guests on": false,
    "member's work, outsider, guests on": false,
    "guest's work, member, guests on": true,
    "guest's work, guest, guests on": true,
    "guest's work, outsider, guests on": true,
    "member's work, member, guests off": true,
    "member's work, guest, guests off": false,
    "member's work, outsider, guests off": false,
    "guest's work, member, guests off": true,
    "guest's work, guest, guests off": false,
    "guest's work, outsider, guests off": true,
  });
});

test("a lasting allow is judged apart from the one call", async () => {
  const at = await askingSession(db, world, guest, PERMISSION);
  expect(await press(guest, at, { remember: "session" })).toBe(REFUSED);
  expect(await answered(at)).toBeNull();
  expect(await press(guest, at)).toBe("ok");
  expect(await answered(at)).toBe(idOf(guest));
});

test("a presser who changed between the judgement and the write is refused, for the one call and a lasting allow", async () => {
  const judgedAs = { kind: "member", external: false } as const;
  const outsider = await toldPerson(db, world, "external");
  const others = await askingSession(db, world, member, PERMISSION);
  for (const by of [guest, outsider]) {
    await seenBy(db, others.sessionId, by);
    expect(await press(by, others, {}, { judgedAs })).toBe(REFUSED);
  }
  const theirs = await askingSession(db, world, guest, PERMISSION);
  const lasting = { remember: "session" } as const;
  expect(await press(guest, theirs, lasting, { judgedAs })).toBe(REFUSED);
  expect(await answered(others)).toBeNull();
  expect(await answered(theirs)).toBeNull();
  expect(await press(guest, theirs, {}, { judgedAs })).toBe("ok");
});

test("who may not approve may not on the web or on Slack, an owner too, and each refusal is on record", async () => {
  for (const role of ["member", "owner"] as const) {
    const by = await toldPerson(db, world, "external", role);
    // Not in work of their own either.
    for (const asker of [member, by]) {
      const at = await askingSession(db, world, asker, PERMISSION);
      await seenBy(db, at.sessionId, by);
      expect(await press(by, at)).toBe(REFUSED);
      const clicked = await onSlack(db, world, by, "external");
      expect(await press(clicked, at)).toBe("FORBIDDEN:external_user");
      expect(await answered(at)).toBeNull();
    }
    expect((await refusals(by)).map(({ reason }) => reason).sort()).toEqual([
      "external_user",
      "external_user",
      "member_approval_only",
      "member_approval_only",
    ]);
  }
  // The same click by a member goes through.
  const at = await askingSession(db, world, member, PERMISSION);
  const clicked = await onSlack(db, world, member, "member");
  expect(await press(clicked, at)).toBe("ok");
});

test("work that became another's between the judgement and the write is refused, on record", async () => {
  const at = await askingSession(db, world, guest, PERMISSION);
  await sendInput(db, member, at.sessionId, "and this too");
  let asked = 0;
  expect(
    await press(
      guest,
      at,
      {},
      {
        sessions: (stored) => ({
          ...stored,
          guestsAlone: async (...args) => {
            asked += 1;
            return (
              asked === 1 || (await stored.guestsAlone?.(...args)) === true
            );
          },
        }),
      },
    ),
  ).toBe(REFUSED);
  expect(asked).toBe(2);
  expect(await answered(at)).toBeNull();
  expect(await refusals(guest)).toHaveLength(1);
});

describe("whose work a session is", () => {
  const alone = (at: Asking) =>
    guestsAlone(db, world.workspaceId, at.sessionId);
  /** Who asked for the session's one turn, as another way of asking keeps it. */
  const askedBy = (
    at: Asking,
    set: Partial<typeof schema.turns.$inferInsert>,
  ) =>
    db
      .update(schema.turns)
      .set(set)
      .where(eq(schema.turns.sessionId, at.sessionId));
  const slack = (kind?: string) => ({
    method: "slack_link",
    installation_id: world.installationId,
    linked_account_id: crypto.randomUUID(),
    linked_account_revision: 1,
    ...(kind === undefined ? {} : { slack_user_kind: kind }),
  });

  test("every turn counts, one waiting its turn too", async () => {
    const at = await askingSession(db, world, guest, PERMISSION);
    expect(await alone(at)).toBe(true);
    await sendInput(db, guest, at.sessionId, "more");
    expect(await alone(at)).toBe(true);
    await sendInput(db, member, at.sessionId, "and this too");
    expect(await alone(at)).toBe(false);
  });

  test("the agent's own turn after theirs changes nothing, and is nobody's alone", async () => {
    const at = await askingSession(db, world, guest, PERMISSION);
    const [asked] = await db
      .select({ sequence: schema.turns.sequence })
      .from(schema.turns)
      .where(eq(schema.turns.sessionId, at.sessionId));
    await db.insert(schema.turns).values({
      sessionId: at.sessionId,
      sequence: (asked?.sequence ?? 0) + 1,
      message: "",
      status: "queued",
      requesterKind: "agent",
      requesterId: crypto.randomUUID(),
    });
    expect(await alone(at)).toBe(true);
    await askedBy(at, {
      requesterKind: "agent",
      requesterId: crypto.randomUUID(),
      requesterAuth: null,
    });
    expect(await alone(at)).toBe(false);
  });

  test("by what the turn kept of its requester, else by what they are now", async () => {
    const at = await askingSession(db, world, guest, PERMISSION);
    const requesterId = idOf(guest);
    for (const [kind, expected] of [
      ["guest", true],
      ["member", false],
      ["external", false],
      [undefined, false],
    ] as const) {
      await askedBy(at, {
        requesterKind: "user",
        requesterId,
        requesterAuth: slack(kind),
      });
      expect([kind, await alone(at)]).toEqual([kind, expected]);
    }
    await askedBy(at, { requesterAuth: null });
    expect(await alone(at)).toBe(true);
    await db.update(slackPeopleKinds).set({ kind: "member" });
    expect(await alone(at)).toBe(false);
    // Connected, and nothing told of them: they may be a member.
    const other = await toldPerson(db, world, "guest", "member");
    await askedBy(at, { requesterId: idOf(other) });
    expect(await alone(at)).toBe(true);
    await db.insert(schema.agentIdentities).values({
      id: crypto.randomUUID(),
      workspaceId: world.workspaceId,
      agentId: await releaseAgent(db, world.releaseId).then((r) => r.agentId),
      provider: "slack_bot",
      installationId: world.installationId,
      externalPrincipalId: "U0BOT",
      credentialRef: `slack_app:${world.installationId}/slack_bot_token`,
      status: "active",
    });
    await db.delete(slackPeopleKinds);
    expect(await alone(at)).toBe(false);
  });

  test("not theirs where no one is known to have asked, nor a key's, a routine's or the agent's by itself", async () => {
    const at = await askingSession(db, world, guest, PERMISSION);
    for (const [requesterKind, requesterId] of [
      [null, null],
      ["user", null],
      ["user", crypto.randomUUID()],
      ["api_key", crypto.randomUUID()],
      ["routine", crypto.randomUUID()],
      ["agent", crypto.randomUUID()],
    ] as const) {
      await askedBy(at, { requesterKind, requesterId, requesterAuth: null });
      expect([requesterKind, await alone(at)]).toEqual([requesterKind, false]);
    }
  });

  test("a turn a wait woke is the one's who asked before it", async () => {
    const at = await askingSession(db, world, guest, PERMISSION);
    const woken = (by: Caller) => ({
      requesterKind: "agent",
      requesterId: crypto.randomUUID(),
      requesterAuth: {
        method: "wait",
        wait_id: crypto.randomUUID(),
        root: {
          requester_kind: "user",
          requester_id: idOf(by),
          requester_auth: {
            method: "web_session",
            web_session_id: crypto.randomUUID(),
          },
          via: [],
        },
      },
    });
    await askedBy(at, woken(guest));
    expect(await alone(at)).toBe(true);
    await askedBy(at, woken(member));
    expect(await alone(at)).toBe(false);
  });

  test("another workspace's session, or none, is nobody's here", async () => {
    const at = await askingSession(db, world, guest, PERMISSION);
    expect(await guestsAlone(db, crypto.randomUUID(), at.sessionId)).toBe(
      false,
    );
    expect(await guestsAlone(db, world.workspaceId, "no-id")).toBe(false);
  });
});
