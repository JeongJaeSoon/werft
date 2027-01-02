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
import type {
  Caller,
  ConversationRefusal,
  HidingRef,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { applyDeletionRecords } from "../apply-deletion-records.ts";
import { createPostgresDirectMessageReadStore } from "../conversations/direct-message-reads.ts";
import { topicHidden } from "../conversations/index.ts";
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
  askedInSlack,
  besideAgent,
  carriedOn,
  copyOf,
  deletedBy,
  HIDING_CHANNEL,
  HIDING_TEAM,
  type HidingWorld,
  hiddenBy,
  hidingDm,
  hidingThread,
  hidingWorld,
  openedSession,
  webMessage,
} from "../testing/hiding.ts";
import { confirmExecutionGone } from "../testing/launches.ts";
import { idOf, person } from "../testing/people.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import {
  claimLaunch,
  executionRow,
  sampleAppCatalog,
  sendInput,
  sessionRow,
} from "../testing/sessions.ts";
import { TEST_MODEL } from "../testing/spec-pins.ts";
import { createPostgresConversationHiding } from "./conversation-hiding.ts";
import { sessionHeld } from "./emergency-stop-hold.ts";
import { endHiddenPost } from "./hidden-threads.ts";
import { createPostgresSlackFinishTells } from "./slack-finish-tells.ts";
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
async function hide(ref: HidingRef, by: Caller = world.admin) {
  const hidden = await store.hide({ ...actIn(world, by), ref });
  if (hidden.outcome !== "hidden") throw new Error(JSON.stringify(hidden));
  return hidden;
}

const restore = async (by: Caller, hiddenId: string) =>
  (await store.restore({ ...actIn(world, by), hiddenId })).outcome;

