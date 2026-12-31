import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { linkedAccounts, sessionShares, slackApps } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  allowCodeChannels,
  begunWork,
  moveWork,
} from "../testing/code-channel-hiding.ts";
import {
  actIn,
  besideAgent,
  copyOf,
  HIDING_TEAM,
  type HidingTopic,
  type HidingWorld,
  hidingDm,
  hidingThread,
  hidingWorld,
  openedSession,
} from "../testing/hiding.ts";
import { idOf, person } from "../testing/people.ts";
import { releaseBookedDeletions } from "./booked-deletions.ts";
import { createPostgresConversationHiding } from "./conversation-hiding.ts";
import { createPostgresMemberNoticeStore } from "./member-notices.ts";
import {
  registerSlackInstallation,
  verifySlackInstallation,
} from "./slack-installations.ts";

let client: PGlite;
let db: Database;
let world: HidingWorld;
let store: ReturnType<typeof createPostgresConversationHiding>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  store = createPostgresConversationHiding(db, "disabled");
}, 120_000);
afterAll(() => client.close());

beforeEach(async () => {
  world = await hidingWorld(db);
  const { workspaceId } = world;
  const app = {
    appId: `A${randomUUID().slice(0, 8).toUpperCase()}`,
    teamId: HIDING_TEAM,
  };
  await db.insert(slackApps).values({
    id: randomUUID(),
    workspaceId,
    kind: "link",
    state: "created",
    appId: app.appId,
    clientId: `1.${app.appId}`,
    redirectUrl: "https://console.example.invalid/callback",
  });
  await registerSlackInstallation(db, { ...app, workspaceId });
  await verifySlackInstallation(db, { ...app, botUserId: "B0OWN" });
  await named(world.member, "Asker");
  await named(world.admin, "Hider");
  await named(world.primaryOwner, "Owner");
});

/** The person by a name, reachable in Slack. */
async function named(who: Caller, name: string): Promise<Caller> {
  const userId = idOf(who);
  await db.execute(
    sql`UPDATE users SET display_name = ${name} WHERE id = ${userId}::uuid`,
  );
  await db.insert(linkedAccounts).values({
    id: randomUUID(),
    workspaceId: world.workspaceId,
    userId,
    provider: "slack",
    externalTenant: HIDING_TEAM,
    externalUserId: `U${userId.slice(0, 8).toUpperCase()}`,
    verifiedVia: "slack_oidc",
    verifiedAt: new Date(),
  });
  return who;
}

const member = async (name: string) =>
  named(await person(db, world.workspaceId, "member"), name);

const agentName = async (agentId: string) =>
  rowsOf<{ name: string }>(
    await db.execute(sql`SELECT name FROM agents WHERE id = ${agentId}::uuid`),
  )[0]?.name;

/** Who was told, by name: of what, and all that was said of it. */
const told = async () =>
  Object.fromEntries(
    rowsOf<{ name: string; notices: unknown }>(
      await db.execute(sql`
        SELECT u.display_name AS name, jsonb_agg(
          jsonb_build_array(n.kind, n.facts) ORDER BY n.created_at) AS notices
        FROM slack_member_notices n JOIN users u ON u.id = n.user_id
        WHERE n.workspace_id = ${world.workspaceId}::uuid
        GROUP BY u.display_name`),
    ).map((row) => [row.name, row.notices]),
  );

const ask = (sessionId: string) =>
  store.ask({
    workspaceId: world.workspaceId,
    userId: idOf(world.member),
    ref: { by: "id", id: sessionId },
    reason: "sensitive",
    requestId: randomUUID(),
  });

const ts = () => `${1_700_000_000 + Math.floor(Math.random() * 1e8)}.000100`;

test("who spoke in its code channel alone is told by what they said there, and not of the thread's session", async () => {
  await allowCodeChannels(db, world);
  const work = await begunWork(db, world, ts());
  await moveWork(db, world, work, "C0CODE");
  const beside = await besideAgent(db, world);
  const theirs = await hidingThread(
    db,
    beside,
    ts(),
    await member("Caller"),
    "C0CODE",
  );
  // They only talked: no session came of it.
  await db.execute(sql`
    DELETE FROM conversation_turn_sessions
    WHERE turn_id = ${theirs.turnId}::uuid`);
  const hidden = await store.hide({
    ...actIn(world, world.primaryOwner),
    ref: { by: "id", id: work.sessionId },
    reason: "sensitive",
    keep: [],
  });
  expect(hidden.outcome).toBe("hidden");
  expect((await told()).Caller).toEqual([
    [
      "conversation_hidden_yours",
      {
        agent_id: beside.agentId,
        agent_name: await agentName(beside.agentId),
        place: "thread",
        short_id: theirs.topicId.slice(0, 8),
        restored_by: "owner",
      },
    ],
  ]);
});

