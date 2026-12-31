import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { UserLocale } from "@werft-ai/contracts";
import type { Caller, HidingRef } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { applyDeletionRecords } from "../apply-deletion-records.ts";
import { createPostgresDirectMessageReadStore } from "../conversations/direct-message-reads.ts";
import {
  createPostgresPushTargets,
  createPostgresSessionControl,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessionHidingOf } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { deletionBucket } from "../testing/deletion-bucket.ts";
import { deliverTurn, testWorkerGateway } from "../testing/gateway.ts";
import {
  actIn,
  besideAgent,
  carriedOn,
  copyOf,
  HIDING_CHANNEL,
  HIDING_TEAM,
  type HidingWorld,
  hidingDm,
  hidingThread,
  hidingWorld,
  openedSession,
} from "../testing/hiding.ts";
import { confirmExecutionGone } from "../testing/launches.ts";
import { idOf, person } from "../testing/people.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import {
  claimLaunch,
  executionRow,
  sampleAppCatalog,
  sendInput,
  sessionRow,
} from "../testing/sessions.ts";
import {
  makeFixtureRelease,
  releaseAgent,
  TEST_MODEL,
} from "../testing/spec-pins.ts";
import { createPostgresConversationHiding } from "./conversation-hiding.ts";
import { sessionHeld } from "./emergency-stop-hold.ts";
import { endHiddenPost } from "./hidden-threads.ts";
import { createPostgresHideAskReader } from "./notice-locale.ts";
import { createPostgresSlackFinishTells } from "./slack-finish-tells.ts";
import { recordSlackPostAuthors } from "./slack-post-authors.ts";
import { slackRequestMarksDue } from "./slack-request-marks.ts";

let client: PGlite;
let db: Database;
let world: HidingWorld;
let store: ReturnType<typeof createPostgresConversationHiding>;
let tick = 0;

const thread = () => {
  tick += 1;
  return `17000000${String(tick).padStart(2, "0")}.000100`;
};
const byId = (id: string): HidingRef => ({ by: "id", id });

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  store = createPostgresConversationHiding(db, "disabled");
}, 120_000);
afterAll(() => client.close());
beforeEach(async () => {
  world = await hidingWorld(db);
});

/** Hidden by `by`, the world's owner unless told. */
async function hide(
  ref: HidingRef,
  by: Caller = world.admin,
  keep: string[] = [],
  of = world,
) {
  const hidden = await store.hide({
    ...actIn(of, by),
    ref,
    reason: "sensitive",
    keep,
  });
  if (hidden.outcome !== "hidden") throw new Error(hidden.outcome);
  return hidden;
}

const hiddenNow = async (...ids: string[]) => {
  const found = await Promise.all(ids.map((id) => sessionHidingOf(db, id)));
  return found.map((hiding) => hiding !== null);
};

const one = async <T>(statement: ReturnType<typeof sql>) =>
  rowsOf<T>(await db.execute(statement))[0];

/** The two ways a session is opened with what another holds. */
const COPIED = [
  ["forked", copyOf],
  ["carried on", carriedOn],
] as const;

