import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { markDeletionsReplayed, servedBy } from "../memory/deletion-replay.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  linkedAccounts,
  receipts,
  sessionShares,
  slackApps,
  slackMemberNotices,
} from "../schema.ts";
import { sessionHidingOf } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  allowCodeChannels,
  begunWork,
  moveWork,
} from "../testing/code-channel-hiding.ts";
import {
  actIn,
  aloneInThread,
  askedInSlack,
  besideAgent,
  copyOf,
  deletedBy,
  HIDING_CHANNEL,
  HIDING_TEAM,
  type HidingTopic,
  type HidingWorld,
  hiddenBy,
  hidingDm,
  hidingTeamTalk,
  hidingThread,
  hidingWorld,
  openedSession,
  shareWith,
} from "../testing/hiding.ts";
import { idOf, person } from "../testing/people.ts";
import { restartBookedDeletions } from "./booked-deletions.ts";
import { createPostgresConversationHiding } from "./conversation-hiding.ts";
import { createPostgresMemberNoticeStore } from "./member-notices.ts";
import {
  registerSlackInstallation,
  verifySlackInstallation,
} from "./slack-installations.ts";
import { recordSlackPostAuthors } from "./slack-post-authors.ts";
import { settleDeletionNotices } from "./system-notices.ts";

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
  await named(world.admin, "Admin");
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
    externalUserId: slackIdOf(who),
    verifiedVia: "slack_oidc",
    verifiedAt: new Date(),
  });
  return who;
}
const slackIdOf = (who: Caller) => `U${idOf(who).slice(0, 8).toUpperCase()}`;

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

/** All that waits is sent, each message in the person's own channel. */
async function sendAll() {
  const notices = createPostgresMemberNoticeStore(db);
  for (;;) {
    const claim = await notices.claim();
    if (claim === null) return;
    await notices.settle(claim, {
      status: "sent",
      slackTs: "7.1",
      channelId: "D0OWNER",
    });
  }
}

const ts = () => `${1_700_000_000 + Math.floor(Math.random() * 1e8)}.000100`;

const hide = (id: string, by = world.admin) => hiddenBy(db, world, by, id);
const book = (id: string, by = world.admin) => deletedBy(db, world, by, id);
const cancel = async (hiddenId: string, by = world.admin) =>
  expect(await store.cancelDeletion({ ...actIn(world, by), hiddenId })).toEqual(
    { outcome: "done" },
  );

/** What a notice says of a conversation: no title, no name of who spoke. */
const at = async (
  { agentId } = world,
  place: "thread" | "dm" | "web",
  id: string,
) => ({
  agent_id: agentId,
  agent_name: await agentName(agentId),
  place,
  in_slack: place === "thread",
  short_id: id.slice(0, 8),
});

/** The same to an owner, who is told nothing of what stands in Slack. */
const toOwner = ({ in_slack: _, ...facts }: Awaited<ReturnType<typeof at>>) =>
  facts;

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
  await hide(work.sessionId);
  expect((await told()).Caller).toEqual([
    ["conversation_hidden_yours", await at(beside, "thread", theirs.topicId)],
  ]);
});

/**
 * A thread two agents answered in, with a session of it carried on in the
 * open and another by one person for themselves, and one who only wrote there.
 */
async function busyThread() {
  const threadTs = ts();
  const mine = await hidingThread(db, world, threadTs);
  await hidingThread(db, world, threadTs, world.admin);
  const owners = await hidingThread(db, world, threadTs, world.primaryOwner);
  const beside = await besideAgent(db, world);
  const theirs = await hidingThread(
    db,
    beside,
    threadTs,
    await member("Other"),
  );
  const copy = await copyOf(db, world, mine.sessionId, await member("Copier"));
  const alone = await member("Alone");
  const kept = await copyOf(
    db,
    world,
    mine.sessionId,
    alone,
    (await hidingDm(db, world, alone)).conversationId,
  );
  await recordSlackPostAuthors(db, world.workspaceId, [
    {
      place: { teamId: HIDING_TEAM, channelId: HIDING_CHANNEL, ts: ts() },
      writer: { kind: "slack_user", id: slackIdOf(await member("Poster")) },
    },
  ]);
  await hidingThread(db, world, ts(), await member("Elsewhere"));
  return { mine, owners, beside, theirs, copy, kept };
}