test("a hiding is told to the primary owner, who asked for it, and everyone who spoke there by what they had", async () => {
  const at = ts();
  const mine = await hidingThread(db, world, at);
  const beside = await besideAgent(db, world);
  const theirs = await hidingThread(db, beside, at, await member("Other"));
  const copy = await copyOf(db, world, mine.sessionId, await member("Copier"));
  await hidingThread(db, world, ts(), await member("Elsewhere"));
  const request = await ask(mine.sessionId);

  const hidden = await store.hide({
    ...actIn(world, world.admin),
    requestId: request?.id ?? "",
  });
  if (hidden.outcome !== "hidden") throw new Error(hidden.outcome);

  const agent = await agentName(world.agentId);
  const restored_by = "owner";
  const { Owner, ...others } = await told();
  expect(others).toEqual({
    Hider: [
      [
        "conversation_hide_asked",
        { requester_name: "Asker", reason: "sensitive" },
      ],
    ],
    Asker: [
      [
        "conversation_hide_done",
        {
          agent_id: world.agentId,
          agent_name: agent,
          place: "thread",
          short_id: mine.sessionId.slice(0, 8),
          restored_by,
        },
      ],
    ],
    Other: [
      [
        "conversation_hidden_yours",
        {
          agent_id: beside.agentId,
          agent_name: await agentName(beside.agentId),
          place: "thread",
          short_id: theirs.sessionId.slice(0, 8),
          restored_by,
        },
      ],
    ],
    Copier: [
      [
        "conversation_hidden_yours",
        {
          agent_id: world.agentId,
          agent_name: agent,
          place: "web",
          short_id: copy.slice(0, 8),
          restored_by,
        },
      ],
    ],
  });
  expect((Owner as unknown[]).slice(1)).toEqual([
    [
      "conversation_hidden",
      {
        agent_id: world.agentId,
        agent_name: agent,
        place: "thread",
        short_id: mine.sessionId.slice(0, 8),
        hidden_id: hidden.hiddenId,
        hider_name: "Hider",
        requester_name: "Asker",
        reason: "sensitive",
      },
    ],
  ]);
});

test("the primary owner is not told of their own hiding, and its person learns whom to ask", async () => {
  const dm = await hidingDm(db, world);
  await store.hide({
    ...actIn(world, world.primaryOwner),
    ref: { by: "id", id: dm.sessionId },
    reason: "other",
    keep: [],
  });
  const { Asker, ...others } = await told();
  expect(others).toEqual({});
  expect(Asker).toMatchObject([["conversation_hidden_yours", { place: "dm" }]]);
});

test("the owner who hides and the primary owner are not told again for having spoken there", async () => {
  const at = ts();
  await hidingThread(db, world, at, world.admin);
  const theirs = await hidingThread(
    db,
    await besideAgent(db, world),
    at,
    world.primaryOwner,
  );
  await store.hide({
    ...actIn(world, world.admin),
    ref: { by: "id", id: theirs.sessionId },
    reason: "other",
    keep: [],
  });
  expect(await told()).toMatchObject({ Owner: [["conversation_hidden", {}]] });
  expect(Object.keys(await told())).toEqual(["Owner"]);
});

test("[보안] somebody else's private session is not named to who only wrote in the thread", async () => {
  const at = ts();
  const theirs = await hidingThread(db, world, at, await member("Other"));
  await db.insert(sessionShares).values({
    sessionId: theirs.sessionId,
    ownerId: world.workspaceId,
    workspaceId: world.workspaceId,
    scope: "private",
  });
  const mine = await hidingThread(db, world, at);
  await db.execute(sql`
    DELETE FROM conversation_turn_sessions
    WHERE session_id = ${mine.sessionId}::uuid`);
  await store.hide({
    ...actIn(world, world.admin),
    ref: { by: "id", id: theirs.topicId },
    reason: "mistake",
    keep: [],
  });
  expect((await told()).Asker).toMatchObject([
    ["conversation_hidden_yours", { short_id: mine.topicId.slice(0, 8) }],
  ]);
});