describe("what is hidden with a conversation", () => {
  test("every agent's session of the thread, and every copy of one, from any of its sessions", async () => {
    const ts = thread();
    const mine = await hidingThread(db, world, ts);
    const beside = await besideAgent(db, world);
    const theirs = await hidingThread(db, beside, ts);
    const another = await hidingThread(db, world, thread());
    const copies = new Map<string, string>();
    for (const [first, open] of COPIED) {
      const copy = await open(db, world, mine.sessionId, world.admin);
      copies.set(copy, first);
      for (const [then, openAgain] of COPIED) {
        copies.set(
          await openAgain(db, world, copy, world.admin),
          `${first}, then ${then}`,
        );
      }
    }

    await hide(byId(theirs.sessionId), world.primaryOwner);

    expect(
      await hiddenNow(mine.sessionId, theirs.sessionId, another.sessionId),
    ).toEqual([true, true, false]);
    const shown: string[] = [];
    for (const [id, how] of copies) {
      if ((await sessionHidingOf(db, id)) === null) shown.push(how);
    }
    expect(shown).toEqual([]);
  });

  test.each(COPIED)(
    "a copy %s is left out when the owner sees it, and one they do not see goes with the rest unsaid",
    async (_, open) => {
      const mine = await hidingThread(db, world, thread());
      const seen = await open(db, world, mine.sessionId, world.admin);
      const dm = await hidingDm(db, world);
      const unseen = await open(
        db,
        world,
        mine.sessionId,
        world.member,
        dm.conversationId,
      );
      const beneath = await open(db, world, seen, world.admin);

      const before = await store.preview({
        ...actIn(world, world.admin),
        ref: byId(mine.sessionId),
      });
      if (before.outcome !== "found") throw new Error(before.outcome);
      expect(before.conversation?.sessions.map((s) => s.id)).toEqual([
        mine.sessionId,
        seen,
        beneath,
      ]);
      const { hiddenId } = await hide(byId(mine.sessionId), world.admin, [
        seen,
        unseen,
      ]);

      expect(await hiddenNow(seen, unseen, beneath)).toEqual([
        false,
        true,
        true,
      ]);
      await store.restore({ ...actIn(world, world.admin), hiddenId });
      expect(await hiddenNow(seen, unseen, beneath)).toEqual([
        false,
        false,
        false,
      ]);
    },
  );

  test("a session no thread holds is hidden alone, and so is a DM's topic", async () => {
    const alone = await openedSession(db, world, world.member, null);
    const [first, second] = [
      await hidingDm(db, world),
      await hidingDm(db, world),
    ];
    const { hiddenId } = await hide(byId(alone));
    await hide(byId(first.topicId), world.primaryOwner);
    expect(await hiddenNow(alone, first.sessionId, second.sessionId)).toEqual([
      true,
      true,
      false,
    ]);
    // An owner who sees that session brings it back.
    expect(
      await store.restore({ ...actIn(world, world.admin), hiddenId }),
    ).toEqual({ outcome: "done" });
  });

  test("nothing of it is changed but what was still to run, and restoring shows it as it was", async () => {
    const mine = await hidingThread(db, world, thread());
    await db.execute(
      sql`UPDATE turns SET status = 'completed' WHERE session_id = ${mine.sessionId}::uuid`,
    );
    const rows = () =>
      one<{ words: string }>(sql`
        SELECT (SELECT string_agg(t.message, '|') FROM turns t
            WHERE t.session_id = ${mine.sessionId}::uuid)
          || (SELECT ct.answer_text || ct.state FROM conversation_turns ct
            WHERE ct.id = ${mine.turnId}::uuid)
          || (SELECT count(*) FROM session_shares) AS words`);
    const before = await rows();
    const { hiddenId } = await hide(byId(mine.sessionId));
    expect(await rows()).toEqual(before);
    expect(
      await store.restore({ ...actIn(world, world.admin), hiddenId }),
    ).toEqual({ outcome: "done" });
    expect(await rows()).toEqual(before);
    expect(await hiddenNow(mine.sessionId)).toEqual([false]);
    await sendInput(db, world.member, mine.sessionId, "go on");
  });

  test("a session hidden with another conversation too stays hidden when one is restored", async () => {
    const mine = await hidingThread(db, world, thread());
    const copy = await copyOf(db, world, mine.sessionId, world.admin);
    await hide(byId(copy));
    const { hiddenId } = await hide(byId(mine.sessionId));
    await store.restore({ ...actIn(world, world.admin), hiddenId });
    expect(await hiddenNow(mine.sessionId, copy)).toEqual([false, true]);
  });
});