test("a hiding is told once to everyone else who spoke in what it took, each by what they had", async () => {
  const { mine, owners, beside, theirs, copy } = await busyThread();
  await hide(mine.sessionId);
  expect(await told()).toEqual({
    Asker: [
      ["conversation_hidden_yours", await at(world, "thread", mine.sessionId)],
    ],
    // The primary owner spoke there too: no other owner is told.
    Owner: [
      [
        "conversation_hidden_yours",
        await at(world, "thread", owners.sessionId),
      ],
    ],
    Other: [
      [
        "conversation_hidden_yours",
        await at(beside, "thread", theirs.sessionId),
      ],
    ],
    Copier: [["conversation_hidden_yours", await at(world, "web", copy)]],
  });
});

test.each([
  ["in sight", false],
  ["hidden", true],
] as const)(
  "a deletion is told once to everyone who spoke in any of it and to the primary owner, and calling it off to the same, as it was before: %s",
  async (_how, before) => {
    const { mine, beside, theirs, copy, kept } = await busyThread();
    if (before) {
      await hide(mine.sessionId);
      await db.execute(sql`DELETE FROM slack_member_notices`);
    }
    const hiddenId = await book(mine.sessionId);
    const delete_after = expect.any(String);
    const yours = async (...of: Parameters<typeof at>) => [
      [
        "conversation_deletion_scheduled_yours",
        { ...(await at(...of)), delete_after },
      ],
    ];
    expect(await told()).toEqual({
      Owner: [
        [
          "conversation_deletion_scheduled",
          {
            ...toOwner(await at(world, "thread", mine.sessionId)),
            hidden_id: hiddenId,
            booker_name: "Admin",
            booker_id: idOf(world.admin),
            requester_name: null,
            reason: "personal_data",
            reason_written: false,
            delete_after,
          },
        ],
      ],
      Asker: await yours(world, "thread", mine.sessionId),
      Other: await yours(beside, "thread", theirs.sessionId),
      Copier: await yours(world, "web", copy),
      // Of theirs alone: nothing names what it came from.
      Alone: await yours(world, "web", kept),
    });
    await sendAll();
    await cancel(hiddenId, world.primaryOwner);
    const agentOf = async ({ agentId } = world) => ({
      agent_id: agentId,
      agent_name: await agentName(agentId),
    });
    // Who called it off is never told to who spoke there.
    const off = async (
      short: string,
      { returned = !before, of = world } = {},
    ) => ({
      hidden_id: null,
      short_id: short.slice(0, 8),
      told_as: "speaker",
      ...(returned ? { returned } : {}),
      ...(await agentOf(of)),
    });
    const cancelled = (facts: object) => [
      ["conversation_deletion_cancelled", facts],
    ];
    // What was sent says nothing more once it is.
    await db.execute(sql`DELETE FROM slack_member_notices WHERE facts = '{}'`);
    expect(await told()).toEqual({
      Admin: cancelled({
        ...(await off(mine.sessionId)),
        hidden_id: before ? hiddenId : null,
        told_as: "booker",
        by_id: idOf(world.primaryOwner),
      }),
      Asker: cancelled(await off(mine.sessionId)),
      Other: cancelled(
        await off(theirs.sessionId, { of: { ...world, ...beside } }),
      ),
      Copier: cancelled(await off(copy)),
      // Whoever hid the thread had left theirs out.
      Alone: cancelled(await off(kept, { returned: true })),
    });
    // What the console lists of it says the same.
    const listed = rowsOf<{ name: string; returned: boolean }>(
      await db.execute(sql`
        SELECT u.display_name AS name, (n.facts -> 'returned')::boolean AS returned
        FROM system_notices n JOIN users u ON u.id = n.user_id
        WHERE n.workspace_id = ${world.workspaceId}::uuid
          AND n.kind IN ('conversation_deletion', 'your_conversation_deletion')
          AND n.facts ->> 'state' = 'cancelled'`),
    );
    expect(
      Object.fromEntries(listed.map(({ name, returned }) => [name, returned])),
    ).toEqual({
      Owner: !before,
      Asker: !before,
      Other: !before,
      Copier: !before,
      Alone: true,
    });
  },
);

