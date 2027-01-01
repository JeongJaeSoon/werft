import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type AuthorizationDecision,
  type ConversationTopicId,
  type ConversationTurnId,
  type LookAroundTargetKey,
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  type TaskProposalId,
} from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { sessionPinColumns } from "@werft-ai/db/testing/spec-pins";
import {
  LATER_POSTS_LABEL,
  SessionServiceError,
  STARTER_WORDS_LABEL,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  lookAroundCardStage,
  PROPOSAL_DRAFT,
  PROPOSAL_MESSAGE,
  PROPOSAL_WORDS,
  type ProposalPressStage,
  proposalPost,
  proposalPressStage,
  proposalRow,
  REPLY_TS,
  START_POST_TS,
  settleProposalPost,
  startLine,
  wiredProposalPresses,
} from "../testing/proposal-press.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema: tables }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

/** The stage's agent's display name, as its posts carry it. */
async function displayName(stage: ProposalPressStage): Promise<string> {
  const name = await schema.agentNameOf(db, stage.agentId);
  if (name === null) throw new Error("the stage's agent has no name");
  return name;
}

// The API role's interactions as wireSlackInteractions builds them: a signed
// press of a proposal's [Start] reaches the starter over the database.
describe("a proposal's [Start] through the API role's interactions", () => {
  test("a linked member's press starts the proposal once and opens its task as theirs, the session recorded on it", async () => {
    const stage = await proposalPressStage(db);
    const { userId, slackUserId } = await stage.member();
    const wired = wiredProposalPresses(db, stage);

    const answer = await wired.press(slackUserId);
    expect(answer).toEqual({
      kind: "ok",
      body: { ok: true },
      result: "accepted",
    });
    expect(await wired.results(1)).toEqual(["proposal:started"]);

    expect(wired.created).toHaveLength(1);
    const [made] = wired.created;
    expect(made?.input).toMatchObject({
      body: { message: PROPOSAL_MESSAGE },
      task: {
        requestText: PROPOSAL_MESSAGE,
        interpretation: {
          goal: PROPOSAL_DRAFT.goal,
          doneWhen: PROPOSAL_DRAFT.doneWhen,
        },
      },
    });
    expect(made?.caller).toMatchObject({ actor: { userId } });
    expect(
      wired.asked.filter((request) => request.action === "task.spawn"),
    ).toHaveLength(1);

    const row = await proposalRow(db, stage.proposalId);
    expect(row?.state).toBe("started");
    expect(row?.started_by_user_id).toBe(userId);
    expect(row?.started_session_id).toBe(made?.sessionId ?? "none");
    expect(wired.ephemerals).toEqual([]);
  });

  test("a start whose session opened sets its post to be redrawn: one line of who started it and the session, its [Start] gone", async () => {
    const stage = await proposalPressStage(db);
    const { slackUserId } = await stage.member();
    const wired = wiredProposalPresses(db, stage);

    await wired.press(slackUserId);
    expect(await wired.results(1)).toEqual(["proposal:started"]);
    expect(await proposalPost(db, stage)).toEqual({
      settle_state: "due",
      settle_rendered: null,
    });

    const edits = await settleProposalPost(db, stage);
    expect(edits).toHaveLength(1);
    const [edit] = edits;
    expect(startLine(edit?.blocks ?? [])).toEqual([
      `:white_check_mark: *Started* · <@${slackUserId}>`,
      `<https://console.example/sessions/${wired.created[0]?.sessionId}|Open on the web>`,
    ]);
    expect(await proposalPost(db, stage)).toEqual({
      settle_state: "settled",
      settle_rendered: "started",
    });
  });

  test("a presser a mention of theirs would refuse starts nothing, though task.spawn would allow them: judged on the release, refused, no session, the proposal open", async () => {
    const stage = await proposalPressStage(db);
    const { slackUserId } = await stage.member();
    const wired = wiredProposalPresses(db, stage, (request) =>
      request.action === "session.submit"
        ? ({
            outcome: "deny",
            reason_code: "credential_unbound",
            effective_scopes: [],
          } as unknown as AuthorizationDecision)
        : ({
            outcome: "allow",
            reason_code: "role",
            effective_scopes: [],
          } as unknown as AuthorizationDecision),
    );

    await wired.press(slackUserId);
    expect(await wired.results(1)).toEqual(["proposal:refused"]);

    const judged = wired.asked.filter(
      (request) => request.action === "session.submit",
    );
    expect(judged).toHaveLength(1);
    expect(judged[0]?.resource).toMatchObject({
      kind: "surface_binding",
      release_id: stage.releaseId,
    });
    expect(wired.created).toEqual([]);
    expect((await proposalRow(db, stage.proposalId))?.state).toBe("open");
    expect((await proposalPost(db, stage))?.settle_state).toBeNull();
    expect(wired.ephemerals).toEqual([
      { userId: slackUserId, text: SLACK_NOTICE_MESSAGES.en.taskNoRight },
    ]);
  });

  test("a start refused for good leaves the proposal open for the next press, the refusal and its reason on the audit log", async () => {
    const stage = await proposalPressStage(db);
    const first = await stage.member();
    const later = await stage.member();
    const wired = wiredProposalPresses(db, stage);
    wired.refuseNextSession(
      new SessionServiceError("GITHUB_REFUSED", "no", undefined, {
        reason_code: "repository_not_allowed",
      }),
    );

    await wired.press(first.slackUserId);
    expect(await wired.results(1)).toEqual(["proposal:refused"]);
    const row = await proposalRow(db, stage.proposalId);
    expect(row?.state).toBe("open");
    expect(row?.started_by_user_id).toBeNull();
    const denied = await client.query(
      `SELECT action, reason_code, actor_user_id FROM authz_decisions
       WHERE owner_id = $1 AND outcome = 'deny'`,
      [stage.workspaceId],
    );
    expect(denied.rows).toEqual([
      {
        action: "task.spawn",
        reason_code: "repository_not_allowed",
        actor_user_id: first.userId,
      },
    ]);

    await wired.press(later.slackUserId);
    await wired.results(2);
    expect((await proposalRow(db, stage.proposalId))?.started_by_user_id).toBe(
      later.userId,
    );
    expect(wired.created).toHaveLength(1);
  });

  test.each([
    ["werft-sandbox", "sandbox"],
    // Not the agent's: kept as written, for the session start to refuse.
    ["acme/elsewhere", "acme/elsewhere"],
  ])("a draft naming %s opens its task asking for %s", async (named, asked) => {
    const stage = await proposalPressStage(db, named);
    const { slackUserId } = await stage.member();
    const wired = wiredProposalPresses(db, stage);

    await wired.press(slackUserId);
    expect(await wired.results(1)).toEqual(["proposal:started"]);
    expect(wired.created[0]?.input).toMatchObject({
      body: { repository_id: asked },
    });
  });

  test("another member pressing after the start opens nothing and is told it already started", async () => {
    const stage = await proposalPressStage(db);
    const first = await stage.member();
    const later = await stage.member();
    const wired = wiredProposalPresses(db, stage);

    await wired.press(first.slackUserId);
    await wired.results(1);
    expect(await settleProposalPost(db, stage)).toHaveLength(1);
    await wired.press(later.slackUserId);
    expect(await wired.results(2)).toEqual([
      "proposal:already_started",
      "proposal:started",
    ]);
    // The later press leaves the post as the start drew it.
    expect(await proposalPost(db, stage)).toEqual({
      settle_state: "settled",
      settle_rendered: "started",
    });
    expect(await settleProposalPost(db, stage)).toEqual([]);

    expect(wired.created).toHaveLength(1);
    expect((await proposalRow(db, stage.proposalId))?.started_by_user_id).toBe(
      first.userId,
    );
    expect(wired.ephemerals).toEqual([
      {
        userId: later.slackUserId,
        text: SLACK_NOTICE_MESSAGES.en.proposalAlreadyStarted,
      },
    ]);
  });

  test.each([{ reads: true }, { reads: false }])(
    "a thread another message's work holds: the presser gets its link only if they may read it (may: $reads)",
    async ({ reads }) => {
      const stage = await proposalPressStage(db);
      const { slackUserId } = await stage.member();
      const wired = wiredProposalPresses(db, stage, (request) =>
        request.action === "session.read" && !reads
          ? ({
              outcome: "deny",
              reason_code: "role",
              effective_scopes: [],
            } as unknown as AuthorizationDecision)
          : ({
              outcome: "allow",
              reason_code: "role",
              effective_scopes: [],
              policy_version: "test",
            } as unknown as AuthorizationDecision),
      );
      const sessionId = randomUUID();
      await db.insert(schema.sessions).values({
        agentReleaseId: stage.releaseId,
        ...sessionPinColumns(),
        branch: `session/${sessionId}`,
        id: sessionId,
        ownerId: stage.workspaceId,
        repoUrl: "https://example.invalid/app.git",
        workspaceId: stage.workspaceId,
      });
      await db.execute(sql`
      INSERT INTO session_links (id, workspace_id, owner_id, installation_id,
        surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts,
        agent_id, release_id, session_id)
      SELECT ${randomUUID()}::uuid, b.workspace_id, b.workspace_id::text,
        b.installation_id, b.id,
        b.external_surface_id || ':' || ${stage.threadTs}::text,
        b.external_surface_id, ${stage.threadTs}::text,
        ${stage.threadTs}::text, b.agent_id, ${stage.releaseId},
        ${sessionId}::uuid
      FROM surface_bindings b WHERE b.agent_id = ${stage.agentId}::uuid`);

      await wired.press(slackUserId);
      expect(await wired.results(1)).toEqual(["proposal:refused"]);
      expect(wired.created).toEqual([]);
      expect(wired.ephemerals).toHaveLength(1);
      const link = `https://console.example/sessions/${sessionId}`;
      expect(wired.ephemerals[0]?.text.includes(link)).toBe(reads);
    },
  );
});

