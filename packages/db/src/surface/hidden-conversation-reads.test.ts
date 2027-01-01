import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  AgentId,
  SessionId,
  UserId,
  WorkspaceId,
} from "@werft-ai/contracts";
import type { ConversationToolTurn, SessionViewer } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresSessionShareStore } from "../access-control/index.ts";
import { createPostgresChannelSummaryStore } from "../conversations/channel-summaries.ts";
import { createPostgresContextFragmentSource } from "../conversations/context-fragments.ts";
import { createPostgresConversationReadToolStore } from "../conversations/conversation-read-tools.ts";
import { createPostgresConversationTurnListStore } from "../conversations/conversation-turn-list.ts";
import { createPostgresFollowUpStore } from "../conversations/follow-ups.ts";
import { createPostgresTaskProposalStore } from "../conversations/task-proposals.ts";
import { timelineReplies } from "../conversations/timeline-replies.ts";
import { createPostgresAgentGitHubStore } from "../github/agent-github.ts";
import {
  createPostgresEndingNoticeStore,
  createPostgresSessionCleanupAdmin,
  createPostgresSessionReader,
  createPostgresStoppedWaitStore,
} from "../index.ts";
import { createPostgresMemoryRefusalListStore } from "../memory/refusal-list.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { putWords } from "../testing/conversation-words.ts";
import {
  actIn,
  besideAgent,
  HIDING_CHANNEL,
  HIDING_TEAM,
  type HidingTopic,
  type HidingWorld,
  hiddenBy,
  hidingThread,
  hidingWorld,
  viewerIn,
} from "../testing/hiding.ts";
import { idOf } from "../testing/people.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { armedWait } from "../testing/waits.ts";
import { createPostgresUsageReader } from "../usage/usage-reader.ts";
import { createPostgresWaitListStore } from "../waits/wait-list.ts";
import { createPostgresBoundReplyStore } from "./bound-replies.ts";
import { createPostgresJudgmentReviewStore } from "./judgment-review.ts";
import { createPostgresScheduledWork } from "./scheduled-work.ts";
import { createPostgresShadowDayResultStore } from "./shadow-day-results.ts";

// Two threads of one channel with the same things in both: each read shows
// both until an owner hides one, and the other alone after.
const HIDDEN_TS = "1700000001.000100";
const KEPT_TS = "1700000002.000100";
const DAY = 86_400_000;

let client: PGlite;
let db: Database;
let world: HidingWorld;
let hidden: HidingTopic;
let kept: HidingTopic;
let viewer: SessionViewer;
let seen: {
  workspaceId: string;
  agentId: string;
  viewer: { userId: string; agentIds: string[]; presentIn: string[] };
};
// Also what a search finds both by.
const shared = `w${randomUUID().slice(0, 8)}`;
const words = { hidden: `${shared}-hidden`, kept: `${shared}-kept` };

/** What only the one thread's rows hold. */
const marksOf = (topic: HidingTopic, word: string, threadTs: string) => [
  word,
  topic.topicId,
  topic.turnId,
  topic.sessionId,
  threadTs,
];

