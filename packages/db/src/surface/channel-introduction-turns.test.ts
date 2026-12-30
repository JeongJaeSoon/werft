import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationTurnId,
  conversationCallKeySchema,
  conversationRuntimeIdSchema,
  conversationTurnLeaseIdSchema,
  SLACK_NOTICE_VERSIONS,
  slackNoticeWindow,
  type TaskProposalId,
} from "@werft-ai/contracts";
import {
  type DueChannelIntroduction,
  type FollowUpTurnWrite,
  hashConversationCallToken,
  publishNoticeKey,
  runChannelIntroductionPass,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresAgentEmergencyStopStore } from "../agents/agent-emergency-stop.ts";
import { createPostgresWorkspaceEmergencyStopStore } from "../agents/workspace-emergency-stop.ts";
import { createPostgresConversationReadToolStore } from "../conversations/conversation-read-tools.ts";
import { createPostgresTaskProposalStore } from "../conversations/task-proposals.ts";
import { createPostgresAgentStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentIdentities,
  agentReleases,
  agents,
  agentVersions,
  conversationTopics,
  conversationTurns,
  memberTeams,
  slackApps,
  slackInstallations,
  surfaceBindings,
  users,
  workspaces,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { removeAllRecords } from "../testing/conversation-records.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { idOf, person } from "../testing/people.ts";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
} from "../testing/spec-pins.ts";
import {
  channelIntroductionDedupeKey,
  createPostgresChannelIntroductionTurns,
} from "./channel-introduction-turns.ts";
import { createPostgresChannelIntroductionStore } from "./channel-introductions.ts";
import { removeConversationRecords } from "./conversation-records.ts";
import { createPostgresPublishNoticeStore } from "./publish-notices.ts";
import { unnoticedSlackChannels } from "./slack-channel-notices.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import { createPostgresSurfaceBindingStore } from "./surface-bindings.ts";

const NOTICE = "The agent reads this channel.";
const noticeIn = (locale: string) =>
  locale === "en" ? NOTICE : `${NOTICE} (${locale})`;
const CHANNEL = "C0INTRO";
const OPEN_FOR_MS = 6 * 60 * 60 * 1000;
const POSTED_TS = "1765000500.000100";