test.each(["thread", "look-around run"])(
  "the name of the task a %s's proposal opens",
  async (from) => {
    const thread = await proposalPressStage(db);
    const stage =
      from === "thread"
        ? thread
        : await lookAroundCardStage(db, thread, "alone");
    const wired = wiredProposalPresses(db, stage);
    await wired.press((await stage.member()).slackUserId);
    expect(await wired.results(1)).toEqual(["proposal:started"]);
    const sessionId = wired.created[0]?.sessionId ?? "none";

    const [link] = await db
      .select()
      .from(schema.sessionLinks)
      .where(eq(schema.sessionLinks.sessionId, sessionId));
    if (link === undefined) throw new Error("no link");
    const outbox = schema.createPostgresSlackOutboxStore(db);
    await outbox.enqueue({
      workspaceId: stage.workspaceId,
      agentId: stage.agentId,
      appId: stage.slackAppId,
      installationId: stage.installationId,
      kind: "reply",
      channelId: link.channelId,
      threadTs: link.threadId,
      surfaceUserId: null,
      sessionId,
      sessionLinkId: link.id,
      body: { text: "Done." },
      dedupeKey: `reply:${link.id}:1`,
    });
    const claim = (await outbox.claim({ limit: 100, leaseMs: 30_000 })).find(
      (row) => row.sessionId === sessionId,
    );
    if (claim === undefined) throw new Error("no claim");
    expect(await outbox.beginSend(claim)).toMatchObject({
      taskTitle: PROPOSAL_WORDS,
    });

    const place = { teamId: "T0PRESS", channelId: link.channelId };
    const read = {
      turn: {
        turnId: randomUUID() as ConversationTurnId,
        workspaceId: stage.workspaceId,
        agentId: stage.agentId,
        conversationId: stage.conversationId,
        topicId: stage.topicId,
        requester: { kind: "agent" as const, id: stage.agentId },
        installationId: stage.installationId,
        place: { kind: "channel" as const, ...place, private: false },
        thread: { ...place, ts: link.threadId },
      },
      viewer: null,
    };
    const tasks = schema.createPostgresConversationReadToolStore(db);
    expect(await tasks.threadTask(read)).toMatchObject({
      title: PROPOSAL_WORDS,
    });

    // Its first turn done, no model is asked for another.
    const attemptId = randomUUID();
    await db
      .update(schema.turns)
      .set({ status: "completed", attemptId })
      .where(eq(schema.turns.sessionId, sessionId));
    expect(
      await schema.createPostgresSessionTitleStore(db).issueAtomic({
        sessionId,
        attemptId,
        tokenHash: randomBytes(32),
        ttlMs: 60_000,
      }),
    ).toEqual({ outcome: "skipped" });
  },
);