/** Work the thread's turn, or its session, handed another agent: the session that does it. */
async function handedOn(
  { topicId, turnId, conversationId, sessionId }: HidingTopic,
  by: "thread" | "session",
): Promise<string> {
  const other = await besideAgent(db, world);
  const receiverId = await openedSession(db, other, world.member, null);
  await db.execute(sql`
    UPDATE sessions SET handed_by_agent_id = ${world.agentId}::uuid,
      handed_from_session_id = ${by === "session" ? sessionId : null}::uuid
    WHERE id = ${receiverId}::uuid`);
  const from =
    by === "session"
      ? {
          columns: sql`giver_session_id, giver_turn_sequence`,
          values: sql`${sessionId}::uuid, 1`,
        }
      : {
          columns: sql`giver_topic_id, giver_turn_id, giver_source_ts, conversation_id`,
          values: sql`${topicId}::uuid, ${turnId}::uuid, '1.1', ${conversationId}::uuid`,
        };
  await db.execute(sql`
    INSERT INTO agent_handoffs (id, workspace_id, giver_agent_id,
      receiver_agent_id, send_key, asked_by_user_id, person_wrote_at, state,
      receiver_session_id, opened_at, ${from.columns})
    VALUES (gen_random_uuid(), ${world.workspaceId}::uuid,
      ${world.agentId}::uuid, ${other.agentId}::uuid, 'one',
      ${idOf(world.member)}::uuid, now(), 'working', ${receiverId}::uuid,
      now(), ${from.values})`);
  return receiverId;
}

test.each(["thread", "session"] as const)(
  "work a %s handed on: every notice names the agent its person spoke with",
  async (by) => {
    const started = async () => {
      const mine = await hidingThread(db, world, ts());
      return { mine, work: await handedOn(mine, by) };
    };
    const hidden = await started();
    await store.hide({
      ...actIn(world, world.admin),
      ref: { by: "id", id: hidden.work },
      reason: "other",
      keep: [],
    });
    const done = await started();
    const granted = await ask(done.mine.sessionId);
    await store.hide({
      ...actIn(world, world.admin),
      requestId: granted?.id ?? "",
    });
    const stays = await started();
    const refused = await ask(stays.mine.sessionId);
    await store.refuse({
      ...actIn(world, world.admin),
      requestId: refused?.id ?? "",
    });

    const { Asker, Owner } = await told();
    const at = ({ mine }: typeof hidden) => ({
      agent_id: world.agentId,
      place: "thread",
      short_id: mine.sessionId.slice(0, 8),
    });
    expect(Asker).toMatchObject([
      ["conversation_hidden_yours", at(hidden)],
      ["conversation_hide_done", at(done)],
      ["conversation_hide_refused", at(stays)],
    ]);
    expect(
      (Owner as [string, unknown][]).filter(
        ([kind]) => kind === "conversation_hidden",
      ),
    ).toMatchObject([
      ["conversation_hidden", at(hidden)],
      ["conversation_hidden", at(done)],
    ]);
  },
);

test("a thread that opened nothing but handed work is named by itself", async () => {
  const mine = await hidingThread(db, world, ts());
  const work = await handedOn(mine, "thread");
  await db.execute(sql`
    DELETE FROM conversation_turn_sessions
    WHERE session_id = ${mine.sessionId}::uuid`);
  await store.hide({
    ...actIn(world, world.admin),
    ref: { by: "id", id: work },
    reason: "other",
    keep: [],
  });
  // One object each: Bun's toMatchObject skips one it has already compared.
  const facts = () => ({
    agent_id: world.agentId,
    place: "thread",
    short_id: mine.topicId.slice(0, 8),
  });
  expect(await told()).toMatchObject({
    Asker: [["conversation_hidden_yours", facts()]],
    Owner: [["conversation_hidden", facts()]],
  });
});

test("handed work whose conversation is gone is still hidden by its own session", async () => {
  const mine = await hidingThread(db, world, ts());
  const work = await handedOn(mine, "thread");
  await db.execute(sql`
    DELETE FROM agent_handoffs WHERE receiver_session_id = ${work}::uuid`);
  const hidden = await store.hide({
    ...actIn(world, world.primaryOwner),
    ref: { by: "id", id: work },
    reason: "other",
    keep: [],
  });
  expect(hidden.outcome).toBe("hidden");
});