test.each([
  ["on the web alone", false],
  ["in Slack", true],
] as const)(
  "a person's own hiding of their 1:1 %s is told to nobody, and an owner's deletion of it to them and the primary owner",
  async (_where, in_slack) => {
    const dm = await hidingDm(db, world);
    if (in_slack) await askedInSlack(db, world, dm);
    await hide(dm.sessionId, world.member);
    expect(await told()).toEqual({});
    await book(dm.sessionId);
    expect(await told()).toMatchObject({
      Asker: [
        ["conversation_deletion_scheduled_yours", { place: "dm", in_slack }],
      ],
      Owner: [["conversation_deletion_scheduled", { booker_name: "Admin" }]],
    });
    expect(Object.keys(await told()).sort()).toEqual(["Asker", "Owner"]);
  },
);

test("a person who tries to hide their 1:1 while its deletion is booked is told when it is, changes nothing, and is told once it is called off", async () => {
  const dm = await hidingDm(db, world);
  const hiddenId = await book(dm.sessionId);
  await sendAll();
  const mine = { ...actIn(world, world.member), hiddenId };
  const booked = await store.find(mine);
  const counts = async () => [
    await db.$count(receipts),
    await db.$count(slackMemberNotices),
  ];
  const before = await counts();
  expect(
    await store.hide({
      ...actIn(world, world.member),
      ref: { by: "id", id: dm.sessionId },
    }),
  ).toEqual({
    outcome: "booked",
    hiddenId,
    deleteAfter: booked?.deleteAfter as Date,
  });
  expect(await store.find(mine)).toEqual(booked);
  expect(await counts()).toEqual(before);
  await cancel(hiddenId);
  await db.execute(sql`DELETE FROM slack_member_notices WHERE facts = '{}'`);
  expect(await told()).toMatchObject({
    Asker: [["conversation_deletion_cancelled", { returned: true }]],
  });
  // As before the booking: in sight, whatever they tried since.
  expect(await sessionHidingOf(db, dm.sessionId)).toBeNull();
});

test("the deletion of a session no owner sees is told to who spoke in it and the primary owner, and not to who only reads it", async () => {
  const id = await openedSession(db, world, world.member, null);
  await shareWith(db, id, { people: [await member("Reader")] });
  const hiddenId = await book(id);
  const name = await at(world, "web", id);
  expect(await told()).toMatchObject({
    Asker: [["conversation_deletion_scheduled_yours", { ...name }]],
    Owner: [["conversation_deletion_scheduled", toOwner(name)]],
  });
  expect(Object.keys(await told()).sort()).toEqual(["Asker", "Owner"]);
  await sendAll();
  await cancel(hiddenId, world.primaryOwner);
  expect(((await told()).Asker as unknown[]).at(-1)).toEqual([
    "conversation_deletion_cancelled",
    {
      hidden_id: null,
      short_id: name.short_id,
      returned: true,
      told_as: "speaker",
      agent_id: name.agent_id,
      agent_name: name.agent_name,
    },
  ]);
});

test("the deletion of a thread by the session one person alone sees there is told to everyone who spoke in the thread", async () => {
  const threadTs = ts();
  const asked = await hidingThread(db, world, threadTs);
  const alone = await aloneInThread(db, world, await member("Alone"), threadTs);
  await book(alone);
  expect(await told()).toMatchObject({
    Asker: [
      [
        "conversation_deletion_scheduled_yours",
        { short_id: asked.sessionId.slice(0, 8) },
      ],
    ],
    Alone: [
      [
        "conversation_deletion_scheduled_yours",
        { short_id: alone.slice(0, 8) },
      ],
    ],
    Owner: [["conversation_deletion_scheduled", { place: "thread" }]],
  });
});

test("the primary owner's own booking and calling off are told to who spoke there alone", async () => {
  const dm = await hidingDm(db, world);
  const hiddenId = await book(dm.sessionId, world.primaryOwner);
  await sendAll();
  await cancel(hiddenId, world.primaryOwner);
  const { Asker, ...others } = await told();
  expect(others).toEqual({});
  expect((Asker as [string][]).map(([kind]) => kind)).toEqual([
    "conversation_deletion_scheduled_yours",
    "conversation_deletion_cancelled",
  ]);
});