describe("a look-around run's card [Start] through the API role's interactions", () => {
  const spawns = (wired: ReturnType<typeof wiredProposalPresses>) =>
    wired.asked
      .filter((request) => request.action === "task.spawn")
      .map((request) => request.resource.id);
  /** The thread the session's request was taken in. */
  const requestThread = async (sessionId: string | undefined) =>
    (
      (await db.execute(sql`
        SELECT t.slack_thread_ts FROM sessions s
        JOIN conversation_inputs i ON i.id = (s.task_request->>'inputId')::uuid
        JOIN conversation_topics t ON t.id = i.topic_id
        WHERE s.id = ${sessionId}::uuid`)) as unknown as {
        rows: { slack_thread_ts: string }[];
      }
    ).rows.map((row) => row.slack_thread_ts);

  test("alone at the top of the channel, a linked member's press opens its task as theirs in the card's thread, judged in the channel's conversation", async () => {
    const stage = await lookAroundCardStage(
      db,
      await proposalPressStage(db),
      "alone",
    );
    const { userId, slackUserId } = await stage.member();
    const wired = wiredProposalPresses(db, stage);

    await wired.press(slackUserId);
    expect(await wired.results(1)).toEqual(["proposal:started"]);
    expect(spawns(wired)).toEqual([stage.conversationId]);
    expect(wired.posts).toEqual([]);
    expect(wired.created).toHaveLength(1);
    expect(wired.created[0]?.caller).toMatchObject({ actor: { userId } });
    expect(await proposalRow(db, stage.proposalId)).toMatchObject({
      state: "started",
      started_by_user_id: userId,
      started_session_id: wired.created[0]?.sessionId ?? "none",
      start_post_ts: null,
    });
    expect(await requestThread(wired.created[0]?.sessionId)).toEqual([
      stage.cardTs,
    ]);
  });

  const switchTo = (agentId: string, rollout: string) =>
    db.execute(
      sql`UPDATE agents SET conversation_rollout = ${rollout} WHERE id = ${agentId}::uuid`,
    );

  test.each(["off", "shadow"])(
    "with the agent's conversation switch at %s its press opens the task all the same, while a conversation's proposal stays as it was",
    async (rollout) => {
      const conversation = await proposalPressStage(db);
      await switchTo(conversation.agentId, rollout);
      const { slackUserId } = await conversation.member();
      const before = wiredProposalPresses(db, conversation);
      await before.press(slackUserId);
      expect(await before.results(1)).toEqual(["proposal:refused"]);
      expect(before.ephemerals).toEqual([
        { userId: slackUserId, text: SLACK_NOTICE_MESSAGES.en.channelOff },
      ]);
      expect(before.created).toEqual([]);

      const card = await lookAroundCardStage(db, conversation, "alone");
      const wired = wiredProposalPresses(db, card);
      await wired.press(slackUserId);
      expect(await wired.results(1)).toEqual(["proposal:started"]);
      expect(await requestThread(wired.created[0]?.sessionId)).toEqual([
        card.cardTs,
      ]);
    },
  );

  test("a presser with no language of their own is told why in the card's", async () => {
    const stage = await proposalPressStage(db);
    await client.exec(`SET session_replication_role = replica;
      UPDATE agent_releases SET runtime_config_snapshot =
        runtime_config_snapshot || '{"language": "ja"}'::jsonb
        WHERE agent_id = '${stage.agentId}';
      SET session_replication_role = origin`);
    await switchTo(stage.agentId, "off");
    const { slackUserId } = await stage.member();
    const wired = wiredProposalPresses(db, stage);

    await wired.press(slackUserId);
    expect(await wired.results(1)).toEqual(["proposal:refused"]);
    expect(wired.ephemerals).toEqual([
      { userId: slackUserId, text: SLACK_NOTICE_MESSAGES.ja.channelOff },
    ]);
    expect(wired.ephemeralNames).toEqual([
      `Werft · ${await displayName(stage)}`,
    ]);
  });

  test.each(["ko", "en", "ja"] as const)(
    "a button's answer to a presser with no language of their own is in the card's (%s)",
    async (locale) => {
      const stage = await proposalPressStage(db);
      await client.exec(`SET session_replication_role = replica;
      UPDATE agent_releases SET runtime_config_snapshot =
        runtime_config_snapshot || '{"language": "${locale}"}'::jsonb
        WHERE agent_id = '${stage.agentId}';
      SET session_replication_role = origin`);
      const first = await stage.member();
      const second = await stage.member();
      const wired = wiredProposalPresses(db, stage);

      await wired.press(first.slackUserId);
      await wired.results(1);
      await wired.press(second.slackUserId);
      await wired.results(2);
      expect(wired.ephemerals).toEqual([
        {
          userId: second.slackUserId,
          text: SLACK_NOTICE_MESSAGES[locale].proposalAlreadyStarted,
        },
      ]);
      expect(wired.ephemeralNames).toEqual([
        `Werft · ${await displayName(stage)}`,
      ]);
    },
  );

  test.each([
    [
      "the workspace emergency-stopped",
      "workspaceStopped",
      (s: ProposalPressStage) =>
        sql`UPDATE workspaces SET settings = '{"kill_switch":true}'::jsonb
          WHERE id = ${s.workspaceId}::uuid`,
    ],
    [
      "the agent paused, as its emergency stop leaves it,",
      "agentInactive",
      (s: ProposalPressStage) =>
        sql`UPDATE agents SET status = 'paused' WHERE id = ${s.agentId}::uuid`,
    ],
    [
      "the agent deleted",
      "agentDeleted",
      (s: ProposalPressStage) =>
        sql`UPDATE agents SET status = 'archived' WHERE id = ${s.agentId}::uuid`,
    ],
    [
      "the channel emergency-stopped",
      "emergencyStop",
      (s: ProposalPressStage) =>
        sql`UPDATE surface_bindings SET mode = 'off',
          emergency_stopped_at = now(), emergency_stop_reason = 'stop'
          WHERE agent_id = ${s.agentId}::uuid`,
    ],
    [
      "the channel switched off",
      "channelOff",
      (s: ProposalPressStage) =>
        sql`UPDATE surface_bindings SET mode = 'off'
          WHERE agent_id = ${s.agentId}::uuid`,
    ],
  ] as const)(
    "with the switch off, %s still holds it back: its presser is told %s, and the press is noted",
    async (_name, line, stop) => {
      const stage = await lookAroundCardStage(
        db,
        await proposalPressStage(db),
        "alone",
      );
      await switchTo(stage.agentId, "off");
      await db.execute(stop(stage));
      const { slackUserId } = await stage.member();
      const wired = wiredProposalPresses(db, stage);

      await wired.press(slackUserId);
      expect(await wired.results(1)).toEqual(["proposal:refused"]);
      expect(wired.ephemerals).toEqual([
        { userId: slackUserId, text: SLACK_NOTICE_MESSAGES.en[line] },
      ]);
      expect(wired.created).toEqual([]);
      expect(await proposalRow(db, stage.proposalId)).toMatchObject({
        state: "open",
        pressed_at: expect.any(Date),
      });
    },
  );

  test("in its run's list, a press puts up one post of its own at the top of the channel, in the language its card was posted in, and its task opens there once", async () => {
    const pressed = await proposalPressStage(db);
    // Releases are insert-only; the stage makes its own with no language.
    await client.exec(`SET session_replication_role = replica;
      UPDATE agent_releases SET runtime_config_snapshot =
        runtime_config_snapshot || '{"language": "ja"}'::jsonb
        WHERE agent_id = '${pressed.agentId}';
      SET session_replication_role = origin`);
    const stage = await lookAroundCardStage(db, pressed, "listed");
    const { userId, slackUserId } = await stage.member();
    // Neither the presser's language nor the agent's now is the card's.
    await client.exec(`SET session_replication_role = replica;
      UPDATE users SET locale = 'ko' WHERE id = '${userId}';
      UPDATE agent_releases SET runtime_config_snapshot =
        runtime_config_snapshot || '{"language": "ko"}'::jsonb
        WHERE agent_id = '${pressed.agentId}';
      SET session_replication_role = origin`);
    const wired = wiredProposalPresses(db, stage);

    await wired.press(slackUserId);
    expect(await wired.results(1)).toEqual(["proposal:started"]);
    expect(wired.posts).toHaveLength(1);
    expect(wired.posts[0]?.threadTs).toBe("");
    expect(wired.posts[0]?.text).toContain(
      SLACK_NOTICE_MESSAGES.ja.lookAroundStartPost,
    );
    expect(wired.posts[0]?.username).toBe(
      `Werft · ${await displayName(stage)}`,
    );
    expect(await proposalRow(db, stage.proposalId)).toMatchObject({
      state: "started",
      started_by_user_id: userId,
      started_session_id: wired.created[0]?.sessionId ?? "none",
      start_post_ts: START_POST_TS,
    });
    expect(await requestThread(wired.created[0]?.sessionId)).toEqual([
      START_POST_TS,
    ]);

    await wired.press(slackUserId);
    expect(await wired.results(2)).toEqual([
      "proposal:already_started",
      "proposal:started",
    ]);
    expect(wired.posts).toHaveLength(1);
    expect(wired.created).toHaveLength(1);
  });

  test("in its run's list, a second press while the first one's post is going up puts up none; Slack refusing that post lets the next press put one up", async () => {
    const stage = await lookAroundCardStage(
      db,
      await proposalPressStage(db),
      "listed",
    );
    const { slackUserId } = await stage.member();
    const wired = wiredProposalPresses(db, stage);
    const slack = Promise.withResolvers<object>();
    wired.answerNextPost(slack.promise);

    await wired.press(slackUserId);
    while (wired.posts.length === 0) {
      wired.sendPosts();
      await Bun.sleep(5);
    }
    await wired.press(slackUserId);
    expect(await wired.results(1)).toEqual(["proposal:already_started"]);
    slack.resolve({ ok: false, error: "channel_not_found" });
    expect(await wired.results(2)).toEqual([
      "proposal:already_started",
      "proposal:started",
    ]);
    expect(wired.posts).toHaveLength(1);
    expect(wired.created).toEqual([]);

    await wired.press(slackUserId);
    await wired.results(3);
    expect(wired.posts).toHaveLength(2);
    expect(wired.created).toHaveLength(1);
    expect(await proposalRow(db, stage.proposalId)).toMatchObject({
      started_session_id: wired.created[0]?.sessionId ?? "none",
      start_post_ts: START_POST_TS,
    });
  });

  test("in its run's list, a member task.spawn refuses puts up nothing and starts nothing", async () => {
    const stage = await lookAroundCardStage(
      db,
      await proposalPressStage(db),
      "listed",
    );
    const { slackUserId } = await stage.member();
    const wired = wiredProposalPresses(db, stage, (request) =>
      request.action === "task.spawn"
        ? ({
            outcome: "deny",
            reason_code: "role",
            effective_scopes: [],
          } as unknown as AuthorizationDecision)
        : ({
            outcome: "allow",
            reason_code: "role",
            effective_scopes: [],
          } as unknown as AuthorizationDecision),
    );

    await wired.press(slackUserId);
    expect(await wired.results(1)).toEqual(["proposal:refused"]);
    expect(wired.posts).toEqual([]);
    expect(wired.created).toEqual([]);
    expect((await proposalRow(db, stage.proposalId))?.state).toBe("open");
  });

  /** A card alone, its target read as open when proposed or not read then. */
  const cardWith = async (proposed: "open" | null) => {
    const stage = await lookAroundCardStage(
      db,
      await proposalPressStage(db),
      "alone",
    );
    await db.execute(
      sql`UPDATE task_proposals SET target_state = ${proposed} WHERE id = ${stage.proposalId}::uuid`,
    );
    return stage;
  };
  const reasonOf = async (proposalId: string) => {
    const result = (await db.execute(
      sql`SELECT withdrawn_reason FROM task_proposals WHERE id = ${proposalId}::uuid`,
    )) as unknown as { rows: { withdrawn_reason: string | null }[] };
    return result.rows[0]?.withdrawn_reason ?? null;
  };

  for (const [now, proposed, reason, line] of [
    ["gone", null, "target_gone", "proposalTargetGone"],
    ["closed", "open", "target_closed", "proposalTargetClosed"],
  ] as const) {
    test(`its target read again as ${now} (proposed ${proposed ?? "unread"}): withdrawn as ${reason}, its presser told, no task`, async () => {
      const stage = await cardWith(proposed);
      const { slackUserId } = await stage.member();
      const wired = wiredProposalPresses(db, stage);
      wired.targetReadsAs(now);

      await wired.press(slackUserId);
      expect(await wired.results(1)).toEqual(["proposal:refused"]);
      expect(wired.targetReads).toEqual([
        [
          {
            workspaceId: stage.workspaceId,
            agentId: stage.agentId,
            sources: [expect.objectContaining({ id: "src-issues" })],
          },
          `issue:${stage.proposalId}` as LookAroundTargetKey,
        ],
      ]);
      expect((await proposalRow(db, stage.proposalId))?.state).toBe(
        "withdrawn",
      );
      expect(await reasonOf(stage.proposalId)).toBe(reason);
      expect(wired.ephemerals).toEqual([
        { userId: slackUserId, text: SLACK_NOTICE_MESSAGES.en[line] },
      ]);
      expect(wired.created).toEqual([]);
    });
  }

  test("its target unread now: it stays open for a later press, its presser told to press again, no task", async () => {
    const stage = await cardWith("open");
    const { slackUserId } = await stage.member();
    const wired = wiredProposalPresses(db, stage);
    wired.targetReadsAs("unknown");

    await wired.press(slackUserId);
    expect(await wired.results(1)).toEqual(["proposal:refused"]);
    expect((await proposalRow(db, stage.proposalId))?.state).toBe("open");
    expect(wired.ephemerals).toEqual([
      {
        userId: slackUserId,
        text: SLACK_NOTICE_MESSAGES.en.proposalTargetUnread,
      },
    ]);
    expect(wired.created).toEqual([]);

    wired.targetReadsAs("open");
    await wired.press(slackUserId);
    expect(await wired.results(2)).toEqual([
      "proposal:refused",
      "proposal:started",
    ]);
  });

  test("closed when proposed and closed now, in a renamed repository, or not to be read: it starts", async () => {
    for (const [proposed, now] of [
      [null, "closed"],
      ["open", "renamed"],
      ["open", "unchecked"],
    ] as const) {
      const stage = await cardWith(proposed);
      const { slackUserId } = await stage.member();
      const wired = wiredProposalPresses(db, stage);
      wired.targetReadsAs(now);
      await wired.press(slackUserId);
      expect(await wired.results(1)).toEqual(["proposal:started"]);
    }
  });
});