describe("an introduction's turn and post", () => {
  let client: PGlite;
  let db: Database;
  let counter = 0;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  }, 120_000);
  afterAll(async () => {
    await client.close();
  });

  const store = () =>
    createPostgresChannelIntroductionTurns(db, {
      noticeText: (locale) => noticeIn(locale),
      openForMs: async () => OPEN_FOR_MS,
      greetingText: (name, locale) => `Hello, ${name} (${locale})`,
    });

  const turnWrite = (): FollowUpTurnWrite => {
    const turnId = randomUUID() as ConversationTurnId;
    return {
      turnId,
      tokenHash: hashConversationCallToken(randomUUID()),
      releaseId: null,
      connectionId: "conn-messages",
      path: "/v1/messages",
      model: "claude-haiku-4-5",
      maxTokens: 256,
      maxRequestBytes: 4_096,
      callKey: conversationCallKeySchema.parse(`${turnId}:m2`),
      ttlMs: 180_000,
    };
  };

  /**
   * An agent with its app installed, a public channel bound `on` that it
   * reads every message of, and the introduction a person's invite queued.
   */
  async function world() {
    counter += 1;
    const workspaceId = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: `ws-intro-${counter}`, name: "ws" });
    const agentId = randomUUID();
    await fixtureAgent(db, {
      id: agentId,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: `intro-${counter}`,
      name: "agent",
      conversationRollout: "on",
    });
    const appId = `A0INTRO${counter}`;
    await db.insert(slackApps).values({
      id: randomUUID(),
      workspaceId,
      kind: "agent",
      agentId,
      state: "created",
      appId,
      clientId: `${counter}.7`,
      redirectUrl: "https://console.example/cb",
    });
    const teamId = `T0INTRO${counter}`;
    const installationId = randomUUID();
    await db
      .insert(slackInstallations)
      .values({ id: installationId, workspaceId, appId, teamId });
    await db.insert(agentIdentities).values({
      id: randomUUID(),
      workspaceId,
      agentId,
      provider: "slack_bot",
      installationId,
      externalPrincipalId: `U0BOT${counter}`,
      credentialRef: `slack/bot-${counter}`,
    });
    const bindingId = randomUUID();
    await db.insert(surfaceBindings).values({
      id: bindingId,
      workspaceId,
      agentId,
      surface: "slack",
      installationId,
      externalSurfaceId: CHANNEL,
      surfaceKind: "public_channel",
      mode: "on",
      listen: "free",
      membership: "joined",
      ceilingActions: [],
      ceilingDisclosure: "summary",
    });
    const claimed = await createPostgresChannelIntroductionStore(db).claim({
      installationId,
      channelId: CHANNEL,
      inviterSlackUserId: "U0PERSON",
    });
    if (claimed !== "queued") throw new Error(claimed);
    const due = async (): Promise<DueChannelIntroduction> => {
      const found = (await store().due(1_000)).find(
        (intro) => intro.installationId === installationId,
      );
      if (found === undefined) throw new Error("not due");
      return found;
    };
    const row = async () =>
      rowsOf<{
        state: string;
        attempt: number;
        drafts: unknown;
        posted_ts: string | null;
      }>(
        await db.execute(sql`
          SELECT state, attempt, drafts, posted_ts FROM channel_introductions
          WHERE installation_id = ${installationId}::uuid`),
      )[0];
    const setBinding = (values: Partial<typeof surfaceBindings.$inferInsert>) =>
      db
        .update(surfaceBindings)
        .set(values)
        .where(eq(surfaceBindings.id, bindingId));
    return {
      workspaceId,
      agentId,
      installationId,
      bindingId,
      teamId,
      due,
      row,
      setBinding,
    };
  }
  type World = Awaited<ReturnType<typeof world>>;

  /** Its turn written for the first try, with one message as its source. */
  async function woken(w: World) {
    const intro = await w.due();
    const placed = await store().placeAtomic(intro);
    if (placed === null) throw new Error("not placed");
    const turn = turnWrite();
    const woke = await store().wakeAtomic({
      intro: { ...intro, ...placed },
      sources: [{ ts: "1765000000.000100", slackUserId: "U0WRITER" }],
      turn,
    });
    return { intro, placed, turn, woke };
  }

  /** The turn leased to a runtime. */
  async function leased(turnId: ConversationTurnId, topicId: string) {
    const leaseId = conversationTurnLeaseIdSchema.parse(randomUUID());
    const runtimeId = conversationRuntimeIdSchema.parse(randomUUID());
    await db.execute(sql`
      INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id,
        state, take_by, take_ms, lease_id, runtime_id, lease_expires_at)
      VALUES (${turnId}::uuid, ${randomUUID()}::uuid, 1, ${topicId}::uuid,
        'leased', now(), 0, ${leaseId}::uuid, ${runtimeId}::uuid,
        now() + interval '150 seconds')`);
    return { leaseId, runtimeId };
  }

  const THIRD = {
    title: "Tidy the runbook",
    goal: "bring the runbook up to date",
    done_when: "the runbook matches the deploy",
  };

  /** The turn leased to a runtime, and its decision called as the tool. */
  async function decided(
    turnId: ConversationTurnId,
    topicId: string,
    tool: "introduce" | "no_reply",
    options: { third?: boolean } = {},
  ) {
    const { leaseId, runtimeId } = await leased(turnId, topicId);
    return createPostgresConversationReadToolStore(db).recordDecision({
      turnId,
      leaseId,
      runtimeId,
      decision:
        tool === "introduce"
          ? {
              tool: "introduce",
              body: "Hi, I watch this team's deploys.",
              proposals: [
                {
                  title: "Triage failing deploys",
                  goal: "find why deploys fail",
                  done_when: "the cause is written up",
                },
                {
                  title: "Summarize the week",
                  goal: "sum up the channel's week",
                  done_when: "a summary is posted",
                  repository: "repo-main",
                },
                ...(options.third === true ? [THIRD] : []),
              ],
              reason: "a deploys channel",
            }
          : { tool: "no_reply", reason: "nothing to offer" },
    });
  }

  const outboxOf = async (installationId: string) =>
    rowsOf<{
      kind: string;
      text: string;
      notice: string | null;
      proposals: { proposal_id: string; title: string; goal: string }[] | null;
      thread_ts: string;
      id: string;
    }>(
      await db.execute(sql`
        SELECT id, kind, body->>'text' AS text, body->>'notice' AS notice,
          body->'proposals' AS proposals, thread_ts FROM slack_outbox
        WHERE installation_id = ${installationId}::uuid
        ORDER BY created_at`),
    );

  const proposalsOf = async (turnId: string) =>
    rowsOf<{
      id: string;
      seq: number;
      source_ts: string;
      topic_id: string;
      state: string;
      draft: unknown;
      expires_in_ms: number;
      sources_overflow: boolean;
    }>(
      await db.execute(sql`
        SELECT id, seq, source_ts, topic_id, state, draft, sources_overflow,
          (extract(epoch FROM expires_at - opened_at) * 1000)::bigint
            AS expires_in_ms
        FROM task_proposals WHERE turn_id = ${turnId}::uuid ORDER BY seq`),
    ).map((row) => ({ ...row, expires_in_ms: Number(row.expires_in_ms) }));

  /** An introduction decided with its post enqueued, and the post sent. */
  async function placedPost(w: World, options: { third?: boolean } = {}) {
    const { placed, turn } = await woken(w);
    await decided(turn.turnId, placed.topicId, "introduce", options);
    expect(await store().postAtomic(await w.due())).toBe("posting");
    await db.execute(sql`
      UPDATE slack_outbox SET status = 'sent', slack_ts = ${POSTED_TS}
      WHERE installation_id = ${w.installationId}::uuid`);
    return { placed, turn };
  }

  const noticeKey = (w: World) => {
    const window = slackNoticeWindow(SLACK_NOTICE_VERSIONS);
    if (window === null) throw new Error("no notice version");
    return `channel-notice:${w.agentId}:${w.teamId}:${CHANNEL}:${window.oldestCounted}`;
  };

  const unnoticed = async (w: World, introductions: "record" | "on") =>
    (await unnoticedSlackChannels(db, { limit: 1_000, introductions })).some(
      (target) => target.installationId === w.installationId,
    );

  test("one turn per try: a pass that read the row as another did writes none", async () => {
    const w = await world();
    const { intro, placed, woke } = await woken(w);
    expect(woke.outcome).toBe("issued");
    const again = await store().wakeAtomic({
      intro: { ...intro, ...placed },
      sources: [],
      turn: turnWrite(),
    });
    expect(again).toEqual({ outcome: "moved" });
    const turns = await db
      .select({
        origin: conversationTurns.origin,
        state: conversationTurns.state,
        requesterKind: conversationTurns.requesterKind,
        requesterId: conversationTurns.requesterId,
      })
      .from(conversationTurns)
      .where(eq(conversationTurns.topicId, placed.topicId));
    expect(turns).toEqual([
      {
        origin: "m2",
        state: "running",
        requesterKind: "agent",
        requesterId: w.agentId,
      },
    ]);
    expect(await w.row()).toMatchObject({ state: "turn_queued", attempt: 1 });
    // Its topic has no Slack thread until its post goes out.
    const [topic] = await db
      .select({ ts: conversationTopics.slackThreadTs })
      .from(conversationTopics)
      .where(eq(conversationTopics.id, placed.topicId));
    expect(topic).toEqual({ ts: null });
  });

  test("two passes that read the row alike write one topic, and its turn runs in it", async () => {
    const w = await world();
    const first = await w.due();
    const second = await w.due();
    const placed = await store().placeAtomic(first);
    expect(await store().placeAtomic(second)).toEqual(placed);
    if (placed === null) throw new Error("not placed");
    const topics = await db
      .select({ id: conversationTopics.id })
      .from(conversationTopics)
      .where(eq(conversationTopics.agentId, w.agentId));
    expect(topics).toEqual([{ id: placed.topicId }]);
    const turn = turnWrite();
    const woke = await store().wakeAtomic({
      intro: { ...second, ...placed },
      sources: [],
      turn,
    });
    expect(woke.outcome).toBe("issued");
    const [written] = await db
      .select({ topicId: conversationTurns.topicId })
      .from(conversationTurns)
      .where(eq(conversationTurns.id, turn.turnId));
    expect(written).toEqual({ topicId: placed.topicId });
    expect((await w.due()).topicId).toBe(placed.topicId);
  });

  test("an agent stopped since its invite, its workspace's stop held, is withdrawn at its wake, with no turn", async () => {
    const w = await world();
    await db
      .update(workspaces)
      .set({ settings: { kill_switch: true } })
      .where(eq(workspaces.id, w.workspaceId));
    const { placed, woke } = await woken(w);
    expect(woke).toEqual({ outcome: "withdrawn" });
    expect(await w.row()).toMatchObject({ state: "withdrawn", attempt: 0 });
    const turns = await db
      .select({ id: conversationTurns.id })
      .from(conversationTurns)
      .where(eq(conversationTurns.topicId, placed.topicId));
    expect(turns).toEqual([]);
  });

  test.each(["agent", "workspace", "channel"])(
    "one decided and not posted as its %s is stopped is withdrawn, once turned on again too",
    async (kind) => {
      const w = await world();
      const { placed, turn } = await woken(w);
      await decided(turn.turnId, placed.topicId, "introduce");
      const principal = await person(db, w.workspaceId, "owner");
      const by = { principal, workspaceId: w.workspaceId, reason: "a leak" };
      if (kind === "agent") {
        const stops = createPostgresAgentEmergencyStopStore(db);
        const input = { ...by, agentId: w.agentId };
        expect((await stops.stop(input)).outcome).toBe("stopped");
        expect((await stops.reenable(input)).outcome).toBe("reenabled");
      } else if (kind === "workspace") {
        const stops = createPostgresWorkspaceEmergencyStopStore(db);
        const input = { ...by, actorUserId: idOf(principal) };
        expect((await stops.stop(input)).outcome).toBe("stopped");
        expect((await stops.reenable(input)).outcome).toBe("reenabled");
      } else {
        const stops = createPostgresSurfaceBindingStore(db);
        const input = { ...by, agentId: w.agentId, bindingId: w.bindingId };
        expect((await stops.emergencyStop(input)).outcome).toBe("stopped");
        expect((await stops.endEmergencyStop(input)).outcome).toBe("ended");
        // As it was before, whatever the end of the stop leaves it at.
        await w.setBinding({ mode: "on", listen: "free" });
      }
      expect(await store().postAtomic(await w.due())).toBe("withdrawn");
      expect(
        (await outboxOf(w.installationId)).filter(
          (post) => post.kind === "channel_introduction",
        ),
      ).toEqual([]);
    },
  );

  test("the read tools take an introduction's turn as one", async () => {
    const w = await world();
    const { placed, turn } = await woken(w);
    const lease = await leased(turn.turnId, placed.topicId);
    const admitted = await createPostgresConversationReadToolStore(db).admit({
      turnId: turn.turnId,
      ...lease,
      tool: "introduce",
      now: new Date(),
    });
    expect(admitted).toMatchObject({
      outcome: "admitted",
      turn: { introduction: true },
    });
  });

  test("a channel that stopped listening is withdrawn at its wake, with no turn", async () => {
    const w = await world();
    await w.setBinding({ listen: "off" });
    const { woke } = await woken(w);
    expect(woke).toEqual({ outcome: "withdrawn" });
    expect(await w.row()).toMatchObject({ state: "withdrawn", attempt: 0 });
  });

  test("a deleted agent's introduction is due no more, so no pass asks Slack who is in its channel", async () => {
    const w = await world();
    const admin = await person(db, w.workspaceId, "owner");
    const isDue = async () =>
      (await store().due(1_000)).some(
        (intro) => intro.installationId === w.installationId,
      );
    expect(await isDue()).toBe(true);
    const deleted = await createPostgresAgentStore(db).archive({
      principal: admin,
      workspaceId: w.workspaceId,
      agentId: w.agentId,
      deletedBy: idOf(admin),
    });
    expect(deleted.outcome).toBe("archived");
    expect(await isDue()).toBe(false);
  });

  test("the inviter's Werft language is read by their linked Slack account of its team, and nobody else's", async () => {
    const w = await world();
    expect(await w.due()).toMatchObject({
      fixedLanguage: null,
      inviterLanguage: null,
    });
    const link = async (teamId: string, locale: "ja" | "ko") => {
      const userId = randomUUID();
      await db.execute(sql`
        INSERT INTO users (id, email, display_name, locale)
        VALUES (${userId}::uuid, ${`${userId}@example.invalid`}, 'person', ${locale})`);
      await db.execute(sql`
        INSERT INTO linked_accounts (id, workspace_id, user_id, provider,
          external_tenant, external_user_id, status, verified_via, verified_at)
        VALUES (${randomUUID()}::uuid, ${w.workspaceId}::uuid,
          ${userId}::uuid, 'slack', ${teamId}, 'U0PERSON', 'active',
          'slack_oidc', now())`);
    };
    await link(`${w.teamId}X`, "ko");
    expect((await w.due()).inviterLanguage).toBeNull();
    await link(w.teamId, "ja");
    expect((await w.due()).inviterLanguage).toBe("ja");
  });

  test.each([
    ["안녕하세요, 이 팀의 배포를 지켜보는 에이전트입니다.", "ko"],
    ["こんにちは。このチームのデプロイを見守ります。", "ja"],
    ["Hi, I watch this team's deploys.", "en"],
    // It says no language: the person's who invited it.
    ["🤖", "ja"],
  ] as const)(
    "the buttons and the notice line under %j are in %s",
    async (words, locale) => {
      const w = await world();
      const { placed, turn } = await woken(w);
      await decided(turn.turnId, placed.topicId, "introduce");
      await db
        .update(conversationTurns)
        .set({ answerText: words })
        .where(eq(conversationTurns.id, turn.turnId));
      await store().postAtomic({ ...(await w.due()), inviterLanguage: "ja" });
      const [post] = rowsOf<{ body: { locale?: string; notice?: string } }>(
        await db.execute(sql`
        SELECT body FROM slack_outbox
        WHERE installation_id = ${w.installationId}::uuid`),
      );
      expect(post?.body).toMatchObject({ locale, notice: noticeIn(locale) });
    },
  );

  test("an introduction decided keeps its tasks, and its one post carries the notice line the channel is owed", async () => {
    const w = await world();
    const { placed, turn } = await woken(w);
    expect(
      (await decided(turn.turnId, placed.topicId, "introduce")).outcome,
    ).toBe("recorded");
    expect((await w.row())?.drafts).toEqual([
      {
        title: "Triage failing deploys",
        goal: "find why deploys fail",
        doneWhen: "the cause is written up",
        repository: null,
      },
      {
        title: "Summarize the week",
        goal: "sum up the channel's week",
        doneWhen: "a summary is posted",
        repository: "repo-main",
      },
    ]);
    // While posting is on, a channel its introduction tells is not noticed
    // apart; while it is off, the notice goes as it always did.
    expect(await unnoticed(w, "on")).toBe(false);
    expect(await unnoticed(w, "record")).toBe(true);

    const read = await w.due();
    // Not posting yet: there is no post to place it on.
    expect(await store().placedAtomic(read)).toBe("moved");
    expect(await store().postAtomic(read)).toBe("posting");
    // Read as before, or as it stands now: posted once.
    expect(await store().postAtomic(read)).toBe("moved");
    expect(await store().postAtomic(await w.due())).toBe("moved");
    const posts = await outboxOf(w.installationId);
    expect(
      posts.map((post) => ({
        kind: post.kind,
        thread_ts: post.thread_ts,
        text: post.text,
        notice: post.notice,
        offered: post.proposals?.map(({ title, goal }) => ({ title, goal })),
      })),
    ).toEqual([
      {
        kind: "channel_introduction",
        thread_ts: "",
        text: "Hi, I watch this team's deploys.",
        notice: NOTICE,
        offered: [
          { title: "Triage failing deploys", goal: "find why deploys fail" },
          {
            title: "Summarize the week",
            goal: "sum up the channel's week",
          },
        ],
      },
    ]);
    expect(await unnoticed(w, "on")).toBe(false);

    expect(await store().placedAtomic(await w.due())).toBe("waiting");
    await db.execute(sql`
      UPDATE slack_outbox SET status = 'sent', slack_ts = '1765000500.000100'
      WHERE id = ${posts[0]?.id}::uuid`);
    expect(await store().placedAtomic(await w.due())).toBe("posted");
    expect(await w.row()).toMatchObject({
      state: "posted",
      posted_ts: "1765000500.000100",
    });
    const [topic] = await db
      .select({
        channel: conversationTopics.slackChannelId,
        ts: conversationTopics.slackThreadTs,
      })
      .from(conversationTopics)
      .where(eq(conversationTopics.id, placed.topicId));
    expect(topic).toEqual({ channel: CHANNEL, ts: "1765000500.000100" });
  });

  test("a channel already told under the notice gets the introduction alone", async () => {
    const w = await world();
    const { placed, turn } = await woken(w);
    await createPostgresSlackOutboxStore(db).enqueue({
      workspaceId: w.workspaceId,
      agentId: w.agentId,
      appId: (
        await db
          .select({ id: slackApps.id })
          .from(slackApps)
          .where(eq(slackApps.agentId, w.agentId))
      )[0]?.id as string,
      installationId: w.installationId,
      kind: "channel_notice",
      channelId: CHANNEL,
      threadTs: "",
      surfaceUserId: null,
      sessionLinkId: null,
      sessionId: null,
      body: { tells: "channel.reads", text: NOTICE },
      dedupeKey: noticeKey(w),
    });
    await decided(turn.turnId, placed.topicId, "introduce");
    expect(await store().postAtomic(await w.due())).toBe("posting");
    const posts = await outboxOf(w.installationId);
    expect(posts.map((post) => [post.kind, post.text, post.notice])).toEqual([
      ["channel_notice", NOTICE, null],
      ["channel_introduction", "Hi, I watch this team's deploys.", null],
    ]);
  });

  test("no task is written before its post is placed, and a post of three tasks writes three, each its own place of the turn", async () => {
    const w = await world();
    const { placed, turn } = await woken(w);
    await decided(turn.turnId, placed.topicId, "introduce", { third: true });
    await store().postAtomic(await w.due());
    expect(await proposalsOf(turn.turnId)).toEqual([]);
    // Posted but with no ts yet: still none.
    expect(await store().placedAtomic(await w.due())).toBe("waiting");
    expect(await proposalsOf(turn.turnId)).toEqual([]);

    const [post] = await outboxOf(w.installationId);
    await db.execute(sql`
      UPDATE slack_outbox SET status = 'sent', slack_ts = ${POSTED_TS}
      WHERE id = ${post?.id}::uuid`);
    expect(await store().placedAtomic(await w.due())).toBe("posted");

    const rows = await proposalsOf(turn.turnId);
    expect(
      rows.map((row) => [row.seq, row.state, row.source_ts, row.topic_id]),
    ).toEqual([
      [0, "open", POSTED_TS, placed.topicId],
      [1, "open", POSTED_TS, placed.topicId],
      [2, "open", POSTED_TS, placed.topicId],
    ]);
    // The ids the post's buttons name, in the order it offered them.
    expect(rows.map((row) => row.id)).toEqual(
      (post?.proposals ?? []).map((offered) => offered.proposal_id),
    );
    expect(rows.map((row) => row.draft)).toEqual([
      {
        goal: "find why deploys fail",
        doneWhen: "the cause is written up",
        repository: null,
      },
      {
        goal: "sum up the channel's week",
        doneWhen: "a summary is posted",
        repository: "repo-main",
      },
      {
        goal: THIRD.goal,
        doneWhen: THIRD.done_when,
        repository: null,
      },
    ]);
    // Open as long as the installation says a proposal stays open.
    expect(rows.map((row) => row.expires_in_ms)).toEqual([
      OPEN_FOR_MS,
      OPEN_FOR_MS,
      OPEN_FOR_MS,
    ]);
  });

  test("a reply that took the thread first keeps the introduction's tasks", async () => {
    const w = await world();
    const { placed, turn } = await placedPost(w);
    const replyTopic = randomUUID();
    await db.insert(conversationTopics).values({
      id: replyTopic,
      workspaceId: w.workspaceId,
      agentId: w.agentId,
      conversationId: placed.conversationId,
      conversationKind: "channel",
      slackTeamId: w.teamId,
      slackChannelId: CHANNEL,
      slackThreadTs: POSTED_TS,
    });

    expect(await store().placedAtomic(await w.due())).toBe("posted");
    expect((await proposalsOf(turn.turnId)).map((row) => row.topic_id)).toEqual(
      [replyTopic, replyTopic],
    );
  });

  test("the same post placed twice writes its tasks once", async () => {
    const w = await world();
    const { turn } = await placedPost(w, { third: true });
    const read = await w.due();
    expect(await store().placedAtomic(read)).toBe("posted");
    const first = await proposalsOf(turn.turnId);
    expect(first).toHaveLength(3);
    // A pass that read the row before the first one placed it.
    expect(await store().placedAtomic(read)).toBe("moved");
    expect(await proposalsOf(turn.turnId)).toEqual(first);
  });

  test("a task's sources are the post and the messages its turn read", async () => {
    const w = await world();
    const { turn } = await placedPost(w);
    await store().placedAtomic(await w.due());
    const refs = rowsOf<{
      proposal_id: string;
      channel_id: string;
      ts: string;
    }>(
      await db.execute(sql`
        SELECT s.proposal_id, s.channel_id, s.ts FROM task_proposal_sources s
        JOIN task_proposals p ON p.id = s.proposal_id
        WHERE p.turn_id = ${turn.turnId}::uuid
        ORDER BY p.seq, s.ts`),
    );
    expect(refs.map((ref) => [ref.channel_id, ref.ts])).toEqual([
      [CHANNEL, "1765000000.000100"],
      [CHANNEL, POSTED_TS],
      [CHANNEL, "1765000000.000100"],
      [CHANNEL, POSTED_TS],
    ]);
  });

  test("a turn's tasks do not clash with another turn's first, nor with a thread proposal with no seq", async () => {
    const w = await world();
    const { turn } = await placedPost(w);
    await store().placedAtomic(await w.due());
    // A proposal of the shape from before this column: its turn's only one.
    const older = randomUUID();
    await db.execute(sql`SET session_replication_role = replica`);
    await db.execute(sql`
      INSERT INTO task_proposals (id, workspace_id, agent_id, conversation_id,
        topic_id, turn_id, source_ts, draft, state, expires_at)
      VALUES (${randomUUID()}::uuid, ${w.workspaceId}::uuid,
        ${w.agentId}::uuid, ${randomUUID()}::uuid, ${randomUUID()}::uuid,
        ${older}::uuid, '1765000001.000100', '{}'::jsonb, 'open',
        now() + interval '1 day')`);
    await db.execute(sql`SET session_replication_role = origin`);
    expect((await proposalsOf(older)).map((row) => row.seq)).toEqual([0]);
    expect((await proposalsOf(turn.turnId)).map((row) => row.seq)).toEqual([
      0, 1,
    ]);
  });

  describe("the greeting of a team with no budget", () => {
    test("is one post with the notice line the channel is owed, no turn and no task, and the introduction is greeted", async () => {
      const w = await world();
      expect(await store().greetAtomic(await w.due(), "en")).toBe("greeted");
      const [post, ...others] = await outboxOf(w.installationId);
      expect(others).toEqual([]);
      expect([post?.kind, post?.text, post?.notice, post?.thread_ts]).toEqual([
        "channel_introduction",
        "Hello, agent (en)",
        NOTICE,
        "",
      ]);
      expect(post?.proposals).toBeNull();
      expect((await w.row())?.state).toBe("greeted");
      const [turns] = rowsOf<{ count: number }>(
        await db.execute(sql`
          SELECT count(*)::int AS count FROM conversation_turns
          WHERE slack_installation_id = ${w.installationId}::uuid`),
      );
      expect(turns?.count).toBe(0);
      // Told once, by the greeting, and not again on its own.
      expect(await unnoticed(w, "on")).toBe(false);
    });

    test("a channel already told under the notice gets the greeting alone", async () => {
      const w = await world();
      await createPostgresSlackOutboxStore(db).enqueue({
        workspaceId: w.workspaceId,
        agentId: w.agentId,
        appId: (
          await db
            .select({ id: slackApps.id })
            .from(slackApps)
            .where(eq(slackApps.agentId, w.agentId))
        )[0]?.id as string,
        installationId: w.installationId,
        kind: "channel_notice",
        channelId: CHANNEL,
        threadTs: "",
        surfaceUserId: null,
        sessionLinkId: null,
        sessionId: null,
        body: { tells: "channel.reads", text: NOTICE },
        dedupeKey: noticeKey(w),
      });
      expect(await store().greetAtomic(await w.due(), "en")).toBe("greeted");
      const posts = await outboxOf(w.installationId);
      expect(posts.map((post) => [post.kind, post.text, post.notice])).toEqual([
        ["channel_notice", NOTICE, null],
        ["channel_introduction", "Hello, agent (en)", null],
      ]);
    });

    test("is given once: a second pass that read the row alike finds it moved, and writes nothing", async () => {
      const w = await world();
      const intro = await w.due();
      expect(await store().greetAtomic(intro, "en")).toBe("greeted");
      expect(await store().greetAtomic(intro, "en")).toBe("moved");
      expect(await outboxOf(w.installationId)).toHaveLength(1);
    });

    test("a channel that stopped listening is withdrawn, with no greeting", async () => {
      const w = await world();
      const intro = await w.due();
      await w.setBinding({ listen: "off" });
      expect(await store().greetAtomic(intro, "en")).toBe("withdrawn");
      expect(await outboxOf(w.installationId)).toEqual([]);
      expect((await w.row())?.state).toBe("withdrawn");
    });

    test("an agent stopped since its invite gets no greeting", async () => {
      const w = await world();
      const intro = await w.due();
      await db
        .update(workspaces)
        .set({ settings: { kill_switch: true } })
        .where(eq(workspaces.id, w.workspaceId));
      expect(await store().greetAtomic(intro, "en")).toBe("withdrawn");
      expect(await outboxOf(w.installationId)).toEqual([]);
    });

    test("an introduction already posting is not greeted", async () => {
      const w = await world();
      await placedPost(w);
      expect(await store().greetAtomic(await w.due(), "en")).toBe("moved");
      expect(await outboxOf(w.installationId)).toHaveLength(1);
    });
  });

  describe("a channel that hears mentions alone", () => {
    const speaksFirst = (w: World, proactiveEnabled: boolean) =>
      db
        .update(agents)
        .set({ proactiveEnabled })
        .where(eq(agents.id, w.agentId));

    test("is due as quiet when its agent does not speak first or its channel listens for mentions, and as not quiet otherwise", async () => {
      const w = await world();
      expect((await w.due()).quiet).toBe(false);
      await speaksFirst(w, false);
      expect((await w.due()).quiet).toBe(true);
      await speaksFirst(w, true);
      expect((await w.due()).quiet).toBe(false);
      await w.setBinding({ listen: "mention" });
      expect((await w.due()).quiet).toBe(true);
    });

    test.each([
      ["an agent that does not speak first", { proactiveEnabled: false }],
      ["a channel set to mentions only", { listen: "mention" as const }],
      ["a channel another organization shares", { externalShared: true }],
    ])(
      "%s is greeted by a whole pass with no channel read and no turn asked",
      async (_name, off) => {
        const w = await world();
        if ("proactiveEnabled" in off) await speaksFirst(w, false);
        else await w.setBinding(off);
        const notAsked = () => {
          throw new Error("asked of a channel that hears mentions alone");
        };
        const result = await runChannelIntroductionPass(
          {
            store: {
              ...store(),
              // Only this world's: the others' rows stay as their tests left them.
              due: async (limit, after) =>
                (await store().due(limit, after)).filter(
                  (intro) => intro.installationId === w.installationId,
                ),
            },
            guests: async () => "absent",
            channel: notAsked,
            wake: notAsked,
            queue: { outcome: notAsked },
            endTurn: notAsked,
            claimMs: 60_000,
            logger: { info: () => {}, warn: () => {} },
          },
          { limit: 1_000, deadline: Number.POSITIVE_INFINITY },
        );
        expect(result).toMatchObject({ greeted: 1, queued: 0, failed: 0 });
        expect(
          (await outboxOf(w.installationId)).map((post) => post.text),
        ).toEqual(["Hello, agent (en)"]);
        expect((await w.row())?.state).toBe("greeted");
      },
    );

    test.each([
      ["the agent was switched off", (w: World) => speaksFirst(w, false)],
      [
        "another organization came in",
        (w: World) => w.setBinding({ externalShared: true }),
      ],
    ])(
      "a turn that ran while %s posts nothing and offers no task: the greeting takes its place",
      async (_name, change) => {
        const w = await world();
        const { placed, turn } = await woken(w);
        await decided(turn.turnId, placed.topicId, "introduce");
        await change(w);
        expect(await store().postAtomic(await w.due())).toBe("quiet");
        expect(await outboxOf(w.installationId)).toEqual([]);
        expect((await w.row())?.state).toBe("turn_queued");
        expect(await store().greetAtomic(await w.due(), "en")).toBe("greeted");
        const [post, ...others] = await outboxOf(w.installationId);
        expect(others).toEqual([]);
        expect([post?.kind, post?.text, post?.notice, post?.proposals]).toEqual(
          ["channel_introduction", "Hello, agent (en)", null, null],
        );
        expect((await w.row())?.state).toBe("greeted");
        expect(await proposalsOf(turn.turnId)).toEqual([]);
      },
    );

    test("a post already written stays when the agent is switched off after, and its tasks are opened", async () => {
      const w = await world();
      const { turn } = await placedPost(w);
      await speaksFirst(w, false);
      expect(await store().placedAtomic(await w.due())).toBe("posted");
      expect(await outboxOf(w.installationId)).toHaveLength(1);
      expect((await proposalsOf(turn.turnId)).map((row) => row.state)).toEqual([
        "open",
        "open",
      ]);
    });

    test("switched on again later, the channel is not introduced a second time", async () => {
      const w = await world();
      await speaksFirst(w, false);
      expect(await store().greetAtomic(await w.due(), "en")).toBe("greeted");
      await speaksFirst(w, true);
      expect(
        await createPostgresChannelIntroductionStore(db).claim({
          installationId: w.installationId,
          channelId: CHANNEL,
          inviterSlackUserId: "U0AGAIN",
        }),
      ).toBe("introduced_before");
      expect((await w.row())?.state).toBe("greeted");
      expect(await outboxOf(w.installationId)).toHaveLength(1);
    });
  });

  describe("the publish notice an introduction carries", () => {
    const PUBLISHER = "Ada";
    const notices = () => createPostgresPublishNoticeStore(db);
    const isOwed = async (w: World) =>
      (await notices().due(1_000, null)).some(
        (target) => target.agentId === w.agentId,
      );

    /**
     * The agent published by a person, its team naming `channel` for it, its
     * app holding a bot token: the publish notice is owed there.
     */
    async function published(w: World, channel: string | null = CHANNEL) {
      const publisherId = randomUUID();
      await db.insert(users).values({
        id: publisherId,
        email: `${publisherId}@example.invalid`,
        passwordHash: "argon2id$placeholder",
        displayName: PUBLISHER,
      });
      const versionId = randomUUID();
      await db.insert(agentVersions).values({
        id: versionId,
        agentId: w.agentId,
        versionNo: 1,
        card: { capabilities: { mcp: null } },
        contentSha256: "a".repeat(64),
      });
      const releaseId = `rel-${randomUUID()}`;
      await db.insert(agentReleases).values({
        id: releaseId,
        agentId: w.agentId,
        versionId,
        cardSha256: "a".repeat(64),
        connectionId: TEST_CONNECTION_ID,
        ...releaseSpecColumns(),
        runtimeConfigSnapshot: {},
        effectiveTools: [],
        createdBy: publisherId,
      });
      await db
        .update(agents)
        .set({ activeReleaseId: releaseId, activationRevision: 0 })
        .where(eq(agents.id, w.agentId));
      await db
        .update(slackApps)
        .set({ botTokenRef: `slack_app:${w.agentId}/slack_bot_token` })
        .where(eq(slackApps.agentId, w.agentId));
      await db
        .update(memberTeams)
        .set({ managingSlackChannelId: channel })
        .where(
          eq(
            memberTeams.id,
            sql`(SELECT managing_team_id FROM agents WHERE id = ${w.agentId}::uuid)`,
          ),
        );
    }

    const carrier = async (w: World) =>
      (
        await db
          .select({ key: slackApps.noticeOutboxKey })
          .from(slackApps)
          .where(eq(slackApps.agentId, w.agentId))
      )[0]?.key;

    const publishOf = async (installationId: string) =>
      rowsOf<{ publish: unknown; dedupe_key: string }>(
        await db.execute(sql`
          SELECT body->'publish' AS publish, dedupe_key FROM slack_outbox
          WHERE installation_id = ${installationId}::uuid
            AND kind = 'channel_introduction'`),
      )[0];

    /** The introduction decided and posted, and the notice owed all along. */
    async function posted(w: World) {
      const { placed, turn } = await woken(w);
      await decided(turn.turnId, placed.topicId, "introduce");
      expect(await store().postAtomic(await w.due())).toBe("posting");
      return turn;
    }

    test("the post to the team's channel carries the notice, which is then owed no more", async () => {
      const w = await world();
      await published(w);
      expect(await isOwed(w)).toBe(true);
      const turn = await posted(w);
      const post = await publishOf(w.installationId);
      expect(post?.publish).toEqual({
        agent_name: "agent",
        agent_summary: null,
        publisher_name: PUBLISHER,
        team_name: "fixture team",
      });
      expect(post?.dedupe_key).toBe(channelIntroductionDedupeKey(turn.turnId));
      expect(await carrier(w)).toBe(post?.dedupe_key);
      expect(await isOwed(w)).toBe(false);
    });

    test("the greeting of a team with no budget carries it too", async () => {
      const w = await world();
      await published(w);
      expect(await store().greetAtomic(await w.due(), "en")).toBe("greeted");
      const post = await publishOf(w.installationId);
      expect(post?.publish).toMatchObject({ agent_name: "agent" });
      expect(await carrier(w)).toBe(post?.dedupe_key);
      expect(await isOwed(w)).toBe(false);
    });

    test.each([
      ["pending", false],
      ["sending", false],
      ["sent", false],
      ["uncertain", false],
      ["failed", true],
      ["voided_by_delete", true],
    ])(
      "a carrying post that is %s leaves the notice owed again: %p",
      async (status, owed) => {
        const w = await world();
        await published(w);
        await posted(w);
        // A send under way holds a claim.
        await db.execute(sql`
        UPDATE slack_outbox SET status = ${status},
          claim_token = CASE WHEN ${status} = 'sending' THEN gen_random_uuid() END,
          lease_expires_at = CASE WHEN ${status} = 'sending'
            THEN now() + interval '1 minute' END
        WHERE installation_id = ${w.installationId}::uuid`);
        expect(await isOwed(w)).toBe(owed);
      },
    );

    test("a notice a sent post carried is owed no more once the agent's app is deleted and made again", async () => {
      const w = await world();
      await published(w);
      await posted(w);
      await db
        .update(slackApps)
        .set({ state: "deleted" })
        .where(eq(slackApps.agentId, w.agentId));
      const appId = `B0AGAIN${counter}`;
      await db.insert(slackApps).values({
        id: randomUUID(),
        workspaceId: w.workspaceId,
        kind: "agent",
        agentId: w.agentId,
        state: "created",
        appId,
        clientId: `${counter}.8`,
        redirectUrl: "https://console.example/cb",
        botTokenRef: `slack_app:${w.agentId}/slack_bot_token`,
      });
      const installationId = randomUUID();
      await db.insert(slackInstallations).values({
        id: installationId,
        workspaceId: w.workspaceId,
        appId,
        teamId: `T0AGAIN${counter}`,
      });
      await db.insert(agentIdentities).values({
        id: randomUUID(),
        workspaceId: w.workspaceId,
        agentId: w.agentId,
        provider: "slack_bot",
        installationId,
        externalPrincipalId: `U0AGAIN${counter}`,
        credentialRef: `slack/again-${counter}`,
      });
      const carried = (status: string) =>
        db.execute(sql`
          UPDATE slack_outbox SET status = ${status}
          WHERE installation_id = ${w.installationId}::uuid`);
      // The new app is one the notice is owed through, had nothing carried it.
      await carried("failed");
      expect(await isOwed(w)).toBe(true);
      await carried("sent");
      expect(await isOwed(w)).toBe(false);
    });

    describe("and a delete of its conversation's records", () => {
      const isDue = async (w: World) =>
        (await store().due(1_000)).some(
          (intro) => intro.installationId === w.installationId,
        );
      /** The channel keeps its one introduction, and none is on its way. */
      const expectMetOnce = async (w: World) => {
        expect(await isDue(w)).toBe(false);
        expect(
          await createPostgresChannelIntroductionStore(db).claim({
            installationId: w.installationId,
            channelId: CHANNEL,
            inviterSlackUserId: "U0AGAIN",
          }),
        ).toBe("introduced_before");
      };

      test.each([
        ["pending", "withdrawn", true],
        ["failed", "withdrawn", true],
        ["voided_by_delete", "withdrawn", true],
        ["sending", "posted", false],
        ["uncertain", "posted", false],
        ["sent", "posted", false],
      ])(
        "a post that is %s leaves it %s, offering no task, and the notice owed: %p",
        async (status, state, owed) => {
          const w = await world();
          await published(w);
          const { placed, turn } = await woken(w);
          await decided(turn.turnId, placed.topicId, "introduce");
          expect(await store().postAtomic(await w.due())).toBe("posting");
          const claim = status === "sending" ? randomUUID() : null;
          await db.execute(sql`
            UPDATE slack_outbox SET status = ${status},
              slack_ts = ${status === "sent" ? POSTED_TS : null},
              claim_token = ${claim}::uuid,
              lease_expires_at = CASE WHEN ${claim}::uuid IS NOT NULL
                THEN now() + interval '1 minute' END
            WHERE installation_id = ${w.installationId}::uuid`);
          expect(
            await removeAllRecords(db, placed.conversationId),
          ).toMatchObject({ counts: { turns: 1, posts: 1, introductions: 1 } });
          expect(await w.row()).toMatchObject({
            state,
            drafts: [],
            posted_ts: status === "sent" ? POSTED_TS : null,
          });
          expect(await outboxOf(w.installationId)).toEqual([]);
          expect(await isOwed(w)).toBe(owed);
          await expectMetOnce(w);
          expect(
            await removeAllRecords(db, placed.conversationId),
          ).toMatchObject({ counts: { turns: 0, posts: 0, introductions: 0 } });
        },
      );

      test("a posted one keeps its place, and its tasks are gone for a press", async () => {
        const w = await world();
        await published(w);
        const { placed, turn } = await placedPost(w);
        expect(await store().placedAtomic(await w.due())).toBe("posted");
        const [offered] = await proposalsOf(turn.turnId);
        const press = {
          proposalId: offered?.id as TaskProposalId,
          agentId: w.agentId,
        };
        const proposals = createPostgresTaskProposalStore(db);
        expect(await proposals.gone(press)).toBe(false);
        const another = { ...press, agentId: randomUUID() };
        expect(await proposals.gone(another)).toBe(true);
        await removeAllRecords(db, placed.conversationId);
        expect(await w.row()).toMatchObject({
          state: "posted",
          drafts: [],
          posted_ts: POSTED_TS,
        });
        expect(await proposalsOf(turn.turnId)).toEqual([]);
        expect(await proposals.startable(press)).toBeNull();
        expect(await proposals.gone(press)).toBe(true);
        expect(await isOwed(w)).toBe(false);
        await expectMetOnce(w);
      });

      test.each(["queued", "undecided", "decided"])(
        "one %s is withdrawn before any post",
        async (step) => {
          const w = await world();
          const intro = await w.due();
          const placed = await store().placeAtomic(intro);
          if (placed === null) throw new Error("not placed");
          if (step !== "queued") {
            const { turn } = await woken(w);
            if (step === "decided") {
              await decided(turn.turnId, placed.topicId, "introduce");
            }
          }
          const read = await w.due();
          await removeAllRecords(db, placed.conversationId);
          expect(await w.row()).toMatchObject({
            state: "withdrawn",
            // Null still says its turn decided nothing.
            drafts: step === "decided" ? [] : null,
          });
          // A pass that read it before the delete posts nothing either.
          expect(await store().postAtomic(read)).toBe("moved");
          expect(await store().greetAtomic(read, "en")).toBe("moved");
          expect(await outboxOf(w.installationId)).toEqual([]);
          await expectMetOnce(w);
        },
      );

      test("it clears the tasks of one that has no turn or post, and keeps another workspace's", async () => {
        const w = await world();
        const other = await world();
        for (const each of [w, other]) {
          const { turn } = await placedPost(each);
          expect(await store().placedAtomic(await each.due())).toBe("posted");
          await db.execute(sql`
            DELETE FROM conversation_turns WHERE id = ${turn.turnId}::uuid`);
          await db.execute(sql`
            DELETE FROM slack_outbox
            WHERE installation_id = ${each.installationId}::uuid`);
        }
        const [conversation] = rowsOf<{ id: string }>(
          await db.execute(sql`
            SELECT id FROM conversations WHERE agent_id = ${w.agentId}::uuid`),
        );
        expect(
          await removeAllRecords(db, conversation?.id ?? ""),
        ).toMatchObject({ counts: { turns: 0, posts: 0, introductions: 1 } });
        expect(await w.row()).toMatchObject({
          drafts: [],
          posted_ts: POSTED_TS,
        });
        expect((await other.row())?.drafts).toHaveLength(2);
      });

      test.each(["channel", "Slack team", "agent"])(
        "it leaves the introduction of another %s",
        async (another) => {
          const w = await world();
          const { placed } = await placedPost(w);
          expect(await store().placedAtomic(await w.due())).toBe("posted");
          const agentId = another === "agent" ? randomUUID() : w.agentId;
          if (another === "agent") {
            await fixtureAgent(db, {
              id: agentId,
              workspaceId: w.workspaceId,
              managingTeamId: await fixtureTeam(db, w.workspaceId),
              slug: `intro-other-${counter}`,
              name: "other",
            });
          }
          const installationId = randomUUID();
          await db.insert(slackInstallations).values({
            id: installationId,
            workspaceId: w.workspaceId,
            appId: `A0OTHER${counter}`,
            teamId: another === "Slack team" ? "T0OTHER" : w.teamId,
          });
          const channelId = another === "channel" ? "C0OTHER" : CHANNEL;
          await db.execute(sql`
            INSERT INTO channel_introductions (installation_id, channel_id,
              workspace_id, agent_id, state, queued_at, attempt, turn_id,
              conversation_id, topic_id, drafts, posted_ts)
            SELECT ${installationId}::uuid, ${channelId}, workspace_id,
              ${agentId}::uuid, state, queued_at, attempt, ${randomUUID()}::uuid,
              conversation_id, topic_id, drafts, posted_ts
            FROM channel_introductions
            WHERE installation_id = ${w.installationId}::uuid`);
          await removeAllRecords(db, placed.conversationId);
          expect((await w.row())?.drafts).toEqual([]);
          const [left] = rowsOf<{ drafts: unknown }>(
            await db.execute(sql`
              SELECT drafts FROM channel_introductions
              WHERE installation_id = ${installationId}::uuid`),
          );
          expect(left?.drafts).toHaveLength(2);
        },
      );

      test.each(["was made", "has a turn made"])(
        "done again for an older time, it leaves one that %s since",
        async (since) => {
          const w = await world();
          const placed =
            since === "was made"
              ? await store().placeAtomic(await w.due())
              : (await placedPost(w)).placed;
          if (placed === null) throw new Error("not placed");
          if (since === "has a turn made") {
            await db.execute(sql`
              UPDATE channel_introductions
              SET created_at = now() - interval '2 hours'
              WHERE installation_id = ${w.installationId}::uuid`);
          }
          const read = async () => ({
            row: await w.row(),
            outbox: await outboxOf(w.installationId),
          });
          const before = await read();
          await removeConversationRecords(db, {
            conversationId: placed.conversationId,
            upTo: new Date(Date.now() - 3_600_000).toISOString(),
          });
          expect(await read()).toEqual(before);
        },
      );
    });

    test("a notice that went first leaves the post as it was", async () => {
      const w = await world();
      await published(w);
      const [target] = await notices().due(10, null);
      if (target === undefined) throw new Error("not owed");
      expect(
        await notices().enqueueAtomic({
          workspaceId: w.workspaceId,
          agentId: w.agentId,
          appId: target.appId,
          installationId: w.installationId,
          kind: "publish_notice",
          channelId: CHANNEL,
          threadTs: "",
          surfaceUserId: null,
          sessionId: null,
          sessionLinkId: null,
          body: { tells: "published.team" as const, text: "published" },
          dedupeKey: publishNoticeKey(w.agentId),
        }),
      ).toBe("enqueued");
      await posted(w);
      expect((await publishOf(w.installationId))?.publish).toBeNull();
      expect(await carrier(w)).toBeNull();
    });

    test("a post to a channel that is not the team's carries nothing, and the notice stays owed", async () => {
      const w = await world();
      await published(w, "C0ELSEWHERE");
      await posted(w);
      expect((await publishOf(w.installationId))?.publish).toBeNull();
      expect(await isOwed(w)).toBe(true);
    });

    test("an agent that was never published has nothing to carry", async () => {
      const w = await world();
      await posted(w);
      expect((await publishOf(w.installationId))?.publish).toBeNull();
    });

    test("the notice's own enqueue yields to a post that carries it, until that post fails", async () => {
      const w = await world();
      await published(w);
      await posted(w);
      const [app] = await db
        .select({ id: slackApps.id })
        .from(slackApps)
        .where(eq(slackApps.agentId, w.agentId));
      const entry = {
        workspaceId: w.workspaceId,
        agentId: w.agentId,
        appId: app?.id ?? "",
        installationId: w.installationId,
        kind: "publish_notice" as const,
        channelId: CHANNEL,
        threadTs: "",
        surfaceUserId: null,
        sessionId: null,
        sessionLinkId: null,
        body: { tells: "published.team" as const, text: "published" },
        dedupeKey: publishNoticeKey(w.agentId),
      };
      expect(await notices().enqueueAtomic(entry)).toBe("carried");
      await db.execute(sql`
        UPDATE slack_outbox SET status = 'failed'
        WHERE installation_id = ${w.installationId}::uuid`);
      expect(await notices().enqueueAtomic(entry)).toBe("enqueued");
      expect(await notices().enqueueAtomic(entry)).toBe("duplicate");
    });
  });

  test("an introduction closed with nothing to say leaves the notice to go on its own", async () => {
    const w = await world();
    const { placed, turn } = await woken(w);
    expect(
      (await decided(turn.turnId, placed.topicId, "no_reply")).outcome,
    ).toBe("recorded");
    expect(await unnoticed(w, "on")).toBe(false);
    expect(await store().close(await w.due(), "silent")).toBe(true);
    expect(await unnoticed(w, "on")).toBe(true);
    expect(await outboxOf(w.installationId)).toEqual([]);
  });

  test("a channel of an agent that does not speak first is owed no notice that it reads every message", async () => {
    const w = await world();
    expect(await unnoticed(w, "record")).toBe(true);
    await db
      .update(agents)
      .set({ proactiveEnabled: false })
      .where(eq(agents.id, w.agentId));
    expect(await unnoticed(w, "record")).toBe(false);
  });

  test("a post the outbox gave up expires the introduction", async () => {
    const w = await world();
    const { placed, turn } = await woken(w);
    await decided(turn.turnId, placed.topicId, "introduce");
    await store().postAtomic(await w.due());
    await db.execute(sql`
      UPDATE slack_outbox SET status = 'failed'
      WHERE installation_id = ${w.installationId}::uuid`);
    expect(await store().placedAtomic(await w.due())).toBe("expired");
    expect(await w.row()).toMatchObject({ state: "expired" });
  });

  test("a row moved since it was read is not closed or requeued", async () => {
    const w = await world();
    const stale = await w.due();
    await woken(w);
    expect(await store().close(stale, "expired")).toBe(false);
    expect(await store().requeue(stale)).toBe(false);
    expect(await w.row()).toMatchObject({ state: "turn_queued" });
  });
});