async function fill(topic: HidingTopic, word: string, threadTs: string) {
  await putWords(db, world, topic, word, { threadTs, besideTs: threadTs });
  const sessionId = topic.sessionId as SessionId;
  await db.execute(sql`
    UPDATE sessions SET cost_usd = 1 WHERE id = ${sessionId}::uuid`);
  // A later post of the thread, which went to the session.
  const laterTs = threadTs.replace(/100$/, "200");
  await db.execute(sql`
    INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
      channel_id, ts, kind, session_id)
    VALUES (${world.workspaceId}::uuid, ${world.agentId}::uuid, ${HIDING_TEAM},
      ${HIDING_CHANNEL}, ${laterTs}, 'mention', ${sessionId}::uuid)`);
  await db.execute(sql`
    UPDATE conversation_judgments SET decision = 'speak',
      reason = 'needs_agent'
    WHERE ${threadTs} = ANY(refs)`);
  // The run `putWords` made just now is the one with no session.
  await db.execute(sql`
    UPDATE routine_runs SET session_id = ${sessionId}::uuid
    WHERE session_id IS NULL`);
  await armedWait(db, {
    workspaceId: world.workspaceId as WorkspaceId,
    agentId: world.agentId as AgentId,
    releaseId: world.releaseId,
    asker: world.member,
    sessionId,
  });
  await db.execute(sql`
    INSERT INTO agent_waits (id, workspace_id, agent_id, session_id,
      armed_turn_sequence, target_kind, repository_id, pull_request_number,
      note, state, end_reason, ended_at, asked_by_kind, asked_by_id, expires_at)
    VALUES (gen_random_uuid(), ${world.workspaceId}::uuid,
      ${world.agentId}::uuid, ${sessionId}::uuid, 1, 'pr_checks', 'acme/other',
      2, NULL, 'ended', 'expired', now(), 'user', ${idOf(world.member)},
      now() + interval '1 day')`);
  // One the conversation set itself, which ends when its thread is hidden.
  await db.execute(sql`
    INSERT INTO agent_waits (id, workspace_id, agent_id, topic_id,
      armed_turn_id, source_ts, target_kind, repository_id,
      pull_request_number, note, state, asked_by_kind, asked_by_id, expires_at)
    VALUES (gen_random_uuid(), ${world.workspaceId}::uuid,
      ${world.agentId}::uuid, ${topic.topicId}::uuid, ${topic.turnId}::uuid,
      ${threadTs}, 'pr_merged', 'acme/app', 7, ${word}, 'waiting', 'user',
      ${idOf(world.member)}, now() + interval '9 days')`);
  const endingId = randomUUID();
  await db.execute(sql`
    INSERT INTO session_endings (receipt_id, session_id, open_push_ids, work,
      told_at, gone_at)
    VALUES (${endingId}::uuid, ${sessionId}::uuid, '{}'::uuid[],
      '[{"kind": "other", "outcome": "unknown"}]'::jsonb, now(), now())`);
  await db.execute(sql`
    INSERT INTO session_ending_notices (receipt_id, user_id, asked_as, way)
    VALUES (${endingId}::uuid, ${idOf(world.member)}::uuid, 'requester',
      'inbox')`);
  const [memory] = rowsOf<{ id: string }>(
    await db.execute(sql`
      INSERT INTO memory_documents (id, workspace_id, scope, agent_id, path,
        state)
      VALUES (gen_random_uuid(), ${world.workspaceId}::uuid, 'agent',
        ${world.agentId}::uuid, ${`${randomUUID()}.md`}, 'quarantined')
      RETURNING id`),
  );
  await db.execute(sql`
    INSERT INTO memory_revisions (document_id, revision, title, body,
      body_sha256, scan_status, author_session_id)
    VALUES (${memory?.id}::uuid, 1, 'held', 'held', repeat('0', 64),
      'quarantined', ${sessionId}::uuid)`);
  await db.execute(sql`
    INSERT INTO receipts (id, owner_id, operation, target_ref, status)
    VALUES (gen_random_uuid(), ${world.workspaceId}, 'rerun_workflow',
      ${JSON.stringify({ session_id: sessionId })}::jsonb, 'succeeded')`);
  await seedSessionCleanup(db, {
    sessionId,
    workspaceId: world.workspaceId,
    state: "notified",
  });
}

/** The read tools' view of a turn in a third thread of the channel. */
const toolTurn = (): ConversationToolTurn => ({
  turnId: randomUUID() as ConversationToolTurn["turnId"],
  workspaceId: world.workspaceId,
  agentId: world.agentId,
  conversationId: hidden.conversationId,
  topicId: randomUUID() as ConversationToolTurn["topicId"],
  requester: { kind: "user", id: idOf(world.member) },
  installationId: world.installationId,
  place: {
    kind: "channel",
    teamId: HIDING_TEAM,
    channelId: HIDING_CHANNEL,
    private: false,
  },
  thread: null,
});

const cleanupList = () =>
  createPostgresSessionCleanupAdmin(db).list({
    workspaceId: world.workspaceId,
    viewer,
    list: "notified",
    cursor: undefined,
    limit: 10,
  });

async function routineRuns() {
  const store = createPostgresRoutineStore(db);
  const all = await store.list(world.workspaceId, world.agentId);
  return Promise.all(
    all.map((routine) => store.runPage(routine.id, { viewer, size: 10 })),
  );
}