// A reply M1 read as telling the agent to go ahead: the same starter, the
// replier its presser, the reply's text after the draft.
describe("a reply read as starting the proposal, through the M1 runner's starter", () => {
  test("starts it once as the replier's, its first turn the draft then the reply's words, the reply among its sources", async () => {
    const stage = await proposalPressStage(db);
    const { userId, slackUserId } = await stage.member();
    const wired = wiredProposalPresses(db, stage);

    expect(await wired.reply(slackUserId, "go ahead, look at the cache")).toBe(
      "started",
    );
    expect(wired.created).toHaveLength(1);
    const [made] = wired.created;
    const message = `${PROPOSAL_MESSAGE}\n\n${STARTER_WORDS_LABEL}\ngo ahead, look at the cache`;
    expect(made?.input).toMatchObject({
      body: { message },
      task: {
        requestText: message,
        interpretation: {
          goal: PROPOSAL_DRAFT.goal,
          doneWhen: PROPOSAL_DRAFT.doneWhen,
        },
      },
    });
    expect(JSON.stringify(made?.input)).toContain(REPLY_TS);
    expect(made?.caller).toMatchObject({ actor: { userId } });
    const row = await proposalRow(db, stage.proposalId);
    expect(row?.started_by_user_id).toBe(userId);
    expect(row?.started_session_id).toBe(made?.sessionId ?? "none");
    expect(wired.ephemerals).toEqual([]);
  });

  test("a replier a mention of theirs would refuse starts nothing: judged on the release, refused, told alone, the proposal open", async () => {
    const stage = await proposalPressStage(db);
    const { slackUserId } = await stage.member();
    const wired = wiredProposalPresses(db, stage, (request) =>
      request.action === "session.submit"
        ? ({
            outcome: "deny",
            reason_code: "credential_unbound",
            effective_scopes: [],
          } as unknown as AuthorizationDecision)
        : ({
            outcome: "allow",
            reason_code: "role",
            effective_scopes: [],
          } as unknown as AuthorizationDecision),
    );

    expect(await wired.reply(slackUserId, "go")).toBe("refused");
    const judged = wired.asked.filter(
      (request) => request.action === "session.submit",
    );
    expect(judged.map((request) => request.resource)).toEqual([
      expect.objectContaining({
        kind: "surface_binding",
        release_id: stage.releaseId,
      }),
    ]);
    expect(wired.created).toEqual([]);
    expect((await proposalRow(db, stage.proposalId))?.state).toBe("open");
    expect(wired.ephemerals).toEqual([
      { userId: slackUserId, text: SLACK_NOTICE_MESSAGES.en.taskNoRight },
    ]);
  });

  test("its starter's press after a refusal waiting may clear reads the reply again from Slack, as it is now, and the task opens with it", async () => {
    const stage = await proposalPressStage(db);
    const { slackUserId } = await stage.member();
    const wired = wiredProposalPresses(db, stage);
    wired.refuseNextSession(
      new SessionServiceError("BACKEND_UNAVAILABLE", "busy"),
    );

    expect(await wired.reply(slackUserId, "go ahead")).toBe("started");
    expect(wired.created).toEqual([]);
    const row = await proposalRow(db, stage.proposalId);
    expect(row?.start_reply_ts).toBe(REPLY_TS);
    expect(row?.started_session_id).toBeNull();

    wired.thread.push({
      ts: REPLY_TS,
      user: slackUserId,
      text: "go ahead, look at the cache &amp; the lockfile",
    });
    await wired.press(slackUserId);
    await wired.results(1);
    expect(wired.created).toHaveLength(1);
    const message = `${PROPOSAL_MESSAGE}\n\n${STARTER_WORDS_LABEL}\ngo ahead, look at the cache & the lockfile`;
    expect(wired.created[0]?.input).toMatchObject({
      body: { message },
      task: { requestText: message },
    });
    expect(JSON.stringify(wired.created[0]?.input)).toContain(REPLY_TS);
    expect(wired.ephemerals).toEqual([
      {
        userId: slackUserId,
        text: SLACK_NOTICE_MESSAGES.en.proposalStartUnfinished,
      },
    ]);
  });

  test("a reply Slack no longer gives as its starter's opens the draft alone, and its starter alone is told the words were left out", async () => {
    const stage = await proposalPressStage(db);
    const { slackUserId } = await stage.member();
    const other = await stage.member();
    const wired = wiredProposalPresses(db, stage);
    wired.refuseNextSession(
      new SessionServiceError("BACKEND_UNAVAILABLE", "busy"),
    );
    expect(await wired.reply(slackUserId, "go ahead")).toBe("started");

    // Deleted, and another person's post is all Slack gives at its ts.
    wired.thread.push({
      ts: REPLY_TS,
      user: other.slackUserId,
      text: "not the starter's words",
    });
    await wired.press(slackUserId);
    await wired.results(1);
    expect(wired.created).toHaveLength(1);
    expect(wired.created[0]?.input).toMatchObject({
      body: { message: PROPOSAL_MESSAGE },
    });
    expect(JSON.stringify(wired.created[0]?.input)).not.toContain(
      "not the starter's words",
    );
    expect(wired.ephemerals).toEqual([
      {
        userId: slackUserId,
        text: SLACK_NOTICE_MESSAGES.en.proposalStartUnfinished,
      },
      {
        userId: slackUserId,
        text: SLACK_NOTICE_MESSAGES.en.proposalStartWordsUnread,
      },
    ]);
  });

  test("a reply read in another topic than the proposal's starts nothing, though its proposal id is open: unavailable, no session, no line, the proposal open", async () => {
    const stage = await proposalPressStage(db);
    const { slackUserId } = await stage.member();
    const wired = wiredProposalPresses(db, stage);

    expect(
      await wired.reply(
        slackUserId,
        "go ahead",
        randomUUID() as ConversationTopicId,
      ),
    ).toBe("unavailable");
    expect(wired.created).toEqual([]);
    expect(wired.ephemerals).toEqual([]);
    const row = await proposalRow(db, stage.proposalId);
    expect(row?.state).toBe("open");
    expect(row?.started_session_id).toBeNull();
  });

  test("a reply after a press started it opens nothing, and its replier alone is told it already started", async () => {
    const stage = await proposalPressStage(db);
    const first = await stage.member();
    const later = await stage.member();
    const wired = wiredProposalPresses(db, stage);

    await wired.press(first.slackUserId);
    await wired.results(1);
    expect(await wired.reply(later.slackUserId, "go")).toBe("already_started");
    expect(wired.created).toHaveLength(1);
    expect(wired.ephemerals).toEqual([
      {
        userId: later.slackUserId,
        text: SLACK_NOTICE_MESSAGES.en.proposalAlreadyStarted,
      },
    ]);
  });
});

