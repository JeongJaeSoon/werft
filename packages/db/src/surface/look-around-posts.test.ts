import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type LookAroundImportance,
  type LookAroundSource,
  slackNoticeText,
  type TaskProposalId,
  type UserId,
} from "@werft-ai/contracts";
import {
  type ClaimedRoutine,
  LOOK_AROUND_CHANNEL_SHARED_CODE,
  LOOK_AROUND_SHARING_UNCONFIRMED_CODE,
  OUTSIDERS_PRESENT_CODE,
  OUTSIDERS_UNCONFIRMED_CODE,
  type SurfaceOutboxBody,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationStore } from "../conversations/conversation-store.ts";
import {
  deleteHiddenConversation,
  insertHiddenConversation,
} from "../conversations/hidden-conversation-rows.ts";
import { createPostgresTaskProposalStore } from "../conversations/task-proposals.ts";
import { recordUpdateSession } from "../package-security/index.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import {
  goesOnFromUpdate,
  updateWorkClosedToGuests,
} from "../sessions/index.ts";
import { removeAllRecords } from "../testing/conversation-records.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { packagesRepository } from "../testing/package-sessions.ts";
import {
  type RoutineWorld,
  RUN_READER,
  routineInput,
  routineWorld,
} from "../testing/routines.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { removeConversationRecords } from "./conversation-records.ts";
import {
  createPostgresLookAroundPosts,
  deleteLookAroundProposals,
  lookAroundPostKey,
  lookAroundProposalKey,
} from "./look-around-posts.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import { proposalCardOf } from "./slack-prompt-card.ts";
import { createPostgresTaskProposalMessages } from "./task-proposal-messages.ts";