describe("what was still to run", () => {
  test("a queued session never runs, a wait on a turn ends, and restoring starts neither", async () => {
    const mine = await hidingThread(db, world, thread());
    await db.execute(sql`
      UPDATE conversation_turns SET state = 'running', ended_at = NULL,
        decision = NULL, answer_text = NULL WHERE id = ${mine.turnId}::uuid`);
    const { hiddenId } = await hide(byId(mine.sessionId));
    const state = () =>
      one(sql`
        SELECT (SELECT ct.state || ':' || ct.end_reason
            FROM conversation_turns ct WHERE ct.id = ${mine.turnId}::uuid) AS turn,
          (SELECT string_agg(t.status::text, ',') FROM turns t
            WHERE t.session_id = ${mine.sessionId}::uuid) AS turns,
          (SELECT count(*)::int FROM unassigned_sessions u
            WHERE u.session_id = ${mine.sessionId}::uuid) AS launches`);
    const stopped = {
      turn: "no_decision:interrupted",
      turns: "cancelled",
      launches: 0,
    };
    expect(await state()).toEqual(stopped);
    expect(await sessionHeld(db, mine.sessionId)).toBe(true);
    await store.restore({ ...actIn(world, world.admin), hiddenId });
    expect(await state()).toEqual(stopped);
    expect(await sessionHeld(db, mine.sessionId)).toBe(false);
  });

  test("its session pushes nothing while it is hidden", async () => {
    const mine = await hidingThread(db, world, thread());
    const stopped = async () =>
      (
        await createPostgresPushTargets(db).findSession(
          world.workspaceId,
          mine.sessionId,
        )
      )?.stopped;
    expect(await stopped()).toBe(false);
    const { hiddenId } = await hide(byId(mine.sessionId));
    expect(await stopped()).toBe(true);
    await store.restore({ ...actIn(world, world.admin), hiddenId });
    expect(await stopped()).toBe(false);
  });

  test("what its session had to say of a push or anything else is not posted, written before the hiding or after", async () => {
    const at = thread();
    const mine = await hidingThread(db, world, at);
    const post = async () => {
      const id = randomUUID();
      await db.execute(sql`
        INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
          installation_id, session_id, kind, channel_id, thread_ts, body,
          dedupe_key, status)
        SELECT ${id}::uuid, ${world.workspaceId}::uuid,
          ${world.agentId}::uuid, a.id, ${world.installationId}::uuid,
          ${mine.sessionId}::uuid, 'reply', ${HIDING_CHANNEL}, ${at},
          '{"text": "x"}'::jsonb, ${randomUUID()}, 'pending'
        FROM slack_apps a WHERE a.agent_id = ${world.agentId}::uuid`);
      return id;
    };
    const statusOf = async (id: string) =>
      (
        await one<{ status: string }>(
          sql`SELECT status FROM slack_outbox WHERE id = ${id}::uuid`,
        )
      )?.status;
    const before = await post();
    await hide(byId(mine.sessionId));
    expect(await statusOf(before)).toBe("failed");
    // Written by what was still under way as it was hidden.
    const after = await post();
    expect(await endHiddenPost(db, after)).toBe(true);
    expect(await statusOf(after)).toBe("failed");
  });

  test("what the conversation and its session wait for ends, and restoring sets none going again", async () => {
    const at = thread();
    const mine = await hidingThread(db, world, at);
    const asked = sql`'user', ${idOf(world.member)}, now() + interval '9 days'`;
    await db.execute(sql`
      INSERT INTO agent_waits (id, workspace_id, agent_id, topic_id,
        armed_turn_id, source_ts, session_id, armed_turn_sequence, target_kind,
        repository_id, pull_request_number, note, state, asked_by_kind,
        asked_by_id, expires_at)
      VALUES (gen_random_uuid(), ${world.workspaceId}::uuid,
          ${world.agentId}::uuid, ${mine.topicId}::uuid, ${mine.turnId}::uuid,
          ${at}, NULL, NULL, 'pr_merged', 'acme/app', 7, 'note', 'waiting',
          ${asked}),
        (gen_random_uuid(), ${world.workspaceId}::uuid,
          ${world.agentId}::uuid, NULL, NULL, NULL, ${mine.sessionId}::uuid, 1,
          'pr_merged', 'acme/app', 8, 'note', 'waiting', ${asked})`);
    await db.execute(sql`
      INSERT INTO conversation_follow_ups (id, workspace_id, agent_id,
        conversation_id, topic_id, armed_turn_id, asked_by_kind, asked_by_id,
        source_ts, due_at, note, state)
      VALUES (gen_random_uuid(), ${world.workspaceId}::uuid,
        ${world.agentId}::uuid, ${mine.conversationId}::uuid,
        ${mine.topicId}::uuid, ${mine.turnId}::uuid, 'slack_user', 'U0A',
        ${at}, now() + interval '9 days', 'note', 'pending')`);
    const waits = async () =>
      rowsOf(
        await db.execute(sql`
          SELECT CASE WHEN session_id IS NULL THEN 'conversation'
              ELSE 'session' END AS of, state, end_reason, note
          FROM agent_waits WHERE agent_id = ${world.agentId}::uuid
          UNION ALL SELECT 'follow-up', state, end_reason, note
          FROM conversation_follow_ups WHERE agent_id = ${world.agentId}::uuid
          ORDER BY 1`),
      );
    const { hiddenId } = await hide(byId(mine.sessionId));
    const ended = { end_reason: "cancelled_by_person", note: null };
    const stopped = [
      { of: "conversation", state: "ended", ...ended },
      { of: "follow-up", state: "cancelled", ...ended },
      { of: "session", state: "ended", ...ended },
    ];
    expect(await waits()).toEqual(stopped);
    await store.restore({ ...actIn(world, world.admin), hiddenId });
    expect(await waits()).toEqual(stopped);
  });

  test("an answer being prepared is given up for good", async () => {
    const at = thread();
    const mine = await hidingThread(db, world, at);
    const judgmentId = randomUUID();
    await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      await tx.execute(sql`
        INSERT INTO conversation_judgments (id, workspace_id, agent_id,
          slack_team_id, slack_channel_id, conversation_id, grade, refs,
          target_ts, prompt_version, outcome, decision, reason, judged_at,
          turn_id, answer_due_at)
        SELECT ${judgmentId}::uuid, ct.workspace_id, ct.agent_id,
          ${HIDING_TEAM}, ${HIDING_CHANNEL}, ct.conversation_id, 'buffer_m1',
          ARRAY[${at}], ${at}, 1, 'judged', 'speak', 'needs_agent', now(),
          ct.id, now()
        FROM conversation_turns ct WHERE ct.id = ${mine.turnId}::uuid`);
    });
    const { hiddenId } = await hide(byId(mine.sessionId));
    const due = () =>
      one(sql`
        SELECT answer_resume, answer_due_at FROM conversation_judgments
        WHERE id = ${judgmentId}::uuid`);
    const stopped = { answer_resume: "stopped", answer_due_at: null };
    expect(await due()).toEqual(stopped);
    await store.restore({ ...actIn(world, world.admin), hiddenId });
    expect(await due()).toEqual(stopped);
  });

  test("the emoji on its message is taken off, and nobody is told that its work ended", async () => {
    const at = thread();
    const mine = await hidingThread(db, world, at);
    const { workspaceId, agentId, installationId } = world;
    const place = sql`${workspaceId}::uuid, ${agentId}::uuid`;
    await db.execute(sql`
      INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
        channel_id, ts, kind, conversation_turn_id)
      VALUES (${place}, ${HIDING_TEAM}, ${HIDING_CHANNEL}, ${at}, 'mention',
        ${mine.turnId}::uuid)
      ON CONFLICT DO NOTHING`);
    await db.execute(sql`
      INSERT INTO slack_request_marks (workspace_id, agent_id,
        installation_id, team_id, channel_id, ts, ask_ts, shown, placed)
      VALUES (${place}, ${installationId}::uuid, ${HIDING_TEAM},
        ${HIDING_CHANNEL}, ${at}, ${at}, 'eyes', '{eyes}')`);
    await db.execute(sql`
      INSERT INTO slack_finish_tells (workspace_id, agent_id, team_id,
        channel_id, ts, slack_user_id)
      VALUES (${place}, ${HIDING_TEAM}, ${HIDING_CHANNEL}, ${at}, 'U0A')`);
    const line = randomUUID();
    await db.execute(sql`
      INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
        installation_id, kind, channel_id, thread_ts, body, dedupe_key)
      SELECT ${line}::uuid, ${place}, a.id, ${installationId}::uuid,
        'finish_dm', 'U0A', '', ${JSON.stringify({
          text: "done",
          finished: { channel_id: HIDING_CHANNEL, session_id: mine.sessionId },
        })}::jsonb, ${line}
      FROM slack_apps a WHERE a.agent_id = ${agentId}::uuid`);
    await hide(byId(mine.sessionId));
    expect(
      await one(sql`SELECT status, error_code FROM slack_outbox
        WHERE id = ${line}::uuid`),
    ).toEqual({ status: "failed", error_code: "conversation_hidden" });
    expect(await slackRequestMarksDue(db, 10)).toMatchObject([
      { ts: at, wanted: "none", final: true },
    ]);
    expect(await createPostgresSlackFinishTells(db).due(10)).toMatchObject([
      { ts: at, done: false },
    ]);
  });

  test("a session being closed stops its turn at once, and closes as asked", async () => {
    const { sessionId } = await hidingThread(db, world, thread());
    const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]));
    const { worker } = await claimLaunch(db, gateway, sessionId);
    await deliverTurn(gateway, worker);
    const running = await sessionRow(db, sessionId);
    const closed = await createPostgresSessionControl(db).closeAtomic({
      principal: world.member,
      sessionId,
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
      expectedRevision: running.revision,
      reason: null,
      now: new Date(),
    });
    expect(closed.outcome).toBe("accepted");
    await hide(byId(sessionId));
    const { admissionState, leaseEpoch } = await sessionRow(db, sessionId);
    expect({ admissionState, leaseEpoch }).toEqual({
      admissionState: "closing",
      leaseEpoch: running.leaseEpoch + 1,
    });
    const { desiredState } = await executionRow(db, worker.executionId);
    expect(desiredState).toBe("terminated");
    await confirmExecutionGone(db, worker.executionId);
    expect((await sessionRow(db, sessionId)).admissionState).toBe("closed");
    expect(await hiddenNow(sessionId)).toEqual([true]);
  });
});