test("a person whose Slack account is deactivated starts no proposal, by a press or a reply", async () => {
  const stage = await proposalPressStage(db);
  const { slackUserId } = await stage.member();
  const wired = wiredProposalPresses(db, stage);
  wired.personIs(slackUserId, { deleted: true });
  expect(await wired.reply(slackUserId, "go ahead")).not.toBe("started");
  await wired.press(slackUserId);
  expect(await wired.results(1)).not.toContain("proposal:started");
  expect(wired.created).toEqual([]);
});

describe("what is said in a proposal's thread after its card", () => {
  /** The ts `n` posts after the stage's card. */
  const after = (stage: ProposalPressStage, n: number) =>
    `${stage.cardTs.split(".")[0]}.${String(1000 + n).padStart(6, "0")}`;
  const firstTurn = (wired: ReturnType<typeof wiredProposalPresses>) =>
    (wired.created[0]?.input as { body: { message: string } }).body.message;

  test("[보안] a member's words go into the task; a guest's, a stranger's, a bot's, a deleted post and what stood before the card do not", async () => {
    const stage = await proposalPressStage(db);
    const { userId, slackUserId } = await stage.member();
    const other = (await stage.member()).slackUserId;
    const wired = wiredProposalPresses(db, stage);
    wired.personIs("U0GUEST", { is_restricted: true });
    wired.personIs("U0STRANGER", { team_id: "T0PARTNER" });
    wired.thread.push(
      { ts: "1792800000.000100", user: other, text: "thread head" },
      { ts: "1792800000.000250", user: other, text: "before it" },
      { ts: stage.cardTs, user: "U0BOT", botId: "B0BOT", text: "the card" },
      { ts: after(stage, 1), user: slackUserId, text: "only on main" },
      { ts: after(stage, 2), user: "U0GUEST", text: "guest words" },
      { ts: after(stage, 3), user: "U0STRANGER", text: "stranger words" },
      { ts: after(stage, 4), user: "U0BOT", botId: "B0BOT", text: "bot words" },
      { ts: after(stage, 5), user: other, text: "deleted words" },
      { ts: after(stage, 6), user: other, text: "and the &lt;lockfile&gt;" },
    );
    await db.execute(sql`
      INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts,
        deleted_at)
      VALUES (${stage.workspaceId}::uuid, 'T0PRESS', 'C0PRESS',
        ${after(stage, 5)}, now())`);

    await wired.press(slackUserId);
    expect(await wired.results(1)).toEqual(["proposal:started"]);
    expect(firstTurn(wired)).toBe(
      [
        PROPOSAL_MESSAGE,
        "",
        LATER_POSTS_LABEL,
        `<@${slackUserId}>, who started this:`,
        "<<<DATA\n| only on main\nDATA>>>",
        `<@${other}>:`,
        "<<<DATA\n| and the <lockfile>\nDATA>>>",
      ].join("\n"),
    );
    expect(wired.created[0]?.caller).toMatchObject({ actor: { userId } });
    expect(wired.ephemerals).toEqual([]);
    // The card's words stay as they were posted.
    const [edit] = await settleProposalPost(db, stage);
    expect(JSON.stringify(edit)).toContain(PROPOSAL_WORDS);
    expect(JSON.stringify(edit)).not.toContain("only on main");
  });

  test("more than one read's worth is read to its end", async () => {
    const stage = await proposalPressStage(db);
    const { slackUserId } = await stage.member();
    const wired = wiredProposalPresses(db, stage);
    for (let n = 1; n <= 60; n += 1) {
      wired.thread.push({
        ts: after(stage, n),
        user: slackUserId,
        text: `word ${n}.`,
      });
    }
    await wired.press(slackUserId);
    expect(await wired.results(1)).toEqual(["proposal:started"]);
    expect(firstTurn(wired)).toContain("| word 60.");
  });

  type Wired = ReturnType<typeof wiredProposalPresses>;
  test.each<
    [
      string,
      (wired: Wired) => void,
      "proposalLaterPostsNotRead" | "proposalLaterPostsUnread",
    ]
  >([
    [
      "shared with another organization",
      (wired) => wired.sharingIs("external"),
      "proposalLaterPostsNotRead",
    ],
    [
      "whose sharing Slack does not say",
      (wired) => wired.sharingIs(null),
      "proposalLaterPostsUnread",
    ],
    [
      "whose thread Slack does not give",
      (wired) => wired.refuseThreadReads(new Error("no answer")),
      "proposalLaterPostsUnread",
    ],
  ])(
    "[보안] in a channel %s nothing said goes in: the task opens from the card alone, its presser alone told",
    async (_which, given, line) => {
      const stage = await proposalPressStage(db);
      const { slackUserId } = await stage.member();
      const wired = wiredProposalPresses(db, stage);
      wired.thread.push({
        ts: after(stage, 1),
        user: slackUserId,
        text: "only on main",
      });
      given(wired);
      await wired.press(slackUserId);
      expect(await wired.results(1)).toEqual(["proposal:started"]);
      expect(firstTurn(wired)).toBe(PROPOSAL_MESSAGE);
      expect(wired.ephemerals).toEqual([
        { userId: slackUserId, text: SLACK_NOTICE_MESSAGES.en[line] },
      ]);
    },
  );
});