describe("what a look-around run proposed, in its routine's channel", () => {
  let client: PGlite;
  let db: Database;
  let world: RoutineWorld;

  beforeEach(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    world = await routineWorld(db);
  }, 60_000);

  afterEach(async () => {
    await client.close();
  });

  const DAY = 86_400_000;
  const SOURCE: LookAroundSource = {
    id: "src-issues",
    kind: "issues",
    repositoryId: randomUUID(),
  };
  const MARKS = [{ sourceId: SOURCE.id, mark: "2026-12-20" }];

  const startDue = ({ routine }: ClaimedRoutine) => ({
    start: routine.nextRunAt ?? Date.now(),
    skipped: null,
    nextRunAt: (routine.nextRunAt ?? Date.now()) + DAY,
    marks: MARKS,
  });

  /** A look-around routine's run, over and in channel C1 unless told. */
  async function run(state: "ended" | "open" = "ended", channelId = "C1") {
    const store = createPostgresRoutineStore(db);
    const routine = await store.create(
      routineInput(world, {
        kind: "look_around",
        sources: [SOURCE],
        channelId,
      }),
    );
    const claim = await store.claim(startDue, { routineId: routine.id });
    if (claim?.run == null) throw new Error("no run");
    if (state === "ended") {
      await client.query(
        "UPDATE routine_runs SET state = 'ended', ended_at = now(), place_reads = '[]' WHERE id = $1",
        [claim.run.id],
      );
    }
    return { runId: claim.run.id, routineId: routine.id, name: routine.name };
  }

  // Each proposal opens a millisecond after the one before, as it is posted.
  let made = 0;

  /** An open proposal offering `offer`, or past its time when told. */
  async function proposal(
    runId: string,
    offer: string,
    expired = false,
    importance: LookAroundImportance | null = null,
  ) {
    const id = randomUUID() as TaskProposalId;
    made += 1;
    await client.query(
      `INSERT INTO task_proposals (id, workspace_id, agent_id, source_kind,
         routine_run_id, target_key, draft, state, opened_at, expires_at,
         importance)
       VALUES ($1, $2, $3, 'look_around', $4, $5, $6, 'open',
         $7::timestamptz - interval '1 day', $7, $8)`,
      [
        id,
        world.workspaceId,
        world.agentId,
        runId,
        `issue:${id}`,
        {
          goal: "Work on it and answer in this thread; push nothing.",
          doneWhen: "it is done",
          repository: null,
          offer,
          changes: true,
        },
        new Date(Date.now() + (expired ? -60_000 : DAY) + made),
        importance,
      ],
    );
    return id;
  }

  const rows = async () =>
    (
      await client.query<{
        dedupe_key: string;
        kind: string;
        channel_id: string;
        thread_ts: string;
        body: Pick<
          SurfaceOutboxBody,
          "text" | "locale" | "proposal_id" | "starts"
        >;
      }>(
        "SELECT dedupe_key, kind, channel_id, thread_ts, body FROM slack_outbox WHERE kind LIKE 'look_around_%' ORDER BY seq",
      )
    ).rows;

  const post = () => createPostgresLookAroundPosts(db)(50);

  test("a run's one proposal goes once to the top of the channel as its card, with what it offers and never the task's instructions, however often it is asked for", async () => {
    const { runId } = await run();
    const id = await proposal(runId, "fix the flaky test");
    await post();
    await post();
    const [card, ...more] = await rows();
    expect(more).toEqual([]);
    const locale = card?.body.locale ?? "en";
    expect(card).toEqual({
      dedupe_key: lookAroundProposalKey(id),
      kind: "look_around_proposal",
      channel_id: "C1",
      thread_ts: "",
      body: {
        text: "fix the flaky test",
        proposal_id: id,
        // Its task goes on in the card's own thread.
        starts: { changes: true, new_thread: false },
        locale,
      },
    });
  });

  test("a proposal drafted before cards had an offer goes up as its goal, saying only where its task goes on", async () => {
    const { runId } = await run();
    const id = await proposal(runId, "unsaid");
    await client.query(`UPDATE task_proposals SET draft = $2 WHERE id = $1`, [
      id,
      { goal: "fix it", doneWhen: "it is done", repository: null },
    ]);
    await post();
    expect((await rows())[0]?.body).toMatchObject({
      text: "fix it",
      starts: { new_thread: false },
    });
  });

  test("more than one go under one post listing them, and each card goes in its thread once Slack has the post", async () => {
    const { runId, name } = await run();
    const first = await proposal(runId, "fix the flaky test");
    const second = await proposal(runId, "close the stale issue");
    await post();
    await post();
    const [top, ...more] = await rows();
    expect(more).toEqual([]);
    const locale = top?.body.locale ?? "en";
    expect(top).toEqual({
      dedupe_key: lookAroundPostKey(runId),
      kind: "look_around_post",
      channel_id: "C1",
      thread_ts: "",
      body: {
        text: [
          slackNoticeText(locale, {
            message: "lookAroundPostHeading",
            count: 2,
          }).replaceAll("{name}", name),
          "",
          "1. fix the flaky test",
          "2. close the stale issue",
        ].join("\n"),
        locale,
      },
    });

    await client.query(
      "UPDATE slack_outbox SET status = 'sent', slack_ts = '100.000200' WHERE dedupe_key = $1",
      [lookAroundPostKey(runId)],
    );
    await post();
    await post();
    const cards = (await rows()).slice(1);
    // The task of a card in the list goes on under a post of its own.
    const starts = { changes: true, new_thread: true };
    expect(
      cards.map((card) => [card.dedupe_key, card.thread_ts, card.body.starts]),
    ).toEqual([
      [lookAroundProposalKey(first), "100.000200", starts],
      [lookAroundProposalKey(second), "100.000200", starts],
    ]);
  });

  const sent = (key: string, ts: string) =>
    client.query(
      "UPDATE slack_outbox SET status = 'sent', slack_ts = $2 WHERE dedupe_key = $1",
      [key, ts],
    );

  test("a run's post lists the most important first, whenever each was proposed, and its cards go in its thread in that order", async () => {
    const { runId } = await run();
    const low = await proposal(runId, "tidy the readme", false, "low");
    const unsaid = await proposal(runId, "close the stale issue");
    const high = await proposal(runId, "fix the failing deploy", false, "high");
    const medium = await proposal(runId, "rename the flag", false, "medium");
    await post();
    const [top] = await rows();
    expect(top?.body.text.split("\n").slice(2)).toEqual([
      "1. fix the failing deploy",
      "2. close the stale issue",
      "3. rename the flag",
      "4. tidy the readme",
    ]);
    await sent(lookAroundPostKey(runId), "100.000200");
    await post();
    expect((await rows()).slice(1).map((card) => card.dedupe_key)).toEqual(
      [high, unsaid, medium, low].map(lookAroundProposalKey),
    );
  });

  test("nothing goes up for a run still open, a proposal past its time or no longer open, or a run's proposals while its post waits for Slack", async () => {
    const open = await run("open");
    await proposal(open.runId, "still looking");
    const over = await run();
    await proposal(over.runId, "too late", true);
    const withdrawn = await run();
    await client.query(
      "UPDATE task_proposals SET state = 'withdrawn', ended_at = now() WHERE id = $1",
      [await proposal(withdrawn.runId, "taken back")],
    );
    await post();
    expect(await rows()).toEqual([]);

    const waiting = await run();
    await proposal(waiting.runId, "one");
    await proposal(waiting.runId, "two");
    await post();
    await post();
    expect((await rows()).map((row) => row.kind)).toEqual(["look_around_post"]);
  });

  test.each(["pending", "failed"])(
    "a pass full of proposals whose post is %s still posts another channel's",
    async (status) => {
      const stuck = await run();
      for (let n = 1; n <= 10; n += 1) {
        await proposal(stuck.runId, `goal ${n}`, false, "high");
      }
      const pass = createPostgresLookAroundPosts(db);
      await pass(10);
      await client.query(
        "UPDATE slack_outbox SET status = $2 WHERE dedupe_key = $1",
        [lookAroundPostKey(stuck.runId), status],
      );
      const other = await run("ended", "C2");
      const id = await proposal(other.runId, "fix the flaky test");
      await pass(10);
      expect(
        (await rows()).map((row) => [row.dedupe_key, row.channel_id]),
      ).toEqual([
        [lookAroundPostKey(stuck.runId), "C1"],
        [lookAroundProposalKey(id), "C2"],
      ]);
    },
  );

  const statesOf = async (runId: string) =>
    (
      await client.query<{ state: string; withdrawn_reason: string | null }>(
        "SELECT state, withdrawn_reason FROM task_proposals WHERE routine_run_id = $1 ORDER BY opened_at",
        [runId],
      )
    ).rows.map((row) => [row.state, row.withdrawn_reason]);
  /** What the routine's next run compares its places with; null opens it. */
  const lastMarks = (routineId: string) =>
    createPostgresRoutineStore(db).lastMarks(routineId);
  const failed = (key: string, code: string | null, status = "failed") =>
    client.query(
      "UPDATE slack_outbox SET status = $2, error_code = $3 WHERE dedupe_key = $1",
      [key, status, code],
    );

  test.each([
    ["Slack refused it", "failed", "channel_not_found", true],
    ["it was given up with no code", "failed", null, true],
    ["Slack took it without naming its post", "failed", "missing_ts", false],
    ["its answer alone was lost", "uncertain", null, false],
    ["the channel is shared", "failed", LOOK_AROUND_CHANNEL_SHARED_CODE, false],
    [
      "nobody could say whether the channel is shared",
      "failed",
      LOOK_AROUND_SHARING_UNCONFIRMED_CODE,
      false,
    ],
    ["it is still to go out", "pending", null, false],
  ])(
    "a proposal whose card did not go up is taken back when Slack did not take it, and only then does the next run look again at places that did not change: %s",
    async (_, status, code, taken) => {
      const { runId, routineId } = await run();
      const id = await proposal(runId, "fix the flaky test");
      await post();
      await failed(lookAroundProposalKey(id), code, status);
      await post();
      expect(await statesOf(runId)).toEqual([
        taken ? ["withdrawn", "unposted"] : ["open", null],
      ]);
      expect(await lastMarks(routineId)).toEqual(taken ? null : MARKS);
      expect(await rows()).toHaveLength(1);
    },
  );

  test("[보안] the list post and each card have as their sources the posts their proposals are about, and a card not sent as one of those was deleted takes its proposal back", async () => {
    const { runId } = await run();
    const post0 = { team_id: "T1", channel_id: "C0OTHER", ts: "1.000100" };
    const post1 = { ...post0, ts: "2.000100" };
    const ids = [await proposal(runId, "one"), await proposal(runId, "two")];
    for (const [at, { team_id, channel_id, ts }] of [post0, post1].entries()) {
      await client.query(
        "INSERT INTO task_proposal_sources (proposal_id, workspace_id, team_id, channel_id, ts) VALUES ($1, $2, $3, $4, $5)",
        [ids[at], world.workspaceId, team_id, channel_id, ts],
      );
    }
    await post();
    await sent(lookAroundPostKey(runId), "100.000200");
    await post();
    const kept = await client.query<{ sources: unknown }>(
      "SELECT sources FROM slack_outbox WHERE kind LIKE 'look_around_%' ORDER BY seq",
    );
    expect(kept.rows.map(({ sources }) => sources)).toEqual(
      [[post0, post1], [post0], [post1]].map((direct) => ({
        direct,
        inherited: [],
      })),
    );
    await failed(lookAroundProposalKey(ids[0] ?? ""), null, "voided_by_delete");
    await post();
    expect(await statesOf(runId)).toEqual([
      ["withdrawn", "target_gone"],
      ["open", null],
    ]);
  });

  test("one about a post in a thread an owner hid is not posted, listed or started from its card until the thread is restored", async () => {
    await channelConversation();
    const at = { teamId: "T1", channelId: "C0OTHER", threadTs: "1.000100" };
    const about = async (offer: string) => {
      const id = await proposal((await run()).runId, offer);
      await client.query(
        "INSERT INTO task_proposal_sources (proposal_id, workspace_id, team_id, channel_id, ts) VALUES ($1, $2, $3, $4, $5)",
        [id, world.workspaceId, at.teamId, at.channelId, at.threadTs],
      );
      return id;
    };
    const hiddenId = randomUUID();
    const reader = await person();
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
      [world.workspaceId, reader],
    );
    const known = async (id: string) => [
      (await startable(id)) !== null,
      (
        await createPostgresTaskProposalStore(db).openPage({
          workspaceId: world.workspaceId,
          userId: reader,
          viewer: { userId: reader, agentIds: [world.agentId], presentIn: [] },
          limit: 10,
        })
      ).items.some((item) => item.proposalId === id),
    ];

    const up = await about("one");
    await post();
    await sent(lookAroundProposalKey(up), "100.000300");
    const shown = await known(up);
    expect(shown[0]).toBe(true);
    const unposted = await about("two");
    await insertHiddenConversation(db, {
      id: hiddenId,
      workspaceId: world.workspaceId,
      sessionId: null,
      topicId: randomUUID(),
      thread: at,
      reason: "mistake",
      userId: null,
      saw: false,
      at: new Date(),
    });
    await post();
    expect(await known(up)).toEqual([false, false]);
    expect((await rows()).map((row) => row.body.proposal_id)).toEqual([up]);

    await deleteHiddenConversation(db, hiddenId);
    await post();
    expect(await known(up)).toEqual(shown);
    expect((await rows()).map((row) => row.body.proposal_id)).toEqual([
      up,
      unposted,
    ]);
  });

  test("a proposal not posted yet is not posted once its run's session was cleaned up", async () => {
    const { runId } = await run();
    await proposal(runId, "fix the flaky test");
    await client.query(
      "UPDATE routine_runs SET session_id = $2, session_tokens_at_start = 0, turn_sequence = 1 WHERE id = $1",
      [runId, world.sessionId],
    );
    await client.exec("SET session_replication_role = replica");
    await client.query(
      `INSERT INTO session_cleanups (session_id, workspace_id, state,
         notice_id, period_days, last_used_at, notified_at, slack_notice,
         notice_settled_at, delete_after, deleted_at, purge_after)
       VALUES ($1, $2, 'deleted', gen_random_uuid(), 30, now(), now(),
         'no_thread', now(), now(), now(), now())`,
      [world.sessionId, world.workspaceId],
    );
    await client.exec("SET session_replication_role = origin");
    await post();
    expect(await rows()).toEqual([]);
    await client.query("DELETE FROM session_cleanups");
    await post();
    expect(await rows()).toHaveLength(1);
  });

  test("the post a run's cards go under not going up takes all of them back; one card of a post that did, that one alone, and never one already over", async () => {
    const unlisted = await run();
    await proposal(unlisted.runId, "one");
    await proposal(unlisted.runId, "two");
    const listed = await run();
    const refused = await proposal(listed.runId, "three");
    const started = await proposal(listed.runId, "four");
    await proposal(listed.runId, "five");
    await post();
    await failed(lookAroundPostKey(unlisted.runId), "channel_not_found");
    await sent(lookAroundPostKey(listed.runId), "100.000200");
    await post();
    await failed(lookAroundProposalKey(refused), "channel_not_found");
    await failed(lookAroundProposalKey(started), "channel_not_found");
    await client.query(
      "UPDATE task_proposals SET state = 'expired', ended_at = now() WHERE id = $1",
      [started],
    );
    await post();
    expect(await statesOf(unlisted.runId)).toEqual([
      ["withdrawn", "unposted"],
      ["withdrawn", "unposted"],
    ]);
    expect(await statesOf(listed.runId)).toEqual([
      ["withdrawn", "unposted"],
      ["expired", null],
      ["open", null],
    ]);
  });

  test.each([
    ["the post of its cards did not go up", true, ["withdrawn", "withdrawn"]],
    ["its post did, and one card alone did not", false, ["withdrawn", "open"]],
  ])(
    "after a run whose proposals did not all go up, the next one looks again at places that did not change: %s",
    async (_, postLost, states) => {
      const { runId, routineId } = await run();
      const first = await proposal(runId, "one");
      await proposal(runId, "two");
      await post();
      expect(await lastMarks(routineId)).toEqual(MARKS);
      if (postLost) {
        await failed(lookAroundPostKey(runId), "channel_not_found");
      } else {
        await sent(lookAroundPostKey(runId), "100.000200");
        await post();
        await failed(lookAroundProposalKey(first), "channel_not_found");
      }
      await post();
      expect((await statesOf(runId)).map(([state]) => state)).toEqual(states);
      expect(await lastMarks(routineId)).toBeNull();
    },
  );

  /** The agent's in the routine's channel, made after its likes elsewhere. */
  const channelConversation = async () => {
    const other = await fixtureAgent(db, {
      id: randomUUID(),
      workspaceId: world.workspaceId,
      managingTeamId: await fixtureTeam(db, world.workspaceId),
      slug: "other",
      name: "other",
    });
    const of = async (agentId: string, teamId: string, channelId: string) =>
      (
        await createPostgresConversationStore(db).findOrCreateConversation({
          kind: "channel",
          workspaceId: world.workspaceId,
          agentId,
          teamId,
          channelId,
        })
      ).id;
    await of(other, "T1", "C1");
    await of(world.agentId, "T2", "C1");
    await of(world.agentId, "T1", "C9");
    return of(world.agentId, "T1", "C1");
  };
  const startable = (id: string, agentId = world.agentId) =>
    createPostgresTaskProposalStore(db).startable({
      proposalId: id as TaskProposalId,
      agentId,
    });
  const person = async () => {
    const id = randomUUID();
    await client.query(
      "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'person')",
      [id, `${id}@example.invalid`],
    );
    return id as UserId;
  };

  test("a card a press finds is the one in Slack, in its routine's channel, judged in the channel's conversation", async () => {
    const conversationId = await channelConversation();
    const [binding] = (
      await client.query<{ id: string }>(
        "SELECT id FROM surface_bindings WHERE agent_id = $1 AND external_surface_id = 'C1'",
        [world.agentId],
      )
    ).rows;
    const alone = await run();
    const id = await proposal(alone.runId, "fix the flaky test");
    await post();
    expect(await startable(id)).toBeNull();
    await sent(lookAroundProposalKey(id), "100.000300");
    expect(await startable(id)).toMatchObject({
      proposalId: id,
      conversationId,
      topicId: null,
      turnId: null,
      sourceTs: "100.000300",
      lookAround: {
        cardTs: "100.000300",
        startPostTs: null,
        pastExpiry: false,
      },
      thread: {
        teamId: "T1",
        channelId: "C1",
        threadTs: "100.000300",
        surfaceBindingId: binding?.id,
      },
      shareScope: null,
    });
    expect(await startable(id, randomUUID())).toBeNull();
    // Its time up, before the pass closes it.
    await client.query(
      "UPDATE task_proposals SET opened_at = now() - interval '2 days', expires_at = now() WHERE id = $1",
      [id],
    );
    expect(await startable(id)).toMatchObject({
      state: "open",
      lookAround: { pastExpiry: true },
    });
    // A private channel's task is its members' alone.
    await client.query(
      "UPDATE surface_bindings SET surface_kind = 'private_channel' WHERE id = $1",
      [binding?.id],
    );
    expect((await startable(id))?.shareScope).toBe("private_channel");
    await client.query(
      "UPDATE surface_bindings SET status = 'revoked', revoked_at = now() WHERE id = $1",
      [binding?.id],
    );
    expect((await startable(id))?.thread.surfaceBindingId).toBeNull();

    const listed = await run();
    const first = await proposal(listed.runId, "one");
    await proposal(listed.runId, "two");
    await post();
    await sent(lookAroundPostKey(listed.runId), "100.000400");
    await post();
    await sent(lookAroundProposalKey(first), "100.000500");
    expect(await startable(first)).toMatchObject({
      sourceTs: "100.000500",
      lookAround: {
        cardTs: "100.000500",
        startPostTs: null,
        withdrawnReason: null,
      },
      thread: { threadTs: "100.000400" },
    });
    await createPostgresTaskProposalStore(db).withdrawForTarget({
      proposalId: first as TaskProposalId,
      agentId: world.agentId,
      reason: "target_closed",
    });
    expect((await startable(first))?.lookAround?.withdrawnReason).toBe(
      "target_closed",
    );
  });

  test("once its card is in Slack those inside the agent list it, under its routine and the channel's conversation, and may skip it", async () => {
    const conversationId = await channelConversation();
    const proposals = createPostgresTaskProposalStore(db);
    const joined = async (role: "owner" | "member") => {
      const userId = await person();
      await client.query(
        "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, $3)",
        [world.workspaceId, userId, role],
      );
      return userId;
    };
    const admin = await joined("owner");
    const present = (userId: string) => ({
      userId,
      agentIds: [world.agentId],
      presentIn: [conversationId],
    });
    const listed = async (userId: string, routineId?: string) =>
      (
        await proposals.openPage({
          workspaceId: world.workspaceId,
          userId,
          viewer: present(userId),
          ...(routineId === undefined ? {} : { routineId }),
          limit: 10,
        })
      ).items;
    const ids = async (userId: string, routineId?: string) =>
      (await listed(userId, routineId)).map((item) => item.proposalId);

    const { runId, routineId, name } = await run();
    const id = (await proposal(runId, "fix the flaky test")) as TaskProposalId;
    const skip = () =>
      proposals.skip({
        workspaceId: world.workspaceId,
        userId: admin,
        viewer: present(admin),
        proposalId: id,
      });
    await post();
    expect([await ids(admin), await skip()]).toEqual([[], false]);
    await sent(lookAroundProposalKey(id), "100.000300");
    expect(await listed(admin)).toMatchObject([
      {
        proposalId: id,
        agentId: world.agentId,
        routine: { id: routineId, name, runId },
        conversationId,
        draft: { offer: "fix the flaky test", doneWhen: "it is done" },
        words: null,
        reason: null,
        repositoryReads: [],
        thread: { teamId: "T1", channelId: "C1", threadTs: "100.000300" },
      },
    ]);
    expect(await ids(await joined("member"))).toEqual([]);

    const other = await run();
    const first = await proposal(other.runId, "one");
    await proposal(other.runId, "two");
    await post();
    await sent(lookAroundPostKey(other.runId), "100.000400");
    await post();
    await sent(lookAroundProposalKey(first), "100.000500");
    expect(await ids(admin)).toEqual([id, first as TaskProposalId]);
    const [inList, ...rest] = await listed(admin, other.routineId);
    expect([inList?.proposalId, inList?.thread?.threadTs, rest]).toEqual([
      first as TaskProposalId,
      "100.000400",
      [],
    ]);

    // Its page is gone with the routine; the proposal is still up in Slack.
    await createPostgresRoutineStore(db).remove(other.routineId);
    expect((await listed(admin)).map((item) => item.routine)).toEqual([
      { id: routineId, name, nameShownTo: null, runId },
      null,
    ]);
    expect([await skip(), await ids(admin)]).toEqual([
      true,
      [first as TaskProposalId],
    ]);
  });

  /** The agent's home channel in the routine's install. */
  const home = async (channelId = "C0HOME", mode = "on") => {
    await known(channelId, "public_channel");
    await client.query(
      "UPDATE surface_bindings SET home = true, mode = $2 WHERE external_surface_id = $1",
      [channelId, mode],
    );
  };
  /** What the channel is known to be from now on; null for not known. */
  const known = (channelId: string, kind: string | null) =>
    client.query(
      `WITH kept AS (
         UPDATE surface_bindings SET surface_kind = $5,
           status = CASE WHEN $5::text IS NULL THEN 'pending_approval' ELSE 'ready' END
         WHERE external_surface_id = $4 RETURNING 1)
       INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
         installation_id, external_surface_id, surface_kind, mode, home,
         ceiling_actions, ceiling_disclosure)
       SELECT gen_random_uuid(), $1, $2, 'slack', $3, $4, $5, 'on', false, '{}',
         'summary' WHERE NOT EXISTS (SELECT 1 FROM kept)`,
      [world.workspaceId, world.agentId, world.installationId, channelId, kind],
    );
  /** A run over that read `channels`, public, whichever its routine's own is. */
  const watching = async (...channels: string[]) => {
    const made = await run();
    for (const [n, channelId] of channels.entries()) {
      await known(channelId, "public_channel");
      await client.query(
        `INSERT INTO look_around_channels (run_id, source_id, channel_id,
           channel_name, state, turn_id)
         VALUES ($1, $2, $3, $4, 'read', $5)`,
        [made.runId, randomUUID(), channelId, `name-${n}`, randomUUID()],
      );
    }
    return made;
  };

  test("a run that read any other channel goes up in the agent's home channel, for members alone, naming where it looked; one that read its own alone goes up there", async () => {
    await home();
    const elsewhere = await watching("C1", "C2");
    const first = await proposal(elsewhere.runId, "one");
    await proposal(elsewhere.runId, "two");
    const own = await watching("C1");
    const third = await proposal(own.runId, "three");
    await post();
    await sent(lookAroundPostKey(elsewhere.runId), "100.000200");
    // Home no more, the rest of the list still goes under its post.
    await client.query("UPDATE surface_bindings SET home = false");
    await post();
    const kept = (await rows()).map(({ dedupe_key, channel_id, body }) => {
      const { members_only, looked_at } = body as SurfaceOutboxBody;
      return [dedupe_key, channel_id, members_only, looked_at];
    });
    expect(kept.slice(0, 3)).toEqual([
      [lookAroundPostKey(elsewhere.runId), "C0HOME", true, undefined],
      [lookAroundProposalKey(third), "C1", undefined, ["C1"]],
      [lookAroundProposalKey(first), "C0HOME", true, ["C1", "C2"]],
    ]);
    expect(kept).toHaveLength(4);
    // A press of the card finds it where it is, judged in that channel.
    await sent(lookAroundProposalKey(first), "100.000300");
    const [conversation] = (
      await client.query<{ id: string }>(
        "SELECT id FROM conversations WHERE agent_id = $1 AND channel_id = 'C0HOME'",
        [world.agentId],
      )
    ).rows;
    expect(await startable(first)).toMatchObject({
      conversationId: conversation?.id,
      thread: { channelId: "C0HOME", threadTs: "100.000200" },
    });
  });

  /** Sends what is due, `then` run between the claim and the send. */
  const send = async (then?: () => Promise<unknown>) => {
    const outbox = createPostgresSlackOutboxStore(db);
    const claimed = await outbox.claim({ limit: 10, leaseMs: 30_000 });
    await then?.();
    const begun: string[] = [];
    for (const row of claimed) {
      if (await outbox.beginSend(row)) begun.push(row.channelId);
    }
    await outbox.closeUnaddressed();
    return begun;
  };

  test.each(
    (["C1", "C2"] as const).flatMap((channelId) =>
      ["private_channel", "unknown"].flatMap((kind) =>
        (["written", "claimed", "sent"] as const).map(
          (before) => [channelId, kind, before] as const,
        ),
      ),
    ),
  )(
    "what a run read goes up in another channel only while its routine's channel and those it read are all public: %s %s before it is %s",
    async (channelId, kind, before) => {
      await home();
      const { runId, routineId } = await watching("C1", "C2");
      await proposal(runId, "one");
      const change = () => known(channelId, kind === "unknown" ? null : kind);
      if (before === "written") await change();
      await post();
      if (before === "claimed") await change();
      expect(await send(before === "sent" ? change : undefined)).toEqual([]);
      await post();
      expect(await statesOf(runId)).toEqual([["withdrawn", "unposted"]]);
      expect(await lastMarks(routineId)).toBeNull();
      // Slack was never asked, so it is not said to have refused it.
      const { runs } = await createPostgresRoutineStore(db).runPage(routineId, {
        viewer: RUN_READER,
        size: 1,
      });
      expect(runs[0]?.proposals).toMatchObject({
        unposted: 1,
        unposted_refused: 0,
      });
    },
  );

  test("all public, it is sent to the home channel; its own channel gets what was read there alone, public or not, and never what another that is not public said", async () => {
    await home();
    await proposal((await watching("C1", "C2")).runId, "one");
    await post();
    expect(await send()).toEqual(["C0HOME"]);

    const own = await watching("C1");
    await proposal(own.runId, "two");
    await known("C1", "private_channel");
    await post();
    expect(await send()).toEqual(["C1"]);

    // The routine's own channel is home too.
    await client.query(
      "UPDATE surface_bindings SET home = external_surface_id = 'C1'",
    );
    const both = await watching("C1", "C2");
    await proposal(both.runId, "three");
    await known("C1", "private_channel");
    await post();
    expect(await send()).toEqual(["C1"]);
    const kept = await watching("C1", "C2");
    await proposal(kept.runId, "four");
    await known("C2", "private_channel");
    await post();
    expect(await send()).toEqual([]);
    expect(await statesOf(kept.runId)).toEqual([["withdrawn", "unposted"]]);
  });

  test("of a list, neither the post nor the cards still to go under it go up once a channel its run read is not public", async () => {
    await home();
    const listed = await watching("C1", "C2");
    const first = await proposal(listed.runId, "one");
    await proposal(listed.runId, "two");
    await post();
    await sent(lookAroundPostKey(listed.runId), "100.000200");
    const waiting = await watching("C1", "C2");
    await proposal(waiting.runId, "three");
    await proposal(waiting.runId, "four");
    await post();
    // One card written and waiting for its send, one not written yet.
    await client.query("DELETE FROM slack_outbox WHERE dedupe_key = $1", [
      lookAroundProposalKey(first),
    ]);
    await known("C2", "private_channel");
    expect(await send()).toEqual([]);
    await post();
    const taken = ["withdrawn", "unposted"];
    expect(await statesOf(listed.runId)).toEqual([taken, taken]);
    expect(await statesOf(waiting.runId)).toEqual([taken, taken]);
    expect(await rows()).toHaveLength(3);
  });

  test.each([
    ["channels known", ["C1", "C3"], ["C3"]],
    ["channels not all known", null, null],
  ] as const)(
    "[보안] so does a run told what a package update closed to guests says, and its task is told of the same: %s",
    async (_, startedWith, toldChannelIds) => {
      await home();
      const { runId } = await watching("C1");
      const update = await newPartitionedSession(db, "update");
      await recordUpdateSession(
        db,
        update.sessionId,
        await packagesRepository(db, "payments"),
      );
      await client.query(
        "UPDATE sessions SET closed_to_guests = true, told_channel_ids = $2 WHERE id = ANY($1)",
        [[update.sessionId, world.sessionId], toldChannelIds],
      );
      await db.insert(schema.agentWorkReads).values({
        sessionId: world.sessionId,
        workId: update.sessionId,
        ofUpdate: true,
      });
      await client.query(
        "UPDATE routine_runs SET session_id = $2 WHERE id = $1",
        [runId, world.sessionId],
      );
      const id = await proposal(runId, "update zlib");
      await post();
      expect(
        (await rows()).map(({ channel_id, body }) => [
          channel_id,
          (body as SurfaceOutboxBody).members_only,
        ]),
      ).toEqual([["C0HOME", true]]);
      await sent(lookAroundProposalKey(id), "100.000600");
      expect((await startable(id))?.lookAround).toMatchObject({
        closedToGuests: true,
        channels: startedWith === null ? null : [...startedWith],
      });
      // Whoever is told of the proposal is told what the update says.
      const { rows: judged } = (await db.execute(
        sql`SELECT ${updateWorkClosedToGuests(sql`${id}::uuid`)} AS closed`,
      )) as unknown as { rows: unknown[] };
      expect(judged).toEqual([{ closed: true }]);
      // The task its [Start] opened goes by the same words.
      const task = await newPartitionedSession(db, "task");
      await client.query(
        "UPDATE task_proposals SET state = 'started', started_at = now(), started_by_user_id = $2 WHERE id = $1",
        [id, await person()],
      );
      expect(
        await createPostgresTaskProposalStore(db).recordSession({
          proposalId: id,
          agentId: world.agentId,
          sessionId: task.sessionId,
        } as never),
      ).toBe(true);
      expect(await goesOnFromUpdate(db, task.sessionId)).toBe(true);
    },
  );

  test.each([
    ["there is none", null, "no_home"],
    ["the agent is off in it", "off", "home_off"],
  ] as const)(
    "with no home channel to post in, what a run read elsewhere is kept from Slack with why, and the next run looks again: %s",
    async (_, mode, reason) => {
      if (mode !== null) await home("C0HOME", mode);
      const { runId, routineId } = await watching("C2");
      await proposal(runId, "one");
      const own = await watching("C1");
      await proposal(own.runId, "two");
      await post();
      expect(await statesOf(runId)).toEqual([["withdrawn", reason]]);
      expect(await lastMarks(routineId)).toBeNull();
      expect(await statesOf(own.runId)).toEqual([["open", null]]);
      expect((await rows()).map((row) => row.channel_id)).toEqual(["C1"]);
    },
  );

  test.each([
    [OUTSIDERS_PRESENT_CODE, "home_outsiders"],
    [LOOK_AROUND_CHANNEL_SHARED_CODE, "home_outsiders"],
    [OUTSIDERS_UNCONFIRMED_CODE, "home_unconfirmed"],
    [LOOK_AROUND_SHARING_UNCONFIRMED_CODE, "home_unconfirmed"],
    ["is_archived", "home_archived"],
    ["channel_not_found", "unposted"],
  ])(
    "[보안] one the home channel did not get is taken back with why, and the next run looks again: %s",
    async (code, reason) => {
      await home();
      const { runId, routineId } = await watching("C2");
      const id = await proposal(runId, "one");
      await post();
      await failed(lookAroundProposalKey(id), code);
      await post();
      expect(await statesOf(runId)).toEqual([["withdrawn", reason]]);
      expect(await lastMarks(routineId)).toBeNull();
      expect(await startable(id)).toBeNull();
    },
  );

  test("[보안] those that never went up are listed apart to those inside the agent, with why and where the run looked, until the same is proposed again; no guest is given one", async () => {
    const conversationId = await channelConversation();
    const admin = await person();
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
      [world.workspaceId, admin],
    );
    const member = {
      userId: admin,
      agentIds: [world.agentId],
      presentIn: [conversationId],
    };
    const proposals = createPostgresTaskProposalStore(db);
    const listed = async (unposted: boolean, viewer = member) =>
      (
        await proposals.openPage({
          workspaceId: world.workspaceId,
          userId: admin,
          viewer,
          unposted,
          limit: 10,
        })
      ).items;
    const { runId } = await watching("C2");
    const id = await proposal(runId, "one");
    const late = await proposal(runId, "two");
    await post();
    await client.query(
      "UPDATE task_proposals SET opened_at = now() - interval '2 days', expires_at = now() WHERE id = $1",
      [late],
    );
    expect(await listed(false)).toEqual([]);
    expect(await listed(true)).toMatchObject([
      {
        proposalId: id,
        unpostedReason: "no_home",
        lookedAt: [{ id: "C2", name: "name-0" }],
      },
    ]);
    const agentsOf = (unposted: boolean) =>
      proposals.openAgentIds({
        workspaceId: world.workspaceId,
        userId: admin,
        unposted,
      });
    expect([await agentsOf(true), await agentsOf(false)]).toEqual([
      [world.agentId],
      [],
    ]);
    const guest = {
      ...member,
      guest: { publicIn: [conversationId], dms: true },
    };
    expect(await listed(true, guest)).toEqual([]);

    // Those in the routine's channel see it only while the others are public.
    await known("C1", "private_channel");
    expect(await listed(true)).toMatchObject([{ proposalId: id }]);
    for (const kind of ["private_channel", null]) {
      await known("C2", kind);
      expect([await listed(true), await agentsOf(true)]).toEqual([[], []]);
    }
    await known("C2", "public_channel");

    const again = await proposal((await watching("C2")).runId, "one");
    await client.query(
      "UPDATE task_proposals SET target_key = $2 WHERE id = $1",
      [again, `issue:${id}`],
    );
    expect(await listed(true)).toEqual([]);
  });

  test("[보안] one whose run watched another channel is no guest's to list or skip, in every channel though they are; one whose run watched its own alone is", async () => {
    // The routine's own channel is home too.
    await client.query(
      "UPDATE surface_bindings SET home = true WHERE external_surface_id = 'C1'",
    );
    const conversationId = await channelConversation();
    const proposals = createPostgresTaskProposalStore(db);
    const admin = await person();
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
      [world.workspaceId, admin],
    );
    const member = {
      userId: admin,
      agentIds: [world.agentId],
      presentIn: [conversationId],
    };
    const guest = {
      ...member,
      guest: { publicIn: [conversationId], dms: true },
    };
    const carded = async (watched: string, ts: string) => {
      const { runId } = await run();
      await client.query(
        "INSERT INTO look_around_channels (run_id, source_id, channel_id) VALUES ($1, $2, $3)",
        [runId, randomUUID(), watched],
      );
      const id = (await proposal(runId, "fix it")) as TaskProposalId;
      await post();
      await sent(lookAroundProposalKey(id), ts);
      return id;
    };
    const elsewhere = await carded("C2", "100.000300");
    const own = await carded("C1", "100.000400");
    const listed = async (viewer: typeof member) =>
      (
        await proposals.openPage({
          workspaceId: world.workspaceId,
          userId: admin,
          viewer,
          limit: 10,
        })
      ).items.map((item) => item.proposalId);
    const skip = (viewer: typeof member, proposalId: TaskProposalId) =>
      proposals.skip({
        workspaceId: world.workspaceId,
        userId: admin,
        viewer,
        proposalId,
      });
    expect(await listed(member)).toEqual([elsewhere, own]);
    expect(await listed(guest)).toEqual([own]);
    expect((await startable(elsewhere))?.lookAround?.closedToGuests).toBe(true);
    expect((await startable(own))?.lookAround?.closedToGuests).toBe(false);
    expect(await skip(guest, elsewhere)).toBe(false);
    expect(await skip(guest, own)).toBe(true);
    expect(await skip(member, elsewhere)).toBe(true);
  });

  test("[보안] read back for a press, it says what the turns that read its run's channels read, and nothing of a channel skipped or another run's", async () => {
    const conversationId = await channelConversation();
    const keyAt = (channelId: string, ts: string) => ({
      team_id: "T1",
      channel_id: channelId,
      ts,
    });
    const readBy = async (
      runId: string,
      channelId: string,
      state: string,
      sources: object | null,
    ) => {
      const turnId = randomUUID();
      await client.query(
        `INSERT INTO conversation_turns (id, workspace_id, agent_id,
           conversation_id, origin, state, requester_kind, requester_id, sources)
         VALUES ($1, $2, $3, $4, 'm2', 'running', 'agent', $5, $6)`,
        [
          turnId,
          world.workspaceId,
          world.agentId,
          conversationId,
          world.agentId,
          sources,
        ],
      );
      await client.query(
        `INSERT INTO look_around_channels (run_id, source_id, channel_id,
           state, reason, turn_id)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          runId,
          randomUUID(),
          channelId,
          state,
          state === "skipped" ? "unavailable" : null,
          turnId,
        ],
      );
    };
    // The routine's own channel is home too.
    await client.query(
      "UPDATE surface_bindings SET home = true WHERE external_surface_id = 'C1'",
    );
    const carded = async (runId: string, ts: string) => {
      const id = await proposal(runId, "fix it");
      await post();
      await sent(lookAroundProposalKey(id as TaskProposalId), ts);
      return async () => {
        const proposed = await startable(id);
        if (!proposed?.lookAround) throw new Error("no card");
        return proposed.lookAround;
      };
    };
    await known("C2", "public_channel");
    await known("C9", "public_channel");
    const first = await run();
    const quiet = await run();
    await readBy(quiet.runId, "C9", "read", null);
    await readBy(first.runId, "C1", "read", {
      direct: [keyAt("C1", "1.000100")],
      inherited: [keyAt("C1", "1.000050")],
    });
    await readBy(first.runId, "C2", "read", {
      direct: [keyAt("C2", "1.000200")],
      inherited: [],
    });
    await readBy(first.runId, "C3", "skipped", {
      direct: [keyAt("C3", "1.000300")],
      inherited: [],
    });
    const ofFirst = await carded(first.runId, "100.000300");
    const { read, channels } = await ofFirst();
    expect(channels).toEqual(["C1", "C2"]);
    expect(read?.direct).toHaveLength(2);
    expect(read).toEqual({
      direct: expect.arrayContaining([
        keyAt("C1", "1.000100"),
        keyAt("C2", "1.000200"),
      ]),
      inherited: [keyAt("C1", "1.000050")],
    });
    await client.query(
      `UPDATE conversation_turns SET sources = sources || '{"overflow": true}'
       WHERE sources->'direct' @> '[{"channel_id": "C2"}]'`,
    );
    expect((await ofFirst()).read?.overflow).toBe(true);
    const ofQuiet = await carded(quiet.runId, "100.000400");
    expect((await ofQuiet()).read).toBeNull();
  });

  test("its task's own post is kept once, for its starter alone, and its card closes as started", async () => {
    const conversationId = await channelConversation();
    const { runId } = await run();
    const id = (await proposal(runId, "fix the flaky test")) as TaskProposalId;
    await post();
    await sent(lookAroundProposalKey(id), "100.000300");
    const store = createPostgresTaskProposalStore(db);
    const starter = await person();
    const keep = (ts: string | null, by = starter, agentId = world.agentId) =>
      store.recordStartPost({ proposalId: id, agentId, starter: by, ts });
    const claim = (by = starter, agentId = world.agentId) =>
      store.claimStartPost({ proposalId: id, agentId, starter: by });
    expect(await claim()).toBe(false);
    expect(await keep("100.000600")).toBeNull();
    await store.startAtomic({
      proposalId: id,
      agentId: world.agentId,
      starter,
    });
    // One press at a time puts it up; a post Slack did not take gives the
    // turn back, and one a stopped process kept ends by itself.
    expect(await claim(await person())).toBe(false);
    expect(await claim(starter, randomUUID())).toBe(false);
    expect(await claim()).toBe(true);
    expect(await claim()).toBe(false);
    expect(await keep(null)).toBeNull();
    expect(await claim()).toBe(true);
    const heldFor = (seconds: number) =>
      client.query(
        "UPDATE task_proposals SET start_post_claimed_at = now() - $2 * interval '1 second' WHERE id = $1",
        [id, seconds],
      );
    await heldFor(50);
    expect(await claim()).toBe(false);
    await heldFor(61);
    expect(await claim()).toBe(true);
    expect(await keep("100.000600", starter, randomUUID())).toBeNull();
    expect(await keep("100.000600")).toBe("100.000600");
    expect(await claim()).toBe(false);
    expect(await keep("100.000700")).toBe("100.000600");
    expect(await keep("100.000700", await person())).toBeNull();
    expect((await startable(id))?.lookAround?.startPostTs).toBe("100.000600");

    // Put back to open, its next starter puts up a post of their own, a turn
    // left behind not in their way.
    await heldFor(0);
    const denial = {
      request: {
        action: "task.spawn",
        subject: { surface: { kind: "slack" } },
        resource: {
          kind: "conversation",
          id: conversationId,
          owner_scope: world.workspaceId,
        },
        request_id: randomUUID(),
      },
      decision: {
        outcome: "deny",
        reason_code: "repository_not_allowed",
        effective_scopes: [],
        policy_version: "test",
        decision_id: randomUUID(),
      },
    } as unknown as Parameters<typeof store.reopen>[0]["denial"];
    expect(
      await store.reopen({
        proposalId: id,
        agentId: world.agentId,
        starter,
        denial,
      }),
    ).toBe(true);
    expect((await startable(id))?.lookAround?.startPostTs).toBeNull();
    const next = await person();
    await store.startAtomic({
      proposalId: id,
      agentId: world.agentId,
      starter: next,
    });
    expect(await claim(next)).toBe(true);
    expect(await keep("100.000800", starter)).toBeNull();
    expect(await keep("100.000800", next)).toBe("100.000800");

    await createPostgresTaskProposalMessages(db).closeStarted({
      proposalId: id,
      turnId: null,
      agentId: world.agentId,
    });
    const [card] = (
      await client.query<{ id: string; settle_state: string | null }>(
        "SELECT id, settle_state FROM slack_outbox WHERE dedupe_key = $1",
        [lookAroundProposalKey(id)],
      )
    ).rows;
    expect(card?.settle_state).toBe("due");
    expect(await proposalCardOf(db, card?.id ?? "")).toMatchObject({
      state: "started",
      startPostTs: "100.000800",
    });
  });

  test("nothing goes up for an agent with no Slack app in the routine's install", async () => {
    const { runId } = await run();
    await proposal(runId, "fix the flaky test");
    await client.query("DELETE FROM slack_apps WHERE agent_id = $1", [
      world.agentId,
    ]);
    await post();
    expect(await rows()).toEqual([]);
  });

  describe("a delete of a channel's records", () => {
    const channel = async (channelId: string) =>
      (
        await createPostgresConversationStore(db).findOrCreateConversation({
          kind: "channel",
          workspaceId: world.workspaceId,
          agentId: world.agentId,
          teamId: "T1",
          channelId,
        })
      ).id;
    const kept = async () =>
      (
        await client.query<{ id: string }>(
          "SELECT id FROM task_proposals ORDER BY opened_at",
        )
      ).rows.map((row) => row.id);
    const keys = async () => (await rows()).map((row) => row.dedupe_key);

    test("counts posts with their proposals, sent or waiting, and keeps another channel's", async () => {
      const [first, second] = [await channel("C1"), await channel("C2")];
      const listed = await run();
      await proposal(listed.runId, "one");
      await proposal(listed.runId, "two");
      const alone = await run();
      await proposal(alone.runId, "three");
      const other = await run("ended", "C2");
      const stays = await proposal(other.runId, "four");
      await post();
      await sent(lookAroundPostKey(listed.runId), "100.000200");
      await post();
      expect(await keys()).toHaveLength(5);

      expect(await removeAllRecords(db, first)).toMatchObject({
        counts: { posts: 4, proposals: 3 },
      });
      expect(await kept()).toEqual([stays]);
      expect(await keys()).toEqual([lookAroundProposalKey(stays)]);
      // Nothing is left to post in the channel again, nor to delete.
      await post();
      expect(await keys()).toEqual([lookAroundProposalKey(stays)]);
      expect(await removeAllRecords(db, first)).toMatchObject({
        counts: { posts: 0, proposals: 0 },
      });
      expect(await removeAllRecords(db, second)).toMatchObject({
        counts: { posts: 1, proposals: 1 },
      });
    });

    test.each(["agent", "Slack team"] as const)(
      "keeps the proposals, cards and list of another %s in a channel of the same id",
      async (whose) => {
        const id = await channel("C1");
        const own = await run();
        await proposal(own.runId, "one");
        const other = await run();
        const stay = [
          await proposal(other.runId, "two"),
          await proposal(other.runId, "three"),
        ];
        await post();
        await sent(lookAroundPostKey(other.runId), "100.000200");
        await post();
        const theirs = [
          lookAroundPostKey(other.runId),
          ...stay.map(lookAroundProposalKey),
        ];
        // Handed over once posted: every row is as the other's own would be.
        if (whose === "agent") {
          const agentId = await fixtureAgent(db, {
            id: randomUUID(),
            workspaceId: world.workspaceId,
            slug: "neighbour",
            name: "Neighbour",
            managingTeamId: await fixtureTeam(db, world.workspaceId),
          });
          await client.query(
            "UPDATE task_proposals SET agent_id = $1 WHERE routine_run_id = $2",
            [agentId, other.runId],
          );
          await client.query(
            "UPDATE routines SET agent_id = $1 WHERE id = $2",
            [agentId, other.routineId],
          );
          await client.query(
            "UPDATE slack_outbox SET agent_id = $1 WHERE dedupe_key = ANY($2)",
            [agentId, theirs],
          );
        } else {
          const installationId = randomUUID();
          await client.query(
            `INSERT INTO slack_installations
               (id, workspace_id, app_id, team_id, bot_user_id, status, verified_at)
             SELECT $1, workspace_id, app_id, 'T2', bot_user_id, status, verified_at
             FROM slack_installations WHERE team_id = 'T1'`,
            [installationId],
          );
          await client.query(
            "UPDATE routines SET installation_id = $1 WHERE id = $2",
            [installationId, other.routineId],
          );
          await client.query(
            "UPDATE slack_outbox SET installation_id = $1 WHERE dedupe_key = ANY($2)",
            [installationId, theirs],
          );
        }

        expect(await removeAllRecords(db, id)).toMatchObject({
          counts: { posts: 1, proposals: 1 },
        });
        expect(await kept()).toEqual(stay);
        expect(await keys()).toEqual(theirs);
      },
    );

    test("holds against a send claimed, and a pass begun, before it", async () => {
      const id = await channel("C1");
      const outbox = createPostgresSlackOutboxStore(db);
      const claim = () => outbox.claim({ limit: 10, leaseMs: 60_000 });
      const claimedRun = await run();
      await proposal(claimedRun.runId, "one");
      await post();
      const [card] = await claim();
      if (card === undefined) throw new Error("nothing claimed");
      const waiting = await run();
      await proposal(waiting.runId, "two");
      await post();
      const unwritten = await run();
      await proposal(unwritten.runId, "three");

      // The pass has read what it owes; the delete comes before it writes.
      let deleted = false;
      const overtaken: Database = Object.create(db, {
        transaction: {
          value: async (...work: Parameters<Database["transaction"]>) => {
            if (!deleted) await removeAllRecords(db, id);
            deleted = true;
            return db.transaction(...work);
          },
        },
      });
      await createPostgresLookAroundPosts(overtaken)(50);
      expect(deleted).toBe(true);
      expect(await outbox.beginSend(card)).toBe(false);
      expect(await claim()).toEqual([]);
      expect(await rows()).toEqual([]);
      expect(await kept()).toEqual([]);
    });

    test("a run that watched other channels counts with the home channel, not with its routine's", async () => {
      const [routines, homes] = [await channel("C1"), await channel("C0HOME")];
      await home();
      const posted = await watching("C1", "C2");
      await proposal(posted.runId, "one");
      await post();
      const owed = await watching("C2");
      await proposal(owed.runId, "two");
      expect(await removeAllRecords(db, routines)).toMatchObject({
        counts: { posts: 0, proposals: 0 },
      });
      expect(await removeAllRecords(db, homes)).toMatchObject({
        counts: { posts: 1, proposals: 2 },
      });
    });

    test("one proposal goes alone, with its card and its line of the list; the others' cards still go up, and a list that is up is not posted twice", async () => {
      const { runId } = await run();
      const [one, two, three] = [
        await proposal(runId, "one"),
        await proposal(runId, "two"),
        await proposal(runId, "three"),
      ];
      const remove = (id: string) =>
        deleteLookAroundProposals(db, sql`(SELECT ${id}::uuid)`);
      const texts = async () => (await rows()).map((row) => row.body.text);
      await post();
      // The list is not up yet: it is written again without the one gone.
      expect(await remove(one)).toEqual({ proposals: 1, posts: 1 });
      expect(await rows()).toEqual([]);
      await post();
      const [list] = await texts();
      expect(list).toContain("1. two\n2. three");
      expect(list).not.toContain("one");

      await sent(lookAroundPostKey(runId), "100.000200");
      await post();
      expect(await remove(two)).toEqual({ proposals: 1, posts: 1 });
      await post();
      expect(await texts()).toEqual(["", "three"]);
      expect(await keys()).toEqual([
        lookAroundPostKey(runId),
        lookAroundProposalKey(three),
      ]);
      expect(await remove(three)).toEqual({ proposals: 1, posts: 2 });
      expect(await rows()).toEqual([]);
      expect(await remove(three)).toEqual({ proposals: 0, posts: 0 });
    });

    test("done again for an older time, leaves what was proposed since", async () => {
      const id = await channel("C1");
      const before = await run();
      await proposal(before.runId, "one");
      const since = await run();
      const stays = await proposal(since.runId, "two");
      await client.query(
        "UPDATE task_proposals SET opened_at = now() + interval '1 hour', expires_at = now() + interval '1 day' WHERE id = $1",
        [stays],
      );
      await post();
      expect(
        await removeConversationRecords(db, {
          conversationId: id,
          upTo: new Date(Date.now() + 60_000).toISOString(),
        }),
      ).toMatchObject({ counts: { posts: 1, proposals: 1 } });
      expect(await kept()).toEqual([stays]);
      expect(await keys()).toEqual([lookAroundProposalKey(stays)]);
    });
  });
});