test("who asked by their own key is told as having spoken", async () => {
  const mine = await hidingThread(db, world, ts());
  const keeper = await member("Keeper");
  const theirs = await copyOf(db, world, mine.sessionId, keeper);
  await db.execute(sql`
    UPDATE turns SET requester_kind = 'api_key',
      requester_id = ${randomUUID()}
    WHERE session_id = ${theirs}::uuid`);
  await hide(mine.sessionId);
  expect((await told()).Keeper).toEqual([
    ["conversation_hidden_yours", await at(world, "web", theirs)],
  ]);
});

test("[보안] somebody else's private session is not named to who only wrote in the thread", async () => {
  const threadTs = ts();
  const theirs = await hidingThread(db, world, threadTs, await member("Other"));
  await db.insert(sessionShares).values({
    sessionId: theirs.sessionId,
    ownerId: world.workspaceId,
    workspaceId: world.workspaceId,
    scope: "private",
  });
  const mine = await hidingThread(db, world, threadTs);
  await db.execute(sql`
    DELETE FROM conversation_turn_sessions
    WHERE session_id = ${mine.sessionId}::uuid`);
  await hide(theirs.topicId);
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
  "work a %s handed on: a notice names the agent its person spoke with",
  async (by) => {
    const mine = await hidingThread(db, world, ts());
    await hide(await handedOn(mine, by));
    expect((await told()).Asker).toEqual([
      ["conversation_hidden_yours", await at(world, "thread", mine.sessionId)],
    ]);
  },
);

test("a thread that opened nothing but handed work is named by itself", async () => {
  const mine = await hidingThread(db, world, ts());
  const work = await handedOn(mine, "thread");
  await db.execute(sql`
    DELETE FROM conversation_turn_sessions
    WHERE session_id = ${mine.sessionId}::uuid`);
  await book(work);
  const name = await at(world, "thread", mine.topicId);
  expect(await told()).toMatchObject({
    Asker: [["conversation_deletion_scheduled_yours", { ...name }]],
    Owner: [["conversation_deletion_scheduled", toOwner(name)]],
  });
});

test("handed work whose conversation is gone is still hidden by its own session", async () => {
  const mine = await hidingThread(db, world, ts());
  const work = await handedOn(mine, "thread");
  await db.execute(sql`
    DELETE FROM agent_handoffs WHERE receiver_session_id = ${work}::uuid`);
  const [doer] = rowsOf<{ agent_id: string }>(
    await db.execute(sql`
      SELECT r.agent_id::text FROM sessions s
      JOIN agent_releases r ON r.id = s.agent_release_id
      WHERE s.id = ${work}::uuid`),
  );
  const { workspaceId } = world;
  const seeing = { workspaceId, agentId: doer?.agent_id ?? "" };
  expect(await hiddenBy(db, seeing, world.admin, work)).toBeString();
});

test("a closed team's talk is named as one on the web, and its people are told it is as it was once the deletion is called off", async () => {
  const [team] = rowsOf<{ id: string }>(
    await db.execute(sql`
      INSERT INTO member_teams (id, workspace_id, name)
      VALUES (gen_random_uuid(), ${world.workspaceId}::uuid, 'former team')
      RETURNING id::text`),
  );
  const talk = await hidingTeamTalk(db, world, { teamId: team?.id ?? "" });
  const hiddenId = await book(talk.topicId);
  const name = await at(world, "web", talk.sessionId);
  expect(await told()).toMatchObject({
    Asker: [["conversation_deletion_scheduled_yours", { ...name }]],
    Owner: [["conversation_deletion_scheduled", toOwner(name)]],
  });
  await sendAll();
  await cancel(hiddenId, world.primaryOwner);
  const calledOff = (as: object) => [
    "conversation_deletion_cancelled",
    {
      hidden_id: null,
      short_id: name.short_id,
      returned: true,
      agent_id: name.agent_id,
      agent_name: name.agent_name,
      ...as,
    },
  ];
  const { Asker, Admin } = await told();
  expect([(Asker as unknown[]).at(-1), Admin]).toEqual([
    calledOff({ told_as: "speaker" }),
    [calledOff({ told_as: "booker", by_id: idOf(world.primaryOwner) })],
  ]);
});

test("the primary owner alone is told once of the booked deletions counted anew", async () => {
  await db.execute(sql`DELETE FROM hidden_conversations`);
  for (let one = 0; one < 2; one += 1) {
    await book((await hidingThread(db, world, ts())).sessionId);
  }
  await db.execute(sql`DELETE FROM slack_member_notices`);
  await db.execute(sql`
    UPDATE hidden_conversations SET delete_after = now() + interval '2 days'`);
  expect(await restartBookedDeletions(db, [])).toBe(2);
  // What the console lists of each says the day it is carried out now.
  const days = rowsOf<{ kind: string; right: boolean }>(
    await db.execute(sql`
      SELECT n.kind, bool_and((n.facts ->> 'at')::timestamptz = h.delete_after
        AND h.delete_after > now() + interval '6 days') AS right
      FROM system_notices n JOIN hidden_conversations h
        ON h.id::text = split_part(n.source_key, ':', 2)
      GROUP BY n.kind ORDER BY n.kind`),
  );
  expect(days).toEqual([
    { kind: "conversation_deletion", right: true },
    { kind: "your_conversation_deletion", right: true },
  ]);
  await markDeletionsReplayed(db, await servedBy(db));
  expect(await restartBookedDeletions(db, [])).toBe(0);
  expect(await told()).toEqual({
    Owner: [["conversation_deletions_released", { count: 2 }]],
  });
});

test("[보안] a notice names the agent to who may see it as it is sent, and to nobody else", async () => {
  // Another test's may still wait: only this world's are looked at.
  await db.execute(sql`DELETE FROM slack_member_notices`);
  await book((await hidingThread(db, world, ts())).sessionId);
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
    conversation_deletion_scheduled: name,
    conversation_deletion_scheduled_yours: name,
  });
  // Since it was booked, the agent became one its own people alone see.
  await db.execute(sql`
    INSERT INTO agent_usage (agent_id, workspace_id, scope)
    VALUES (${world.agentId}::uuid, ${world.workspaceId}::uuid, 'private')`);
  expect(await sent()).toEqual({
    conversation_deletion_scheduled: name,
    conversation_deletion_scheduled_yours: null,
  });
});