describe("two presses of a proposal's [Start] and the one session they make", () => {
  test.each([
    { first: "cut short", said: false },
    { first: "cut short", said: true },
    { first: "still going", said: false },
    { first: "still going", said: true },
  ])(
    "the first $first, a post between them $said: its thread holds the session, the proposal started",
    async ({ first, said }) => {
      const stage = await proposalPressStage(db);
      const { slackUserId } = await stage.member();
      const wired = wiredProposalPresses(db, stage);
      const pressAgain = async () => {
        if (said) {
          wired.thread.push({
            ts: `${stage.cardTs.split(".")[0]}.001001`,
            user: slackUserId,
            text: "only on main",
          });
        }
        await wired.press(slackUserId);
      };
      wired.onCreated(async () => {
        if (first === "cut short") throw new Error("connection lost");
        await pressAgain();
        await wired.results(1);
      });
      await wired.press(slackUserId);
      if (first === "cut short") {
        await wired.results(1);
        await pressAgain();
      }

      expect(await wired.results(2)).toContain("proposal:started");
      expect(wired.created).toHaveLength(1);
      const sessionId = wired.created[0]?.sessionId ?? "none";
      const links = await db
        .select({ sessionId: schema.sessionLinks.sessionId })
        .from(schema.sessionLinks)
        .where(eq(schema.sessionLinks.agentId, stage.agentId));
      expect(links).toEqual([{ sessionId }]);
      expect(await proposalRow(db, stage.proposalId)).toMatchObject({
        state: "started",
        started_session_id: sessionId,
      });
    },
  );
});