const waitsOf = (state: "open" | "ended") =>
  createPostgresWaitListStore(db).page({
    workspaceId: world.workspaceId as WorkspaceId,
    agentId: null,
    askedBy: null,
    sessionId: null,
    viewer,
    state,
    cursor: undefined,
    limit: 10,
  });

const READS: Record<string, () => Promise<unknown>> = {
  "the session list, searched by title": () =>
    createPostgresSessionReader(db).listSessions(
      world.workspaceId,
      { q: shared, limit: 10 },
      viewer,
    ),
  "the sessions an owner may end, whoever sees them": () =>
    createPostgresSessionShareStore(db).listForAdmin(world.workspaceId, 10),
  "the sessions the cleanup is to delete": cleanupList,
  "the costliest sessions": () =>
    createPostgresUsageReader(db).usageSessions(
      { kind: "installation" },
      {
        ownerId: world.workspaceId,
        viewer,
        period: { since: new Date(Date.now() - DAY) },
        limit: 10,
      },
    ),
  "the runs of a routine": routineRuns,
  "what an agent waits for": () => waitsOf("open"),
  "what an agent waited for": () => waitsOf("ended"),
  "an agent's GitHub activity": () =>
    createPostgresAgentGitHubStore(db).activity(
      world.workspaceId,
      world.agentId,
      viewer,
      10,
    ),
  "an agent's conversation turns": () =>
    createPostgresConversationTurnListStore(db).page({
      ...seen,
      rootKinds: null,
      cursor: undefined,
      limit: 10,
    }),
  "an agent's follow-ups": () =>
    createPostgresFollowUpStore(db).page({
      ...seen,
      agentIds: [world.agentId],
      state: null,
      cursor: undefined,
      limit: 10,
    }),
  "a follow-up opened by its id": async () => {
    const all = rowsOf<{ id: string }>(
      await db.execute(sql`
        SELECT id FROM conversation_follow_ups
        WHERE workspace_id = ${world.workspaceId}::uuid`),
    );
    const store = createPostgresFollowUpStore(db);
    return Promise.all(all.map(({ id }) => store.find(world.workspaceId, id)));
  },
  "what an agent is to look back at, as it is asked in words": () =>
    createPostgresScheduledWork(db).lookBacks(world.workspaceId, world.agentId),
  "the stopped waits a person is told of": () =>
    createPostgresStoppedWaitStore(db).list({
      workspaceId: world.workspaceId as WorkspaceId,
      askedBy: idOf(world.member) as UserId,
      viewer,
      limit: 10,
    }),
  "what of an ended session a person is told of": () =>
    createPostgresEndingNoticeStore(db).list({
      workspaceId: world.workspaceId as WorkspaceId,
      userId: idOf(world.member) as UserId,
      viewer,
      limit: 10,
    }),
  "who wrote the memory held for a person to look over": () =>
    createPostgresMemoryRefusalListStore(db, "disabled").heldPage({
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      viewer,
      cursor: undefined,
      limit: 10,
    }),
  "the tasks proposed to a person": () =>
    createPostgresTaskProposalStore(db).openPage({
      ...seen,
      // One inside the agent, as an owner is.
      userId: idOf(world.admin),
      limit: 10,
    }),
  "the judgments an agent's manager looks over": () =>
    createPostgresJudgmentReviewStore(db).recent({
      ...seen,
      since: new Date(Date.now() - DAY),
      limit: 10,
    }),
  "the first day's examples": () =>
    createPostgresShadowDayResultStore(db).examples({
      ...seen,
      startedAt: new Date(Date.now() - DAY),
      endedAt: new Date(Date.now() + DAY),
      limit: 10,
    }),
  "the home timeline": () =>
    timelineReplies(db, {
      ...seen,
      since: new Date(Date.now() - DAY).toISOString(),
      until: new Date(Date.now() + DAY).toISOString(),
      userId: idOf(world.admin),
      everyAgent: true,
      outcome: null,
      cursor: undefined,
      limit: 10,
    }),
  "the channel's summary": () =>
    createPostgresChannelSummaryStore(db).read({
      workspaceId: world.workspaceId,
      teamId: HIDING_TEAM,
      channelId: HIDING_CHANNEL,
    }),
  "what a turn elsewhere in the channel is given to read": () =>
    createPostgresContextFragmentSource(db).read({
      kind: "channel",
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      teamId: HIDING_TEAM,
      channelId: HIDING_CHANNEL,
    }),
  "the turns an agent can look back on": () =>
    createPostgresConversationReadToolStore(db).endedTurns({
      turn: toolTurn(),
      topicOnly: false,
      limit: 10,
    }),
  "the tasks an agent can look up": () =>
    createPostgresConversationReadToolStore(db).openTasks({
      turn: toolTurn(),
      viewer,
      limit: 10,
    }),
};