/** What each message on a deletion says now that it is over, taken once each. */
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
const byKind = (all: Awaited<ReturnType<typeof overs>>) =>
  [...all].sort((a, b) => a.notice.kind.localeCompare(b.notice.kind));
const dueNow = () =>
  db.execute(sql`
    UPDATE slack_member_notices SET next_attempt_at = now() - interval '1 second'
    WHERE workspace_id = ${world.workspaceId}::uuid`);

/** A 1:1 whose deletion an owner booked, not told of yet. */
const deletionBooked = async () => {
  const { sessionId } = await hidingDm(db, world);
  const hiddenId = await book(sessionId);
  return { sessionId, hiddenId, shortId: sessionId.slice(0, 8) };
};

test("the message on a booked deletion says so once it is cancelled, though it is booked anew", async () => {
  const { hiddenId, sessionId, shortId } = await deletionBooked();
  await sendAll();
  expect(await overs()).toEqual([]);
  await cancel(hiddenId);
  await Bun.sleep(5);
  await book(sessionId);
  // The new booking's own message asks for what still stands.
  await sendAll();
  const taken = await overs();
  const edit = { channelId: "D0OWNER", slackTs: "7.1", attempts: 1 };
  const facts = { state: "cancelled", returned: true, talk: { id: shortId } };
  expect(byKind(taken)).toMatchObject([
    {
      ...edit,
      notice: {
        kind: "conversation_deletion",
        facts: { ...facts, over: { name: "Admin" } },
      },
    },
    { ...edit, notice: { kind: "your_conversation_deletion", facts } },
  ]);
  // Who spoke there is not told who called it off.
  expect(byKind(taken)[1]?.notice.facts).not.toHaveProperty("over");
  for (const over of taken) {
    await createPostgresMemberNoticeStore(db).settleOver(over, null);
  }
  await dueNow();
  expect(await overs()).toEqual([]);
});

test("the message on a booked deletion says so once it is deleted, and not while it still is being", async () => {
  const { hiddenId, shortId } = await deletionBooked();
  await sendAll();
  await db.execute(sql`
    UPDATE hidden_conversations SET state = 'deleting'
    WHERE id = ${hiddenId}::uuid`);
  expect(await overs()).toEqual([]);
  const at = new Date();
  const { workspaceId } = world;
  await settleDeletionNotices(
    db,
    { workspaceId, hiddenId },
    { state: "deleted", at },
  );
  const facts = {
    state: "deleted",
    at: at.toISOString(),
    talk: { id: shortId },
  };
  expect(byKind(await overs())).toMatchObject([
    { notice: { kind: "conversation_deletion", facts } },
    { notice: { kind: "your_conversation_deletion", facts } },
  ]);
});