const REFUSED = (refusal: ConversationRefusal) => ({
  outcome: "refused" as const,
  refusal,
});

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

  /**
   * A conversation, and what was copied from it: one its hider may hide, one
   * they may not, and one like the first made from that.
   */
  const copiedOn = async (kind: "a team's" | "a 1:1", open: typeof copyOf) => {
    const own = await hidingDm(db, world);
    const theirs = (by: Caller, from: string) =>
      open(db, world, from, by, own.conversationId);
    if (kind === "a 1:1") {
      const { sessionId } = own;
      const with_ = await theirs(world.member, sessionId);
      const team = await open(db, world, sessionId, world.member);
      const beyond = await theirs(world.member, team);
      return { sessionId, hider: world.member, with_, apart: team, beyond };
    }
    const { sessionId } = await hidingThread(db, world, thread());
    const with_ = await open(db, world, sessionId, world.admin);
    const personal = await theirs(world.member, sessionId);
    const beyond = await open(db, world, personal, world.admin);
    return { sessionId, hider: world.admin, with_, apart: personal, beyond };
  };
  const EACH = (["a team's", "a 1:1"] as const).flatMap((kind) =>
    COPIED.map(([how, open]) => [kind, how, open] as const),
  );

  test.each(EACH)(
    "of %s, a session %s goes with it where the same person may hide it, whatever lies between, and comes back with it",
    async (kind, _, open) => {
      const { sessionId, hider, with_, apart, beyond } = await copiedOn(
        kind,
        open,
      );
      const { hiddenId } = await hide(byId(sessionId), hider);
      expect(await hiddenNow(sessionId, with_, apart, beyond)).toEqual([
        true,
        true,
        false,
        true,
      ]);
      expect(await restore(hider, hiddenId)).toBe("done");
      expect(await hiddenNow(sessionId, with_, apart, beyond)).toEqual([
        false,
        false,
        false,
        false,
      ]);
    },
  );

  test.each(EACH)(
    "deleting %s takes every session %s from it, hidden before or not; called off, each is as it was before",
    async (kind, _, open) => {
      for (const hiddenFirst of [true, false]) {
        const { sessionId, hider, with_, apart, beyond } = await copiedOn(
          kind,
          open,
        );
        const all = () => hiddenNow(sessionId, with_, apart, beyond);
        if (hiddenFirst) await hide(byId(sessionId), hider);
        const hiddenId = await deletedBy(db, world, world.admin, sessionId);
        expect(await all()).toEqual([true, true, true, true]);

        const admin = actIn(world, world.admin);
        expect(await store.cancelDeletion({ ...admin, hiddenId })).toEqual({
          outcome: "done",
        });
        expect(await all()).toEqual(
          hiddenFirst
            ? [true, true, false, true]
            : [false, false, false, false],
        );
        if (hiddenFirst) expect(await restore(hider, hiddenId)).toBe("done");
        expect(await all()).toEqual([false, false, false, false]);
      }
    },
  );

  test("a session no thread holds is hidden alone, and so is a DM's topic", async () => {
    const alone = await openedSession(db, world, world.member, null);
    const [first, second] = [
      await hidingDm(db, world),
      await hidingDm(db, world),
    ];
    const { hiddenId } = await hide(byId(alone));
    await hide(byId(first.topicId), world.member);
    expect(await hiddenNow(alone, first.sessionId, second.sessionId)).toEqual([
      true,
      true,
      false,
    ]);
    expect(await restore(world.admin, hiddenId)).toBe("done");
  });

  test("what is written in a 1:1 itself and each of its threads are hidden and deleted one at a time, and only the 1:1's is said to leave threads", async () => {
    const { member, admin } = world;
    const parts = {
      talk: await hidingDm(db, world),
      thread: await hidingDm(db, world),
      another: await hidingDm(db, world),
    };
    type Part = keyof typeof parts;
    await db.execute(sql`UPDATE conversation_topics SET floor = true
      WHERE id = ${parts.talk.topicId}::uuid`);
    const out = async () => {
      const found = [];
      for (const [part, { sessionId, topicId }] of Object.entries(parts)) {
        const [session] = await hiddenNow(sessionId);
        const topic = await one(sql`SELECT 1 FROM conversation_topics tp
          WHERE tp.id = ${topicId}::uuid AND ${topicHidden("tp")}`);
        expect([part, topic !== undefined]).toEqual([part, session === true]);
        if (session) found.push(part);
      }
      return found;
    };
    const { viewer, workspaceId } = actIn(world, member);
    const threadsStay = async (part: Part) => {
      const found = await store.preview({
        workspaceId,
        userId: idOf(member),
        viewer,
        ref: byId(parts[part].sessionId),
      });
      return found.outcome === "found" && found.conversation?.threadsStay;
    };
    expect(await threadsStay("talk")).toBe(true);
    expect(await threadsStay("thread")).toBe(false);
    for (const part of ["talk", "thread"] as const) {
      const { sessionId, topicId } = parts[part];
      for (const id of [sessionId, topicId]) {
        const { hiddenId } = await hide(byId(id), member);
        expect(await out()).toEqual([part]);
        expect(await restore(member, hiddenId)).toBe("done");
      }
      const booked = await deletedBy(db, world, admin, sessionId);
      expect(await out()).toEqual([part]);
      await store.cancelDeletion({ ...actIn(world, admin), hiddenId: booked });
      await restore(member, booked);
      expect(await out()).toEqual([]);
    }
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
  test("a short id finds only what the owner sees; another's DM, by its whole id, is there and nothing more, hidden or not", async () => {
    const dm = await hidingDm(db, world);
    const mine = await hidingThread(db, world, thread());
    const short = (id: string): HidingRef => ({
      by: "session_prefix",
      prefix: id.slice(0, 8),
    });
    const admin = actIn(world, world.admin);
    const look = (ref: HidingRef) => store.preview({ ...admin, ref });
    const nothing = await look(short(randomUUID()));
    expect(nothing).toEqual({ outcome: "not_found" });

    expect(await look(short(dm.sessionId))).toEqual(nothing);
    expect((await look(short(mine.sessionId))).outcome).toBe("found");
    const unseen = {
      outcome: "found",
      rights: { hide: "unseen", delete: null, writtenReason: false },
      hiddenWithAnother: false,
      conversation: null,
    };
    expect(await look(byId(dm.sessionId))).toEqual(unseen as never);
    // Nor whether anything of it stands in Slack.
    const spoken = await hidingDm(db, world);
    await askedInSlack(db, world, spoken);
    expect(await look(byId(spoken.sessionId))).toEqual(unseen as never);
    expect(await store.hide({ ...admin, ref: byId(dm.sessionId) })).toEqual(
      REFUSED("unseen"),
    );
    const other = await person(db, world.workspaceId, "member");
    expect(
      await store.preview({ ...actIn(world, other), ref: byId(dm.sessionId) }),
    ).toEqual(nothing);

    // Who may delete it learns that it is hidden, which they may delete too.
    const { hiddenId } = await hide(byId(dm.sessionId), world.member);
    expect(await look(byId(dm.sessionId))).toEqual({
      outcome: "hidden",
      hiddenId,
    });
    expect((await store.find({ ...admin, hiddenId }))?.conversation).toBeNull();
    expect(
      await store.preview({ ...actIn(world, other), ref: byId(dm.sessionId) }),
    ).toEqual(nothing);
  });

  test("who sees a 1:1 is told whether something written in it stands in Slack, before it is hidden and after", async () => {
    const own = actIn(world, world.member);
    const standsAt = async (ref: HidingRef) => {
      const found = await store.preview({ ...own, ref });
      if (found.outcome !== "found") throw new Error(found.outcome);
      return found.conversation?.place.inSlack;
    };
    const web = await hidingDm(db, world);
    await webMessage(db, world, web);
    const asked = await hidingDm(db, world);
    await askedInSlack(db, world, asked);
    // Written on the web, and posted to Slack as theirs.
    const posted = await hidingDm(db, world);
    const inputId = await webMessage(db, world, posted);
    await db.execute(sql`
      UPDATE conversation_inputs SET slack_team_id = ${HIDING_TEAM},
        slack_channel_id = 'D0HIDE', slack_ts = '1700009998.000100'
      WHERE id = ${inputId}::uuid`);
    for (const [dm, stands] of [
      [web, false],
      [asked, true],
      [posted, true],
    ] as const) {
      expect(await standsAt(byId(dm.topicId))).toBe(stands);
      const { hiddenId } = await hide(byId(dm.topicId), world.member);
      const told = async () =>
        (await store.toldOf({ ...own, ref: byId(dm.topicId) })).hidden?.inSlack;
      expect(await told()).toBe(stands);
      // One an earlier release hid.
      await db.execute(sql`
        UPDATE hidden_conversations SET in_slack = NULL
        WHERE id = ${hiddenId}::uuid`);
      expect(await told()).toBe(stands);
    }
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

  test("each lists what is theirs to bring back; one whose deletion is booked, its booker and the primary owner too, by id alone", async () => {
    const mine = await hidingThread(db, world, thread());
    const [dm, other] = [await hidingDm(db, world), await hidingDm(db, world)];
    const team = (await hide(byId(mine.sessionId))).hiddenId;
    const own = (await hide(byId(dm.sessionId), world.member)).hiddenId;
    const booked = await deletedBy(db, world, world.admin, other.sessionId);
    const third = await person(db, world.workspaceId, "owner");

    /** Page by page, each with whether they are shown what it is. */
    const listed = async (who: Caller) => {
      const rows: (string | boolean)[][] = [];
      let cursor: string | undefined;
      do {
        const page = await store.list({
          ...actIn(world, who),
          cursor,
          limit: 1,
        });
        for (const row of page.items) {
          rows.push([row.id, row.conversation !== null]);
        }
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      return rows;
    };
    expect(await listed(world.member)).toEqual([
      [booked, true],
      [own, true],
    ]);
    for (const told of [world.admin, world.primaryOwner]) {
      expect(await listed(told)).toEqual([
        [booked, false],
        [team, true],
      ]);
    }
    expect(await listed(third)).toEqual([[team, true]]);
    expect(await listed(await person(db, world.workspaceId, "member"))).toEqual(
      [],
    );
  });

  test("the receipt says who, when and which, and no word of it", async () => {
    const mine = await hidingThread(db, world, thread());
    const act = actIn(world, world.admin);
    const hidden = await store.hide({ ...act, ref: byId(mine.sessionId) });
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
        hidden_at: expect.any(String),
      },
      by: idOf(world.admin),
    });
  });
});