describe("who finds what", () => {
  test("a short id finds only what the owner sees; a hidden DM answers as nothing there", async () => {
    const dm = await hidingDm(db, world);
    const mine = await hidingThread(db, world, thread());
    const short = (id: string): HidingRef => ({
      by: "session_prefix",
      prefix: id.slice(0, 8),
    });
    const admin = actIn(world, world.admin);
    const look = async (ref: HidingRef, who = admin) =>
      (await store.preview({ ...who, ref })).outcome;
    const nothing = await store.preview({ ...admin, ref: short(randomUUID()) });

    expect(await store.preview({ ...admin, ref: short(dm.sessionId) })).toEqual(
      nothing,
    );
    expect(await look(short(mine.sessionId))).toBe("found");
    expect(
      await look(short(dm.sessionId), actIn(world, world.primaryOwner)),
    ).toBe("found");
    // The whole id was given to them: there, and nothing more.
    expect(await store.preview({ ...admin, ref: byId(dm.sessionId) })).toEqual({
      outcome: "found",
      conversation: null,
    });

    await hide(byId(dm.sessionId), world.primaryOwner);
    expect(await store.preview({ ...admin, ref: byId(dm.sessionId) })).toEqual(
      nothing,
    );
    expect(
      await store.hide({
        ...admin,
        ref: byId(dm.sessionId),
        reason: "other",
        keep: [],
      }),
    ).toEqual({ outcome: "not_found" });
  });

  test("a Slack link finds the thread by any message of it the agent took in", async () => {
    const ts = thread();
    const mine = await hidingThread(db, world, ts);
    const reply = "1700009999.000900";
    await db.execute(sql`
      INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
        seq, slack_team_id, slack_channel_id, slack_ts, requester_kind,
        requester_id, body, buffer_expires_at)
      SELECT ${randomUUID()}::uuid, tp.workspace_id, tp.agent_id, tp.id,
        1, tp.slack_team_id, tp.slack_channel_id, ${reply}, 'slack_user',
        'U0A', 'a reply', now() FROM conversation_topics tp
      WHERE tp.id = ${mine.topicId}::uuid`);
    const admin = actIn(world, world.admin);
    for (const at of [
      { ts, threadTs: null },
      { ts: reply, threadTs: null },
      { ts: "1700009999.000901", threadTs: ts },
    ]) {
      const found = await store.preview({
        ...admin,
        ref: { by: "slack", channelId: HIDING_CHANNEL, ...at },
      });
      expect(found.outcome === "found" && found.conversation?.nameId).toBe(
        mine.sessionId,
      );
    }
    expect(
      await store.preview({
        ...admin,
        ref: {
          by: "slack",
          channelId: HIDING_CHANNEL,
          ts: "1700009999.000901",
          threadTs: null,
        },
      }),
    ).toEqual({ outcome: "not_found" });
  });

  test("an owner lists what they could see, and by id alone what they hid unseen; the primary owner all", async () => {
    const mine = await hidingThread(db, world, thread());
    const [dm, others] = [await hidingDm(db, world), await hidingDm(db, world)];
    const seen = await hide(byId(mine.sessionId), world.primaryOwner);
    const unseen = await hide(byId(dm.sessionId));
    const theirs = await hide(byId(others.sessionId), world.primaryOwner);

    const admin = actIn(world, world.admin);
    const { items } = await store.list({
      ...admin,
      cursor: undefined,
      limit: 1,
    });
    expect(items.map((row) => [row.id, row.conversation])).toEqual([
      [unseen.hiddenId, null],
    ]);
    const listed = async (who: typeof admin) => {
      const ids: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await store.list({ ...who, cursor, limit: 1 });
        ids.push(...page.items.map((row) => row.id));
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      return ids;
    };
    expect(await listed(admin)).toEqual([unseen.hiddenId, seen.hiddenId]);
    const all = actIn(world, world.primaryOwner);
    expect(await listed(all)).toEqual([
      theirs.hiddenId,
      unseen.hiddenId,
      seen.hiddenId,
    ]);

    expect(
      await store.restore({ ...admin, hiddenId: unseen.hiddenId }),
    ).toEqual({ outcome: "primary_owner_only" });
    expect(
      await store.restore({ ...admin, hiddenId: theirs.hiddenId }),
    ).toEqual({ outcome: "not_found" });
    expect(await store.restore({ ...all, hiddenId: unseen.hiddenId })).toEqual({
      outcome: "done",
    });
  });

  test("the receipt says who, when, why and which, and no word of it", async () => {
    const mine = await hidingThread(db, world, thread());
    const act = actIn(world, world.admin);
    const hidden = await store.hide({
      ...act,
      ref: byId(mine.sessionId),
      reason: "mistake",
      keep: [],
    });
    if (hidden.outcome !== "hidden") throw new Error(hidden.outcome);
    expect(
      await one(sql`
        SELECT operation, target_ref, result, actor ->> 'actor_user_id' AS by
        FROM receipts WHERE id = ${act.receiptId}::uuid`),
    ).toEqual({
      operation: "hide_conversation",
      target_ref: {
        session_id: mine.sessionId,
        turn_id: null,
        request_id: null,
      },
      result: {
        hidden_id: hidden.hiddenId,
        topic_id: mine.topicId,
        reason: "mistake",
        hidden_at: hidden.hiddenAt.toISOString(),
      },
      by: idOf(world.admin),
    });
  });
});