test("a booked deletion is said to be told to the primary owner only while the app is connected and knows their account", async () => {
  const { workspaceId } = world;
  const told = () => store.tellsPrimaryOwner(workspaceId);
  const linked = (status: "active" | "revoked") =>
    db.execute(sql`
      UPDATE linked_accounts SET status = ${status},
        revoked_at = ${status === "revoked" ? sql`now()` : sql`NULL`},
        revoked_reason = ${status === "revoked" ? "unlinked" : null}
      WHERE user_id = ${idOf(world.primaryOwner)}::uuid`);
  expect(await told()).toBe(true);
  await linked("revoked");
  expect(await told()).toBe(false);
  await linked("active");
  expect(await told()).toBe(true);
  await db.execute(sql`
    DELETE FROM slack_apps WHERE workspace_id = ${workspaceId}::uuid`);
  expect(await told()).toBe(false);
});

test("[보안] a deletion another owner books is told to the primary owner, and one the primary owner calls off to who booked it, by its id alone", async () => {
  const dm = await hidingDm(db, world);
  const hidden = await store.hide({
    ...actIn(world, world.admin),
    ref: { by: "id", id: dm.sessionId },
    reason: "other",
    keep: [],
  });
  if (hidden.outcome !== "hidden") throw new Error(hidden.outcome);
  const { hiddenId } = hidden;
  await db.execute(sql`DELETE FROM slack_member_notices`);
  const book = (by: Caller, sessionCount: number, memory = false) =>
    store.scheduleDeletion({
      ...actIn(world, by),
      hiddenId,
      reason: "requested",
      memory,
      sessionCount,
      proof: { kind: "password", passwordHash: "argon2id$placeholder" },
    });
  const cancel = (by: Caller) =>
    store.cancelDeletion({ ...actIn(world, by), hiddenId });
  const nobody = async () => {
    expect(await told()).toEqual({});
  };

  // The primary owner's own, from booking to cancelling, tells nobody.
  expect(await book(world.primaryOwner, 1)).toEqual({ outcome: "done" });
  expect(await cancel(world.primaryOwner)).toEqual({ outcome: "done" });
  await nobody();

  const facts = {
    agent_id: world.agentId,
    agent_name: await agentName(world.agentId),
    place: "dm",
    short_id: dm.sessionId.slice(0, 8),
    hidden_id: hiddenId,
    booker_name: "Hider",
    requester_name: "Asker",
    reason: "requested",
    delete_after: expect.any(String),
  };
  const scheduled = ["conversation_deletion_scheduled", facts];
  expect(await book(world.admin, 0)).toEqual({ outcome: "done" });
  expect(await told()).toEqual({ Owner: [scheduled] });
  // Their own second thoughts are no news to them.
  expect(await cancel(world.admin)).toEqual({ outcome: "done" });
  expect(await told()).toEqual({ Owner: [scheduled] });

  // Said whether it wrote any or not, so it tells nobody that there is some.
  expect(await book(world.admin, 0, true)).toEqual({ outcome: "done" });
  expect(await cancel(world.primaryOwner)).toEqual({ outcome: "done" });
  expect(await told()).toEqual({
    Owner: [
      scheduled,
      ["conversation_deletion_scheduled", { ...facts, memory: true }],
    ],
    Hider: [
      [
        "conversation_deletion_cancelled",
        { hidden_id: hiddenId, short_id: dm.sessionId.slice(0, 8) },
      ],
    ],
  });
});

test("the primary owner alone is told once of the booked deletions let go", async () => {
  for (let one = 0; one < 2; one += 1) {
    const { sessionId } = await hidingThread(db, world, ts());
    await store.hide({
      ...actIn(world, world.primaryOwner),
      ref: { by: "id", id: sessionId },
      reason: "sensitive",
      keep: [],
    });
  }
  await db.execute(sql`DELETE FROM slack_member_notices`);
  await db.execute(sql`
    UPDATE hidden_conversations SET state = 'delete_scheduled',
      delete_reason = 'other', delete_after = now() + interval '3 days'
    WHERE workspace_id = ${world.workspaceId}::uuid`);
  expect(await releaseBookedDeletions(db, [])).toBe(2);
  expect(await releaseBookedDeletions(db, [])).toBe(0);
  expect(await told()).toEqual({
    Owner: [["conversation_deletions_released", { count: 2 }]],
  });
});