describe("what who opens a conversation is told", () => {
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
    await deletedBy(db, world, world.admin, dm.sessionId);
    const told = (await toldOf(copier, copy)).hidden;
    expect([told?.id, told?.restoredBy]).toEqual([null, "owner"]);
    const other = await person(db, world.workspaceId, "owner");
    expect((await toldOf(other, copy)).hidden).toBeNull();
  });

  test("[보안] an owner who sees a copy alone is offered nothing of the 1:1 it came from", async () => {
    const dm = await hidingDm(db, world);
    await copyOf(db, world, dm.sessionId, world.admin);
    expect(await toldOf(world.admin, dm.sessionId)).toEqual({
      mayHide: false,
      mayDelete: false,
      hidden: null,
    });
  });

  test("whose 1:1 it is may hide it from its menu, and is then told how it stands, in their DM as well", async () => {
    const dm = await hidingDm(db, world);
    const told = (who: Caller) => toldOf(who, dm.sessionId);
    const none = { mayHide: false, mayDelete: false, hidden: null };
    expect(await told(world.member)).toEqual({ ...none, mayHide: true });
    expect(await told(world.admin)).toEqual(none);

    const { hiddenId } = await hide(byId(dm.topicId), world.member);
    const row = await store.find({ ...actIn(world, world.member), hiddenId });
    const hidden = {
      id: hiddenId,
      hiddenAt: row?.hiddenAt ?? new Date(0),
      restoredBy: "you" as const,
      deleteAfter: null,
      returnsWhenCalledOff: false,
      unused: false,
      deletion: null,
      inSlack: false,
    };
    expect(await told(world.member)).toEqual({ ...none, hidden });
    expect(await told(world.admin)).toEqual(none);

    const inDm = async () =>
      (
        await createPostgresDirectMessageReadStore(db).messages({
          workspaceId: world.workspaceId,
          conversationId: dm.conversationId,
          cursor: undefined,
          limit: 50,
        })
      ).hiddenTopics.map(({ topic_id, hidden_at }) => [topic_id, hidden_at]);
    expect(await inDm()).toEqual([[dm.topicId, hidden.hiddenAt.toISOString()]]);
    await deletedBy(db, world, world.admin, dm.sessionId);
    expect((await told(world.member)).hidden?.deleteAfter).toBeInstanceOf(Date);
    const cancelled = actIn(world, world.admin);
    await store.cancelDeletion({ ...cancelled, hiddenId });
    expect(await restore(world.member, hiddenId)).toBe("done");
    expect(await inDm()).toEqual([]);
  });

  test("an owner may hide and delete a team's from its menu, and a member neither", async () => {
    const { sessionId } = await hidingThread(db, world, thread());
    const may = async (who: Caller) => {
      const { mayHide, mayDelete } = await toldOf(who, sessionId);
      return [mayHide, mayDelete];
    };
    expect(await may(world.admin)).toEqual([true, true]);
    expect(await may(world.member)).toEqual([false, false]);
    await hide(byId(sessionId));
    expect(await may(world.admin)).toEqual([false, false]);
    expect((await toldOf(world.member, sessionId)).hidden).toMatchObject({
      id: null,
      restoredBy: "owner",
    });
  });
});