describe("a request to hide", () => {
  const ask = (
    named: string | HidingRef,
    by: Caller,
    reason: "sensitive" | null = null,
  ) =>
    store.ask({
      workspaceId: world.workspaceId,
      userId: idOf(by),
      ref: typeof named === "string" ? { by: "id", id: named } : named,
      reason,
      requestId: randomUUID(),
    });
  const toldOf = (who: Caller, id: string) => {
    const { workspaceId, userId, viewer } = actIn(world, who);
    return store.toldOf({ workspaceId, userId, viewer, ref: byId(id) });
  };

  test("whose copy of an unseen conversation was hidden with it is told so by the copy's link", async () => {
    const dm = await hidingDm(db, world);
    const copier = await person(db, world.workspaceId, "member");
    const copy = await copyOf(
      db,
      world,
      dm.sessionId,
      copier,
      (await hidingDm(db, world, copier)).conversationId,
    );
    await hide(byId(dm.sessionId), world.primaryOwner);
    expect((await toldOf(copier, copy)).hidden === null).toBe(false);
    expect((await toldOf(world.admin, copy)).hidden).toBeNull();
  });

  test("only who started the conversation asks, once, and can take it back", async () => {
    const mine = await hidingThread(db, world, thread());
    expect(await ask(mine.sessionId, world.admin)).toBeNull();
    const first = await ask(mine.sessionId, world.member);
    const again = await ask(mine.topicId, world.member);
    expect(again).toEqual(first);
    const withdrawal = {
      workspaceId: world.workspaceId,
      requestId: first?.id ?? "",
    };
    expect(
      await store.withdraw({ ...withdrawal, userId: idOf(world.admin) }),
    ).toBe(false);
    expect(
      await store.withdraw({ ...withdrawal, userId: idOf(world.member) }),
    ).toBe(true);
    expect(await store.requests(world.workspaceId)).toEqual([]);
  });

  test("taken back by its thread, it leaves the owners' list; settled before, it says how, and another's is none", async () => {
    const asked = async () => {
      const ts = thread();
      const mine = await hidingThread(db, world, ts);
      const request = await ask(mine.sessionId, world.member);
      const takeBack = (who: Caller) =>
        store.withdrawAt({
          workspaceId: world.workspaceId,
          userId: idOf(who),
          ref: { by: "slack", channelId: HIDING_CHANNEL, ts, threadTs: ts },
        });
      return { requestId: request?.id ?? "", takeBack };
    };
    const waiting = async () =>
      (await store.requests(world.workspaceId)).map(({ id }) => id);

    const taken = await asked();
    expect(await taken.takeBack(world.admin)).toBeNull();
    expect(await waiting()).toContain(taken.requestId);
    expect(await taken.takeBack(world.member)).toBe("withdrawn");
    expect(await waiting()).not.toContain(taken.requestId);
    expect(await taken.takeBack(world.member)).toBe("cancelled");

    const refused = await asked();
    await store.refuse({
      ...actIn(world, world.admin),
      requestId: refused.requestId,
    });
    expect(await refused.takeBack(world.member)).toBe("refused");
    expect(await refused.takeBack(world.admin)).toBeNull();

    const hidden = await asked();
    await store.hide({
      ...actIn(world, world.admin),
      requestId: hidden.requestId,
    });
    expect(await hidden.takeBack(world.member)).toBe("hidden");
  });

  /** The thread's first message, by a Slack account or by the agent. */
  const firstPost = async (ts: string, writer: Caller | "agent") => {
    const account =
      writer === "agent"
        ? (
            await one<{ bot: string }>(sql`
              SELECT bot_user_id AS bot FROM slack_installations
              WHERE id = ${world.installationId}::uuid`)
          )?.bot
        : `U${idOf(writer).slice(0, 8).toUpperCase()}`;
    if (writer === "agent") {
      await db.insert(schema.agentIdentities).values({
        id: randomUUID(),
        workspaceId: world.workspaceId,
        agentId: world.agentId,
        provider: "slack_bot",
        installationId: world.installationId,
        externalPrincipalId: account ?? "",
        credentialRef: `slack_app:${world.installationId}/slack_bot_token`,
        status: "active",
      });
    }
    await recordSlackPostAuthors(db, world.workspaceId, [
      {
        place: { teamId: HIDING_TEAM, channelId: HIDING_CHANNEL, ts },
        writer: { kind: "slack_user", id: account ?? "" },
      },
    ]);
  };
  const linked = (who: Caller) =>
    db.insert(schema.linkedAccounts).values({
      id: randomUUID(),
      workspaceId: world.workspaceId,
      userId: idOf(who),
      provider: "slack",
      externalTenant: HIDING_TEAM,
      externalUserId: `U${idOf(who).slice(0, 8).toUpperCase()}`,
      verifiedVia: "slack_oidc",
      verifiedAt: new Date(),
    });
  /** A thread whose first turn is the agent's own: nobody called it. */
  const uncalledThread = async (ts: string) => {
    const at = await hidingThread(db, world, ts);
    await db.execute(sql`
      UPDATE conversation_turns
      SET requester_kind = 'agent', requester_id = ${world.agentId}
      WHERE id = ${at.turnId}::uuid`);
    return at;
  };
  /** Whether they may ask, by the console's id of it and by its thread. */
  const mayAsk = async (who: Caller, id: string, ts: string) => {
    const { workspaceId, userId, viewer } = actIn(world, who);
    const inThread: HidingRef = {
      by: "slack",
      channelId: HIDING_CHANNEL,
      ts,
      threadTs: ts,
    };
    const told = await Promise.all(
      [byId(id), inThread].map((ref) =>
        store.toldOf({ workspaceId, userId, viewer, ref }),
      ),
    );
    return told.map((of) => of.mayAsk);
  };

  test("who wrote the thread's first message may ask without having called the agent, in the console and in Slack alike", async () => {
    const ts = thread();
    const at = await uncalledThread(ts);
    const { member: writer, admin: other } = world;
    await firstPost(ts, writer);
    // An account linked to nobody is nobody's.
    expect(await mayAsk(writer, at.sessionId, ts)).toEqual([false, false]);
    await linked(writer);
    await linked(other);
    expect(await mayAsk(writer, at.sessionId, ts)).toEqual([true, true]);
    expect(await mayAsk(writer, at.topicId, ts)).toEqual([true, true]);
    expect(await mayAsk(other, at.sessionId, ts)).toEqual([false, false]);
    const request = await ask(at.sessionId, writer);
    expect(request === null).toBe(false);
    expect(await ask(at.topicId, other)).toBeNull();

    await db.execute(sql`
      UPDATE linked_accounts SET status = 'revoked', revoked_at = now(),
        revoked_reason = 'unlinked'
      WHERE user_id = ${idOf(writer)}::uuid`);
    expect(await mayAsk(writer, at.sessionId, ts)).toEqual([false, false]);
  });

  test("a thread the agent's own message began is nobody's to ask of, whoever wrote in it later", async () => {
    const ts = thread();
    const at = await uncalledThread(ts);
    await firstPost(ts, "agent");
    await linked(world.member);
    await firstPost(thread(), world.member);
    expect(await mayAsk(world.member, at.sessionId, ts)).toEqual([
      false,
      false,
    ]);
  });

  test("a turn nobody asked for speaks of hiding in the language of who wrote the post it answers", async () => {
    const [ts, answered] = [thread(), thread()];
    const at = await uncalledThread(ts);
    const { workspaceId, agentId, member: writer, admin: starter } = world;
    await db.execute(sql`
      INSERT INTO conversation_judgments (id, workspace_id, agent_id,
        conversation_id, grade, slack_team_id, slack_channel_id, refs,
        prompt_version, outcome, decision, reason, judged_at, target_ts,
        turn_id)
      VALUES (${randomUUID()}::uuid, ${workspaceId}::uuid, ${agentId}::uuid,
        ${at.conversationId}::uuid, 'buffer_m1', ${HIDING_TEAM},
        ${HIDING_CHANNEL}, ARRAY[${ts}, ${answered}], 3, 'judged', 'speak',
        'needs_agent', now(), ${answered}, ${at.turnId}::uuid)`);
    await firstPost(ts, starter);
    await firstPost(answered, writer);
    for (const [who, locale] of [
      [starter, "ja"],
      [writer, "ko"],
    ] as const) {
      await db.execute(sql`
        UPDATE users SET locale = ${locale} WHERE id = ${idOf(who)}::uuid`);
    }
    const spoken = async () =>
      (await createPostgresHideAskReader(db).ofTurn(at.turnId))?.locale;
    expect(await spoken()).toBe("en");
    await linked(starter);
    await linked(writer);
    expect(await spoken()).toBe("ko");
  });

  test("the engine is told how its person asks: in their language, else the one its agent is fixed to, with a mention in a channel, and of no page in its thread", async () => {
    const [dm, at] = [
      await hidingDm(db, world),
      await hidingThread(db, world, thread()),
    ];
    const asks = createPostgresHideAskReader(db);
    const told = async () => [
      await asks.ofTurn(at.turnId),
      await asks.ofTurn(dm.turnId),
      await asks.ofSession(at.sessionId),
      await asks.ofSession(dm.sessionId),
    ];
    const speaks = (locale: string | null) =>
      db.execute(sql`
        UPDATE users SET locale = ${locale}
        WHERE id = ${idOf(world.member)}::uuid`);
    const inAll = (locale: UserLocale) => [
      { locale, page: false, mention: true },
      { locale, page: true, mention: false },
      { locale, page: true, mention: true },
      { locale, page: true, mention: false },
    ];
    await speaks(null);
    expect(await told()).toEqual(inAll("en"));
    const releaseId = `fixed-${randomUUID()}`;
    const { agentId } = world;
    await db.execute(sql`
      INSERT INTO agent_releases
      SELECT (jsonb_populate_record(r, jsonb_build_object(
        'id', ${releaseId}::text, 'runtime_config_snapshot',
        r.runtime_config_snapshot || '{"language":"ja"}'::jsonb))).*
      FROM agent_releases r WHERE r.id = ${world.releaseId}`);
    await db.execute(sql`
      UPDATE conversation_turns SET release_id = ${releaseId}
      WHERE agent_id = ${agentId}::uuid`);
    await db.execute(sql`
      UPDATE sessions SET agent_release_id = ${releaseId}
      WHERE id IN (${at.sessionId}::uuid, ${dm.sessionId}::uuid)`);
    expect(await told()).toEqual(inAll("ja"));
    await speaks("ko");
    expect(await told()).toEqual(inAll("ko"));
    expect(await asks.ofTurn(randomUUID())).toBeNull();
  });

  test("it can be asked by the thread, which is the same request, and by one a session's link alone holds", async () => {
    const ts = thread();
    const mine = await hidingThread(db, world, ts);
    const inSlack = (channelId: string, at: string): HidingRef => ({
      by: "slack",
      channelId,
      ts: at,
      threadTs: at,
    });
    expect(await ask(inSlack(HIDING_CHANNEL, ts), world.admin)).toBeNull();
    const first = await ask(inSlack(HIDING_CHANNEL, ts), world.member);
    expect(first === null).toBe(false);
    expect(await ask(mine.sessionId, world.member)).toEqual(first);

    const { workspaceId } = world;
    const releaseId = await makeFixtureRelease(db, { workspaceId });
    await releaseAgent(db, releaseId);
    const linked = await openedSession(db, { releaseId }, world.member, null);
    await fixtureSessionThread(db, linked);
    const byLink = await ask(inSlack("C1", "100.1"), world.member);
    expect(byLink === null).toBe(false);
    expect(await ask(linked, world.member)).toEqual(byLink);
  });

  test("an owner hides what was asked without seeing it, for the reason given; one refused can be asked again", async () => {
    const [dm, other] = [await hidingDm(db, world), await hidingDm(db, world)];
    const asked = await ask(dm.topicId, world.member, "sensitive");
    const refused = await ask(other.sessionId, world.member);
    const admin = actIn(world, world.admin);
    expect(
      await store.refuse({
        ...actIn(world, world.admin),
        requestId: refused?.id ?? "",
      }),
    ).toBe(true);
    expect((await ask(other.sessionId, world.member))?.id === refused?.id).toBe(
      false,
    );

    const hidden = await store.hide({ ...admin, requestId: asked?.id ?? "" });
    if (hidden.outcome !== "hidden") throw new Error(hidden.outcome);
    const [row] = (await store.list({ ...admin, cursor: undefined, limit: 5 }))
      .items;
    expect([row?.id, row?.reason, row?.conversation]).toEqual([
      hidden.hiddenId,
      "sensitive",
      null,
    ]);
    const again = actIn(world, world.admin);
    expect(await store.hide({ ...again, requestId: asked?.id ?? "" })).toEqual({
      outcome: "not_found",
    });

    // Its person is told when, and that the primary owner brings it back; an
    // owner who could not have seen it is told nothing by its id.
    const told = (who: Caller) => toldOf(who, dm.sessionId);
    expect(await told(world.member)).toEqual({
      mayAsk: false,
      request: null,
      inCodeChannel: false,
      hidden: {
        hiddenAt: hidden.hiddenAt,
        requestedAt: asked?.requestedAt ?? null,
        restoredBy: "primary_owner",
        deletion: null,
        inSlack: false,
      },
    });
    expect((await told(world.admin)).hidden).toBeNull();

    // Their DM names the topic in the place its messages had. Hidden once
    // more with no one asking, it no longer says they did.
    const inDm = async () =>
      (
        await createPostgresDirectMessageReadStore(db).messages({
          workspaceId: world.workspaceId,
          conversationId: dm.conversationId,
          cursor: undefined,
          limit: 50,
        })
      ).hiddenTopics.map(({ topic_id, hidden_at, requested_at }) => [
        topic_id,
        hidden_at,
        requested_at,
      ]);
    expect(await inDm()).toEqual([
      [
        dm.topicId,
        hidden.hiddenAt.toISOString(),
        asked?.requestedAt.toISOString() ?? null,
      ],
    ]);
    const owner = actIn(world, world.primaryOwner);
    await store.restore({ ...owner, hiddenId: hidden.hiddenId });
    expect(await inDm()).toEqual([]);
    const later = await hide(byId(dm.sessionId), world.primaryOwner);
    expect(await inDm()).toEqual([
      [dm.topicId, later.hiddenAt.toISOString(), null],
    ]);
    expect((await told(world.member)).hidden?.requestedAt).toBeNull();
  });
});