test("[보안] a notice names the agent to who may see it as it is sent, and to nobody else", async () => {
  // Another test's may still wait: only this world's are looked at.
  await db.execute(sql`DELETE FROM slack_member_notices`);
  const mine = await hidingThread(db, world, ts());
  await store.hide({
    ...actIn(world, world.admin),
    ref: { by: "id", id: mine.sessionId },
    reason: "other",
    keep: [],
  });
  const notices = createPostgresMemberNoticeStore(db);
  /** The name each person's notice has, taken as it is to be sent. */
  const sent = async () => {
    await db.execute(sql`
      UPDATE slack_member_notices SET status = 'pending', attempted_at = NULL`);
    const names: Record<string, string | null> = {};
    for (let left = 2; left > 0; left -= 1) {
      const claim = await notices.claim();
      if (claim === null || !("agent_name" in claim.facts)) break;
      names[claim.kind] = claim.facts.agent_name;
    }
    return names;
  };
  const name = (await agentName(world.agentId)) ?? "";
  expect(await sent()).toEqual({
    conversation_hidden: name,
    conversation_hidden_yours: name,
  });
  // Since it was hidden, the agent became one its own people alone see.
  await db.execute(sql`
    INSERT INTO agent_usage (agent_id, workspace_id, scope)
    VALUES (${world.agentId}::uuid, ${world.workspaceId}::uuid, 'private')`);
  expect(await sent()).toEqual({
    conversation_hidden: name,
    conversation_hidden_yours: null,
  });
});

test("a request is told to the owners once, and a refusal to who asked alone", async () => {
  const dm = await hidingDm(db, world);
  const request = await ask(dm.sessionId);
  await ask(dm.sessionId);
  await store.refuse({
    ...actIn(world, world.admin),
    requestId: request?.id ?? "",
  });
  const asked = [
    [
      "conversation_hide_asked",
      { requester_name: "Asker", reason: "sensitive" },
    ],
  ];
  expect(await told()).toEqual({
    Hider: asked,
    Owner: asked,
    Asker: [
      [
        "conversation_hide_refused",
        {
          agent_id: world.agentId,
          agent_name: await agentName(world.agentId),
          place: "dm",
          short_id: dm.sessionId.slice(0, 8),
        },
      ],
    ],
  });
});

/** What each owner's message still asks for is settled as, taken once each. */
const overs = async () => {
  const notices = createPostgresMemberNoticeStore(db);
  const all = [];
  for (let taken = 0; taken < 50; taken += 1) {
    const over = await notices.claimOver();
    if (over === null) return all;
    if (over.workspaceId === world.workspaceId) all.push(over);
  }
  throw new Error("the same messages are taken over and over");
};
const sendAsk = async (channelId: string | undefined = "D0ADMIN") => {
  const notices = createPostgresMemberNoticeStore(db);
  for (;;) {
    const claim = await notices.claim();
    if (claim === null) return;
    const asked = claim.kind === "conversation_hide_asked";
    await notices.settle(claim, {
      status: "sent",
      slackTs: asked ? "7.1" : "8.1",
      ...(channelId !== undefined && { channelId }),
    });
  }
};
const settleAs = {
  hidden: async (requestId: string) => {
    const done = await store.hide({ ...actIn(world, world.admin), requestId });
    expect(done.outcome).toBe("hidden");
  },
  refused: async (requestId: string) => {
    expect(
      await store.refuse({ ...actIn(world, world.admin), requestId }),
    ).toBe(true);
  },
  cancelled: async (requestId: string) => {
    expect(
      await store.withdraw({
        workspaceId: world.workspaceId,
        userId: idOf(world.member),
        requestId,
      }),
    ).toBe(true);
  },
};
/** A request sent to the owners as asked, and the id it has. */
const askSent = async (channelId?: string) => {
  const mine = await hidingThread(db, world, ts());
  const request = await ask(mine.sessionId);
  await sendAsk(channelId);
  return request?.id ?? "";
};
const dueNow = () =>
  db.execute(sql`
    UPDATE slack_member_notices SET next_attempt_at = now() - interval '1 second'
    WHERE workspace_id = ${world.workspaceId}::uuid`);