test.each([{ beside: false }, { beside: true }])(
  "two proposals of one post share a session, each one's task asked for: the second pressed while the first is opening $beside",
  async ({ beside }) => {
    const stage = await proposalPressStage(db);
    const { slackUserId } = await stage.member();
    const second = randomUUID() as TaskProposalId;
    await db.execute(sql`
      INSERT INTO task_proposals SELECT (jsonb_populate_record(p,
        jsonb_build_object('id', ${second}::text, 'seq', 2))).*
      FROM task_proposals p WHERE p.id = ${stage.proposalId}::uuid`);
    const wired = wiredProposalPresses(db, stage);
    const pressSecond = () =>
      wired.press(slackUserId, {
        actionId: SLACK_INTERACTION_ACTIONS.proposalStart,
        proposalId: second,
        ts: stage.cardTs,
      });
    if (beside) {
      wired.onCreated(async () => {
        const reading = Promise.withResolvers<void>();
        // The second reads the thread until the first is over.
        wired.onThreadRead(async () => {
          reading.resolve();
          await wired.results(1);
        });
        await pressSecond();
        await reading.promise;
      });
    }
    await wired.press(slackUserId);
    await wired.results(1);
    if (!beside) await pressSecond();

    expect(await wired.results(2)).toEqual([
      "proposal:started",
      "proposal:started",
    ]);
    expect(wired.created).toHaveLength(1);
    const sessionId = wired.created[0]?.sessionId ?? "none";
    expect(wired.appended).toEqual([
      { sessionId, message: expect.stringContaining(PROPOSAL_DRAFT.goal) },
    ]);
    expect(await proposalRow(db, second)).toMatchObject({
      state: "started",
      started_session_id: sessionId,
    });
  },
);