const showing = async (marks: readonly string[], read: string) => {
  const shown = JSON.stringify(await READS[read]?.());
  return marks.some((mark) => shown.includes(mark));
};

describe("a thread an owner hid", () => {
  const before = new Map<string, boolean>();

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    world = await hidingWorld(db);
    viewer = viewerIn(world, world.member);
    seen = {
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      viewer: {
        userId: idOf(world.member),
        agentIds: [world.agentId],
        presentIn: [],
      },
    };
    hidden = await hidingThread(db, world, HIDDEN_TS);
    kept = await hidingThread(db, world, KEPT_TS);
    await fill(hidden, words.hidden, HIDDEN_TS);
    await fill(kept, words.kept, KEPT_TS);
    const marks = marksOf(hidden, words.hidden, HIDDEN_TS);
    for (const read of Object.keys(READS)) {
      before.set(read, await showing(marks, read));
    }
    await hiddenBy(db, world, world.admin, hidden.sessionId);
  }, 120_000);
  afterAll(() => client.close());

  test.each(Object.keys(READS))("is in %s no more", async (read) => {
    expect({
      before: before.get(read),
      after: await showing(marksOf(hidden, words.hidden, HIDDEN_TS), read),
      other: await showing(marksOf(kept, words.kept, KEPT_TS), read),
    }).toEqual({ before: true, after: false, other: true });
  });

  test("an agent that asks Slack for the channel's messages is given none of the thread's", async () => {
    const at = (ts: string, threadTs?: string) => ({
      teamId: HIDING_TEAM,
      channelId: HIDING_CHANNEL,
      ts,
      threadTs,
    });
    const withheld = await createPostgresConversationReadToolStore(
      db,
    ).withheldAmong(world.workspaceId, [
      at(HIDDEN_TS),
      at("1700000001.000900", HIDDEN_TS),
      at(KEPT_TS),
      at("1700000002.000900", KEPT_TS),
    ]);
    expect(withheld.map((message) => message.ts).sort()).toEqual([
      HIDDEN_TS,
      "1700000001.000900",
    ]);
  });

  test("a new post there finds it hidden, whichever agent hears it, and one in another thread does not", async () => {
    const replies = createPostgresBoundReplyStore(db);
    const beside = await besideAgent(db, world);
    const hiddenAt = async (installationId: string, threadTs: string) =>
      (await replies.hiddenByAdmin({
        installationId,
        channelId: HIDING_CHANNEL,
        threadTs,
      })) !== null;
    expect([
      await hiddenAt(world.installationId, HIDDEN_TS),
      await hiddenAt(beside.installationId, HIDDEN_TS),
      await hiddenAt(world.installationId, KEPT_TS),
      // Where a routine's next run posts.
      await hiddenAt(world.installationId, "1700000003.000100"),
    ]).toEqual([true, true, false, false]);
  });

  test("the cleanup counts none of its sessions, and brings none back", async () => {
    expect((await cleanupList()).counts.notified).toBe(1);
    await seedSessionCleanup(db, {
      sessionId: hidden.sessionId,
      workspaceId: world.workspaceId,
      state: "deleted",
    });
    const act = actIn(world, world.admin);
    expect(
      await createPostgresSessionCleanupAdmin(db).restore({
        workspaceId: world.workspaceId,
        sessionId: hidden.sessionId,
        userId: act.userId,
        principal: act.principal,
        receiptId: act.receiptId,
      }),
    ).toEqual({ outcome: "not_found" });
    const [row] = rowsOf<{ state: string }>(
      await db.execute(sql`
        SELECT state FROM session_cleanups
        WHERE session_id = ${hidden.sessionId}::uuid`),
    );
    expect(row?.state).toBe("deleted");
  });
});