test.each(["hidden", "refused", "cancelled"] as const)(
  "the message that asks an owner says so once the request is %s, and once only",
  async (state) => {
    const requestId = await askSent();
    expect(await overs()).toEqual([]);
    await settleAs[state](requestId);
    // What the settling itself told people is sent, and asks for nothing.
    await sendAsk();
    const taken = await overs();
    // The owner and the primary owner, each in their own.
    expect(taken).toHaveLength(2);
    for (const over of taken) {
      expect(over).toMatchObject({
        channelId: "D0ADMIN",
        slackTs: "7.1",
        attempts: 1,
        settled: { state, requester_name: "Asker" },
      });
      await createPostgresMemberNoticeStore(db).settleOver(over, null);
    }
    await dueNow();
    expect(await overs()).toEqual([]);
  },
);

/** A conversation whose deletion another owner booked, and its booking again. */
const deletionBooked = async () => {
  const dm = await hidingDm(db, world);
  const act = () => actIn(world, world.admin);
  const hidden = await store.hide({
    ...act(),
    ref: { by: "id", id: dm.sessionId },
    reason: "other",
    keep: [],
  });
  if (hidden.outcome !== "hidden") throw new Error(hidden.outcome);
  const { hiddenId } = hidden;
  const book = async () => {
    const booked = await store.scheduleDeletion({
      ...act(),
      hiddenId,
      reason: "requested",
      memory: false,
      sessionCount: 0,
      proof: { kind: "password", passwordHash: "argon2id$placeholder" },
    });
    expect(booked).toEqual({ outcome: "done" });
  };
  await book();
  return {
    hiddenId,
    book,
    cancel: () => store.cancelDeletion({ ...act(), hiddenId }),
    shortId: dm.sessionId.slice(0, 8),
  };
};
const deletionIs = (hiddenId: string, state: "deleting" | "deleted") =>
  db.execute(sql`
    UPDATE hidden_conversations SET state = ${state},
      deleted_at = ${state === "deleted" ? sql`now()` : sql`NULL`}
    WHERE id = ${hiddenId}::uuid`);

test("the message on a booked deletion says so once it is cancelled, though it is booked anew", async () => {
  const { book, cancel, shortId } = await deletionBooked();
  await sendAsk();
  expect(await overs()).toEqual([]);
  expect(await cancel()).toEqual({ outcome: "done" });
  await Bun.sleep(5);
  await book();
  // The new booking's own message asks for what still stands.
  await sendAsk();
  const taken = await overs();
  expect(taken).toMatchObject([
    {
      kind: "conversation_deletion_scheduled",
      channelId: "D0ADMIN",
      attempts: 1,
      settled: { state: "cancelled", short_id: shortId },
    },
  ]);
  for (const over of taken) {
    await createPostgresMemberNoticeStore(db).settleOver(over, null);
  }
  await dueNow();
  expect(await overs()).toEqual([]);
});

test.each(["deleting", "deleted"] as const)(
  "the message on a booked deletion says its time came once it is %s",
  async (state) => {
    const { hiddenId, shortId } = await deletionBooked();
    await sendAsk();
    await deletionIs(hiddenId, state);
    expect(await overs()).toMatchObject([
      { settled: { state: "begun", short_id: shortId } },
    ]);
  },
);

test("the message on a booked deletion stands while a restore has only put it off", async () => {
  const { hiddenId } = await deletionBooked();
  await sendAsk();
  await db.execute(sql`
    UPDATE hidden_conversations SET delete_after = now() + interval '8 days'
    WHERE id = ${hiddenId}::uuid`);
  expect(await overs()).toEqual([]);
});

test("a booking cancelled before its message goes out is not sent", async () => {
  const { cancel } = await deletionBooked();
  expect(await cancel()).toEqual({ outcome: "done" });
  await sendAsk();
  const rows = rowsOf<{ status: string; error_code: string }>(
    await db.execute(sql`
      SELECT status, error_code FROM slack_member_notices
      WHERE workspace_id = ${world.workspaceId}::uuid
        AND kind = 'conversation_deletion_scheduled'`),
  );
  expect(rows).toEqual([{ status: "skipped", error_code: "already_settled" }]);
});

test.each([
  [
    "not the primary owner any more",
    () =>
      db.execute(sql`
        UPDATE workspaces SET primary_owner_user_id = ${idOf(world.admin)}::uuid
        WHERE id = ${world.workspaceId}::uuid`),
  ],
  [
    // The message stands with the account it was sent to.
    "at another account",
    () =>
      db.execute(sql`
        UPDATE linked_accounts SET external_user_id = 'U0MOVED'
        WHERE user_id = ${idOf(world.primaryOwner)}::uuid`),
  ],
  ["disabled", () => disable(idOf(world.primaryOwner))],
  ["kept from signing in", () => block(idOf(world.primaryOwner))],
])(
  "[보안] who is %s has their message on a booked deletion left as it was",
  async (_, change) => {
    const { cancel } = await deletionBooked();
    await sendAsk();
    await change();
    expect(await cancel()).toEqual({ outcome: "done" });
    expect(await overs()).toEqual([]);
    expect(await standing()).toBe(0);
  },
);