describe("the cleanup of unused sessions", () => {
  test("restoring gives a session it had deleted before its days again", async () => {
    const mine = await hidingThread(db, world, thread());
    await seedSessionCleanup(db, {
      sessionId: mine.sessionId,
      workspaceId: world.workspaceId,
      state: "deleted",
      purgeAfter: new Date(Date.now() - 60_000),
    });
    const { hiddenId } = await hide(byId(mine.sessionId), world.primaryOwner);
    await store.restore({ ...actIn(world, world.primaryOwner), hiddenId });
    expect(
      await one(sql`
        SELECT state, purge_after > now() + interval '6 days' AS later
        FROM session_cleanups WHERE session_id = ${mine.sessionId}::uuid`),
    ).toEqual({ state: "deleted", later: true });
  });
});

describe("a database restored from a backup made before", () => {
  test("is hidden again as it was, and what was restored since is not", async () => {
    const [kept, returned] = [
      await hidingThread(db, world, thread()),
      await hidingThread(db, world, thread()),
    ];
    const copy = await copyOf(db, world, kept.sessionId, world.admin);
    const backup = await client.dumpDataDir("none");
    const bucket = deletionBucket();
    const recorded = createPostgresConversationHiding(db, bucket.store);
    const admin = actIn(world, world.admin);
    const hideRecorded = async (sessionId: string, keep: string[]) => {
      const hidden = await recorded.hide({
        ...admin,
        receiptId: randomUUID(),
        ref: byId(sessionId),
        reason: "sensitive",
        keep,
      });
      if (hidden.outcome !== "hidden") throw new Error(hidden.outcome);
      return hidden.hiddenId;
    };
    await hideRecorded(kept.sessionId, [copy]);
    const hiddenId = await hideRecorded(returned.sessionId, []);
    await recorded.restore({ ...admin, hiddenId });
    expect(JSON.stringify(bucket.records())).not.toContain(idOf(world.admin));

    const { PGlite } = await import("@electric-sql/pglite");
    const old = await PGlite.create({ loadDataDir: backup });
    try {
      const restored = drizzle(old, { schema }) as unknown as Database;
      const apply = async () =>
        applyDeletionRecords(
          restored,
          bucket.store,
          await bucket.store.list(),
          () => {},
        );
      expect(await apply()).toBe(3);
      expect(await apply()).toBe(0);
      const found = await Promise.all(
        [kept.sessionId, returned.sessionId, copy].map((id) =>
          sessionHidingOf(restored, id),
        ),
      );
      expect(found.map((hiding) => hiding !== null)).toEqual([
        true,
        false,
        false,
      ]);
    } finally {
      await old.close();
    }
  }, 60_000);
});