describe("the cleanup of unused sessions", () => {
  const cleanedUp = async (purgeAfter: Date) => {
    const { sessionId } = await hidingThread(db, world, thread());
    await seedSessionCleanup(db, {
      sessionId,
      workspaceId: world.workspaceId,
      state: "deleted",
      purgeAfter,
    });
    return sessionId;
  };
  const cleanupOf = (sessionId: string) =>
    one(sql`
      SELECT state, restored_at IS NOT NULL AS used FROM session_cleanups
      WHERE session_id = ${sessionId}::uuid`);

  test("hiding calls off the deletion it booked, and its unused days start anew once in sight", async () => {
    const sessionId = await cleanedUp(new Date(Date.now() + 3_600_000));
    const { hiddenId } = await hide(byId(sessionId), world.primaryOwner);
    expect(await cleanupOf(sessionId)).toEqual({
      state: "restored",
      used: true,
    });
    await store.restore({ ...actIn(world, world.primaryOwner), hiddenId });
    expect(await sessionHidingOf(db, sessionId)).toBeNull();
    expect(await cleanupOf(sessionId)).toMatchObject({ state: "restored" });
  });

  test("once its days are over, hiding the conversation does not call it off", async () => {
    const sessionId = await cleanedUp(new Date(Date.now() - 60_000));
    await hide(byId(sessionId), world.primaryOwner);
    expect(await cleanupOf(sessionId)).toMatchObject({ state: "deleted" });
  });
});

describe("a database restored from a backup made before", () => {
  test("is hidden again as it was, and what was restored since is not", async () => {
    const [kept, returned] = [
      await hidingThread(db, world, thread()),
      await hidingThread(db, world, thread()),
    ];
    // A copy hiding leaves out: its person's alone.
    const copy = await copyOf(
      db,
      world,
      kept.sessionId,
      world.member,
      (await hidingDm(db, world)).conversationId,
    );
    const backup = await client.dumpDataDir("none");
    const bucket = deletionBucket();
    const recorded = createPostgresConversationHiding(db, bucket.store);
    const admin = actIn(world, world.admin);
    const hideRecorded = (sessionId: string) =>
      hiddenBy(db, world, world.admin, sessionId, bucket.store);
    await hideRecorded(kept.sessionId);
    const hiddenId = await hideRecorded(returned.sessionId);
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