/** How many messages of this workspace still wait for an edit. */
const standing = async () =>
  rowsOf<{ count: number }>(
    await db.execute(sql`
      SELECT count(*)::int AS count FROM slack_member_notices
      WHERE workspace_id = ${world.workspaceId}::uuid
        AND standing_channel_id IS NOT NULL`),
  )[0]?.count;
// A trigger lets nobody leave a workspace without its primary owner.
const evenAsPrimary = (change: SQL) =>
  db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await tx.execute(change);
  });
const disable = (id: string) =>
  evenAsPrimary(
    sql`UPDATE memberships SET disabled_at = now() WHERE user_id = ${id}::uuid`,
  );
const block = (id: string) =>
  evenAsPrimary(sql`
    UPDATE memberships SET blocked_at = now(), blocked_via = 'slack'
    WHERE user_id = ${id}::uuid`);

test("[보안] a message on a booked deletion that names none says it is settled alone", async () => {
  const { cancel } = await deletionBooked();
  await sendAsk();
  expect(await cancel()).toEqual({ outcome: "done" });
  await db.execute(sql`
    UPDATE receipts SET result = result - 'name_id'
    WHERE operation = 'schedule_conversation_deletion'`);
  expect(await overs()).toMatchObject([
    { kind: "conversation_deletion_scheduled", settled: null },
  ]);
});

test("an edit whose pass died, or that has to wait, is taken again once it is due", async () => {
  await settleAs.refused(await askSent());
  const notices = createPostgresMemberNoticeStore(db);
  const [first] = await overs();
  if (first === undefined) throw new Error("nothing was taken");
  await dueNow();
  const again = await overs();
  expect(again.map((over) => over.attempts)).toEqual([2, 2]);
  // The pass thought dead answers after all: the later try holds the row.
  await notices.settleOver(first, null);
  await dueNow();
  const third = await overs();
  expect(third.map((over) => over.attempts)).toEqual([3, 3]);
  for (const over of third) await notices.settleOver(over, 60_000);
  expect(await overs()).toEqual([]);
});

test("a message a build before the column sent stays as it is", async () => {
  const requestId = await askSent();
  await db.execute(sql`
    UPDATE slack_member_notices SET standing_channel_id = NULL
    WHERE workspace_id = ${world.workspaceId}::uuid`);
  await settleAs.refused(requestId);
  expect(await overs()).toEqual([]);
});

test("a request settled before its message goes out is not sent to the owners", async () => {
  const mine = await hidingThread(db, world, ts());
  const request = await ask(mine.sessionId);
  await settleAs.cancelled(request?.id ?? "");
  await sendAsk();
  const rows = rowsOf<{ status: string; error_code: string }>(
    await db.execute(sql`
      SELECT status, error_code FROM slack_member_notices
      WHERE workspace_id = ${world.workspaceId}::uuid`),
  );
  expect(rows).toEqual(
    Array(2).fill({ status: "skipped", error_code: "already_settled" }),
  );
});

test("[보안] who may not settle a request any more has the message left as it was, and whoever may is told", async () => {
  const change = {
    "no longer an owner": (id: string) =>
      db.execute(
        sql`UPDATE memberships SET role = 'member' WHERE user_id = ${id}::uuid`,
      ),
    "out of the workspace": disable,
    "kept from signing in": block,
    "at another account": (id: string) =>
      db.execute(
        sql`UPDATE linked_accounts SET external_user_id = 'U0OTHER' WHERE user_id = ${id}::uuid`,
      ),
  };
  const left = await Promise.all(
    Object.keys(change).map(async (name) =>
      named(await person(db, world.workspaceId, "owner"), name),
    ),
  );
  const requestId = await askSent();
  for (const [at, make] of Object.values(change).entries()) {
    await make(idOf(left[at] as Caller));
  }
  await settleAs.refused(requestId);
  expect(await overs()).toMatchObject(
    Array(2).fill({ settled: { state: "refused", requester_name: "Asker" } }),
  );
  expect(await standing()).toBe(2);
});