test("the message on a booked deletion stands while a restore has only put it off", async () => {
  const { hiddenId } = await deletionBooked();
  await sendAll();
  await db.execute(sql`
    UPDATE hidden_conversations SET delete_after = now() + interval '8 days'
    WHERE id = ${hiddenId}::uuid`);
  expect(await overs()).toEqual([]);
});

test("a booking cancelled before its messages go out is told to nobody, nor that it was cancelled", async () => {
  const { hiddenId } = await deletionBooked();
  await cancel(hiddenId);
  await sendAll();
  const rows = rowsOf<{ kind: string; status: string; error_code: string }>(
    await db.execute(sql`
      SELECT kind, status, error_code FROM slack_member_notices
      WHERE workspace_id = ${world.workspaceId}::uuid ORDER BY kind`),
  );
  const skipped = { status: "skipped", error_code: "already_settled" };
  expect(rows).toEqual([
    { kind: "conversation_deletion_scheduled", ...skipped },
    { kind: "conversation_deletion_scheduled_yours", ...skipped },
  ]);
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
  ["disabled", () => evenAsPrimary(sql`disabled_at = now()`)],
  [
    "kept from signing in",
    () => evenAsPrimary(sql`blocked_at = now(), blocked_via = 'slack'`),
  ],
])(
  "[보안] who is %s has their message on a booked deletion left as it was",
  async (_, change) => {
    const { hiddenId } = await deletionBooked();
    await sendAll();
    await change();
    await cancel(hiddenId);
    expect((await overs()).map(({ notice }) => notice.kind)).toEqual([
      "your_conversation_deletion",
    ]);
    expect(await ownersStanding()).toBe(0);
  },
);

/** How many of the primary owner's messages here still wait for an edit. */
const ownersStanding = async () =>
  rowsOf<{ count: number }>(
    await db.execute(sql`
      SELECT count(*)::int AS count FROM slack_member_notices
      WHERE workspace_id = ${world.workspaceId}::uuid
        AND kind = 'conversation_deletion_scheduled'
        AND standing_channel_id IS NOT NULL`),
  )[0]?.count;
// A trigger lets nobody leave a workspace without its primary owner.
const evenAsPrimary = (change: SQL) =>
  db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await tx.execute(sql`UPDATE memberships SET ${change}
      WHERE user_id = ${idOf(world.primaryOwner)}::uuid`);
  });

test("the primary owner's message from a release that listed nothing is changed all the same", async () => {
  const { hiddenId, shortId } = await deletionBooked();
  await sendAll();
  await db.execute(sql`DELETE FROM system_notices`);
  await cancel(hiddenId);
  await createPostgresMemberNoticeStore(db).collect(50);
  expect(byKind(await overs())).toMatchObject([
    {
      notice: {
        kind: "conversation_deletion",
        facts: {
          state: "cancelled",
          by: { name: "Admin" },
          talk: { id: shortId },
        },
      },
    },
  ]);
});

test("an edit whose pass died, or that has to wait, is taken again once it is due", async () => {
  const { hiddenId } = await deletionBooked();
  await sendAll();
  await cancel(hiddenId);
  const notices = createPostgresMemberNoticeStore(db);
  const first = await overs();
  expect(first.map((over) => over.attempts)).toEqual([1, 1]);
  await dueNow();
  const again = await overs();
  expect(again.map((over) => over.attempts)).toEqual([2, 2]);
  // The pass thought dead answers after all: the later try holds the rows.
  for (const over of first) await notices.settleOver(over, null);
  await dueNow();
  const third = await overs();
  expect(third.map((over) => over.attempts)).toEqual([3, 3]);
  for (const over of third) await notices.settleOver(over, 60_000);
  expect(await overs()).toEqual([]);
});

test("a message a build before the column sent stays as it is", async () => {
  const { hiddenId } = await deletionBooked();
  await sendAll();
  await db.execute(sql`
    UPDATE slack_member_notices SET standing_channel_id = NULL
    WHERE workspace_id = ${world.workspaceId}::uuid`);
  await cancel(hiddenId);
  expect(await overs()).toEqual([]);
});
