import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { slackThreadNoticeEntry } from "@werft-ai/chat-slack";
import { scopesForRole } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresConversationAccess,
  createPostgresDecisionLog,
  createPostgresSlackSourceMarkStore,
  createPostgresSpokeFirstStore,
  memberships,
  users,
  workspaces,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import {
  callerFor,
  createAuthorizationPolicy,
  createSpokeFirstService,
  type SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";

const TEAM = "T0FIRST";
const PUBLIC = "C0PUBLIC";
const PRIVATE = "G0PRIVATE";
const DAY_MIN = 24 * 60;

describe("how often an agent spoke first, over the real policy", () => {
  let pool: PGlite;
  let db: schema.Database;
  let service: ReturnType<typeof createSpokeFirstService>;
  let teamId: string;
  // Each test's own agent, in both channels.
  let agentId: string;
  let installationId: string;
  let slackAppId: string;
  const workspaceId = crypto.randomUUID();
  // In the private channel and out of it, both of the agent's team.
  const ids = {
    inside: crypto.randomUUID(),
    outside: crypto.randomUUID(),
    otherTeam: crypto.randomUUID(),
  };
  const inChannel = new Set<string>([ids.inside]);

  const caller = (who: keyof typeof ids) =>
    callerFor(
      {
        kind: "user",
        id: ids[who],
        workspace_id: workspaceId,
        role: "member",
        scopes: [...scopesForRole("member")],
      },
      { kind: "web" },
      crypto.randomUUID(),
    );

  const counts = async (who: keyof typeof ids = "inside") =>
    (await service.getAgentSpokeFirst(caller(who), agentId)).counts;

  /** A Slack ts so many minutes ago; each one its own. */
  let made = 0;
  const minutesAgo = (minutes: number) => {
    made += 1;
    return `${Math.floor(Date.now() / 1000) - minutes * 60}.${String(made).padStart(6, "0")}`;
  };

  async function sent(row: {
    kind: string;
    key?: string;
    channel?: string;
    thread?: string;
    ts?: string;
    body?: object;
    turnId?: string;
    status?: string;
  }) {
    const ts = row.ts ?? minutesAgo(60);
    await pool.query(
      `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
        installation_id, kind, channel_id, thread_ts, body, dedupe_key, status,
        slack_ts, conversation_turn_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        crypto.randomUUID(),
        workspaceId,
        agentId,
        slackAppId,
        installationId,
        row.kind,
        row.channel ?? PUBLIC,
        row.thread ?? "",
        row.body ?? { text: "words" },
        row.key ?? crypto.randomUUID(),
        row.status ?? "sent",
        ts,
        row.turnId ?? null,
      ],
    );
    return ts;
  }

  const conversations = new Map<string, string>();

  /** What it posted under a message of the channel it judged unasked. */
  async function unasked(
    at: {
      channel?: string;
      thread?: string;
      minutes?: number;
      kind?: "conversation_reply" | "task_proposal" | "routine_proposal";
      grade?: "buffer_m1" | "m1_engaged";
      status?: string;
    } = {},
  ) {
    const {
      channel = PUBLIC,
      minutes = 60,
      kind = "conversation_reply",
      grade = "buffer_m1",
    } = at;
    const thread = at.thread ?? minutesAgo(minutes + 1);
    const turnId = crypto.randomUUID();
    const rule = grade === "buffer_m1" ? [null, null] : ["none", "stray_reply"];
    await pool.query(
      `INSERT INTO conversation_judgments (id, workspace_id, agent_id,
        conversation_id, grade, slack_team_id, slack_channel_id, refs,
        prompt_version, outcome, decision, reason, judged_at, target_ts,
        turn_id, rule_decision, rule_reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1, 'judged', 'speak',
        'needs_agent', now() - $9 * interval '1 minute', $10, $11, $12, $13)`,
      [
        crypto.randomUUID(),
        workspaceId,
        agentId,
        conversations.get(`${agentId}:${channel}`),
        grade,
        TEAM,
        channel,
        [thread],
        minutes,
        thread,
        turnId,
        ...rule,
      ],
    );
    const ts = await sent({
      kind,
      key: `${kind}:${turnId}`,
      channel,
      thread,
      ts: minutesAgo(minutes),
      turnId,
      ...(at.status === undefined ? {} : { status: at.status }),
    });
    return { thread, ts };
  }

  /** Something Slack sent of the thread, now unless told. */
  const heard = async (
    thread: string,
    row: {
      type?: string;
      bot?: boolean;
      author?: string | null;
      minutes?: number;
    } = {},
  ) => {
    const ts = minutesAgo(row.minutes ?? 0);
    await pool.query(
      `INSERT INTO slack_inbound_events (id, workspace_id, agent_id,
        slack_app_id, team_id, app_id, event_id, event_type, status,
        conversation_key, from_bot, author_user_id, received_at, payload)
       VALUES ($1, $2, $3, $4, $5, 'A0FIRST', $6, $7, 'processed', $8, $9, $10,
        now() - $11 * interval '1 minute', $12)`,
      [
        crypto.randomUUID(),
        workspaceId,
        agentId,
        slackAppId,
        TEAM,
        crypto.randomUUID(),
        row.type ?? "message",
        `${slackAppId}:${PUBLIC}:${thread}`,
        row.bot ?? false,
        row.author === undefined ? "U0PERSON" : row.author,
        row.minutes ?? 0,
        { event: { channel: PUBLIC, ts, thread_ts: thread } },
      ],
    );
    return ts;
  };

  const muted = (thread: string, message: "muteOn" | "muteOff" = "muteOn") => {
    const { kind, body } = slackThreadNoticeEntry(
      {
        workspaceId,
        agentId,
        slackAppId,
        installationId,
        channelId: PUBLIC,
        threadTs: thread,
        notice: { message },
        onceKey: crypto.randomUUID(),
      } as Parameters<typeof slackThreadNoticeEntry>[0],
      "en",
    );
    return sent({ kind, body, thread, ts: minutesAgo(1) });
  };

  /** A look-around's proposal, with its card's own post unless in a list. */
  async function lookAround(runId: string, thread = "", minutes = 60) {
    const id = crypto.randomUUID();
    await pool.query(
      `INSERT INTO task_proposals (id, workspace_id, agent_id, source_kind,
        routine_run_id, target_key, draft, state, opened_at, expires_at)
       VALUES ($1, $2, $3, 'look_around', $4, $5, '{}', 'open',
        now() - $6 * interval '1 minute', now() + interval '1 day')`,
      [id, workspaceId, agentId, runId, `issue:${id}`, minutes],
    );
    return sent({
      kind: "look_around_proposal",
      key: `look_around_proposal:${id}`,
      thread,
      ts: minutesAgo(thread === "" ? minutes : minutes - 1),
    });
  }

  beforeAll(async () => {
    pool = await migratedPGlite();
    db = drizzle(pool, { schema: tables }) as unknown as schema.Database;
    const membership = async (question: { userId: string }) =>
      inChannel.has(question.userId)
        ? ("member" as const)
        : ("not_member" as const);
    const channelMembers = {
      isMember: async (question: { userId: string }) =>
        inChannel.has(question.userId),
      membership,
      cachedMembership: membership,
      answerMembership: membership,
    };
    service = createSpokeFirstService({
      authorization: createAuthorizationPolicy({
        identity: createDatabaseIdentityReader(db),
        agents: createDatabaseAgentAuthority(db),
        decisions: createPostgresDecisionLog(db),
        channelMembers,
        conversations: createPostgresConversationAccess(db, {
          members: { subject: async () => null },
          channelMembers,
        }),
      }),
      store: createPostgresSpokeFirstStore(db),
    });
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: "first", name: "First" });
    teamId = await fixtureTeam(db, workspaceId);
    for (const [who, id] of Object.entries(ids)) {
      await db
        .insert(users)
        .values({ id, email: `${id}@example.com`, displayName: who });
      await db
        .insert(memberships)
        .values({ workspaceId, userId: id, role: "member" });
      if (who === "otherTeam") continue;
      await db.insert(schema.memberTeamMembers).values({
        id: crypto.randomUUID(),
        workspaceId,
        teamId,
        userId: id,
        role: "member",
      });
    }
  }, 120_000);

  afterAll(async () => {
    await pool?.close();
  });

  beforeEach(async () => {
    agentId = crypto.randomUUID();
    installationId = crypto.randomUUID();
    slackAppId = crypto.randomUUID();
    await pool.exec("SET session_replication_role = origin");
    await fixtureAgent(db, {
      id: agentId,
      workspaceId,
      managingTeamId: teamId,
      slug: `a-${agentId.slice(0, 8)}`,
      name: "Speaker",
    });
    // The rows of what was said only; their foreign keys are not under test.
    await pool.exec("SET session_replication_role = replica");
    await pool.query(
      "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, $3, $4)",
      [installationId, workspaceId, `A${agentId.slice(0, 8)}`, TEAM],
    );
    for (const [channel, kind] of [
      [PUBLIC, "public_channel"],
      [PRIVATE, "private_channel"],
    ] as const) {
      await pool.query(
        `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
          installation_id, external_surface_id, surface_kind, mode, listen,
          ceiling_actions, ceiling_disclosure, status, membership)
         VALUES ($1, $2, $3, 'slack', $4, $5, $6, 'on', 'free', '{}', 'full',
          'ready', 'joined')`,
        [
          crypto.randomUUID(),
          workspaceId,
          agentId,
          installationId,
          channel,
          kind,
        ],
      );
      const conversationId = crypto.randomUUID();
      conversations.set(`${agentId}:${channel}`, conversationId);
      await pool.query(
        `INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id)
         VALUES ($1, $2, $3, 'channel', $4, $5)`,
        [conversationId, workspaceId, agentId, TEAM, channel],
      );
    }
  });

  test("an agent that never spoke first has three zeros", async () => {
    expect(await counts()).toEqual({ spoke_first: 0, answered: 0, quieted: 0 });
  });

  test("answers and proposals no one called for are counted, a called one's and Werft's are not", async () => {
    await unasked();
    await unasked({ kind: "task_proposal" });
    await unasked({ kind: "routine_proposal" });
    // A look-around's list of two is one post, its cards under it none.
    const run = crypto.randomUUID();
    const list = await sent({
      kind: "look_around_post",
      key: `look_around_post:${run}`,
      ts: minutesAgo(61),
    });
    await lookAround(run, list);
    await lookAround(run, list);
    await lookAround(crypto.randomUUID());
    expect((await counts())?.spoke_first).toBe(5);

    await unasked({ grade: "m1_engaged" });
    await unasked({ status: "failed" });
    await sent({ kind: "reply" });
    await sent({
      kind: "look_around_post",
      key: `look_around_unread:${crypto.randomUUID()}`,
      body: { text: "words", look: "notice", tells: "look_around.unread" },
    });
    expect((await counts())?.spoke_first).toBe(5);
  });

  test("only the last 30 days are counted", async () => {
    await unasked({ minutes: 29 * DAY_MIN });
    await lookAround(crypto.randomUUID(), "", 29 * DAY_MIN);
    await unasked({ minutes: 31 * DAY_MIN });
    await lookAround(crypto.randomUUID(), "", 31 * DAY_MIN);
    expect((await counts())?.spoke_first).toBe(2);
  });

  test("a word more in a thread it was talking in is not speaking first", async () => {
    const thread = minutesAgo(90);
    await sent({
      kind: "conversation_reply",
      thread,
      ts: minutesAgo(80),
      turnId: crypto.randomUUID(),
    });
    await unasked({ thread });
    expect((await counts())?.spoke_first).toBe(0);

    // Werft's own line in a thread is not the agent talking.
    const noticed = minutesAgo(90);
    await sent({
      kind: "failure_notice",
      thread: noticed,
      ts: minutesAgo(80),
    });
    await unasked({ thread: noticed });
    expect((await counts())?.spoke_first).toBe(1);
  });

  test("a post a person wrote under later is answered once, however often", async () => {
    const { thread } = await unasked();
    await heard(thread, { type: "reaction_added" });
    await heard(thread, { bot: true });
    await heard(thread, { author: null });
    await heard(thread, { minutes: 90 });
    expect((await counts())?.answered).toBe(0);
    await heard(thread);
    await heard(thread, { type: "app_mention" });
    await unasked();
    expect(await counts()).toEqual({ spoke_first: 2, answered: 1, quieted: 0 });
  });

  test("a thread muted and a channel set to answer only when called are quieted", async () => {
    const { thread } = await unasked();
    await muted(thread, "muteOff");
    expect((await counts())?.quieted).toBe(0);
    await muted(thread);
    await muted(minutesAgo(90));
    expect((await counts())?.quieted).toBe(1);

    const listen = (value: string, changed: number | null) =>
      pool.query(
        `UPDATE surface_bindings SET listen = $1,
           listen_changed_at = now() - $2::int * interval '1 minute',
           listen_changed_by = CASE WHEN $2::int IS NULL THEN NULL ELSE $3::uuid END,
           listen_changed_via = CASE WHEN $2::int IS NULL THEN NULL ELSE 'web' END
         WHERE agent_id = $4 AND external_surface_id = $5`,
        [value, changed, ids.inside, agentId, PUBLIC],
      );
    // So from the start, or before it spoke, or set back since.
    await listen("mention", null);
    expect((await counts())?.quieted).toBe(1);
    await listen("mention", 120);
    expect((await counts())?.quieted).toBe(1);
    await listen("free", 1);
    expect((await counts())?.quieted).toBe(1);
    await listen("mention", 1);
    expect((await counts())?.quieted).toBe(2);
  });

  test("a post deleted or hidden is in none of the three; a deleted reply still counts", async () => {
    const answeredAndMuted = async () => {
      const post = await unasked();
      const reply = await heard(post.thread);
      await muted(post.thread);
      return { ...post, reply };
    };
    const gone = await answeredAndMuted();
    const hidden = await answeredAndMuted();
    const kept = await answeredAndMuted();
    expect(await counts()).toEqual({ spoke_first: 3, answered: 3, quieted: 3 });

    const deleted = (ts: string) =>
      createPostgresSlackSourceMarkStore(db).markDeleted({
        workspaceId,
        teamId: TEAM,
        channelId: PUBLIC,
        ts,
        at: new Date(),
      });
    await deleted(kept.reply);
    expect(await counts()).toEqual({ spoke_first: 3, answered: 3, quieted: 3 });
    await deleted(gone.ts);
    expect(await counts()).toEqual({ spoke_first: 2, answered: 2, quieted: 2 });

    await pool.query(
      `INSERT INTO hidden_conversations (id, workspace_id, session_id,
        slack_team_id, slack_channel_id, slack_thread_ts, state, reason,
        hidden_by_user_id, hider_saw, hidden_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'hidden', 'other', $7, true, now())`,
      [
        crypto.randomUUID(),
        workspaceId,
        crypto.randomUUID(),
        TEAM,
        PUBLIC,
        hidden.thread,
        ids.inside,
      ],
    );
    expect(await counts()).toEqual({ spoke_first: 1, answered: 1, quieted: 1 });
  });

  test("a private channel is counted for who is in it, and not told of to the rest", async () => {
    await unasked();
    await unasked({ channel: PRIVATE });
    await pool.query(
      `UPDATE surface_bindings SET listen = 'mention', listen_changed_at = now(),
        listen_changed_by = $1, listen_changed_via = 'web'
       WHERE agent_id = $2 AND external_surface_id = $3`,
      [ids.inside, agentId, PRIVATE],
    );
    expect(await counts("inside")).toEqual({
      spoke_first: 2,
      answered: 0,
      quieted: 1,
    });
    expect(await counts("outside")).toEqual({
      spoke_first: 1,
      answered: 0,
      quieted: 0,
    });

    // Out of the public one, whoever is not in the other sees no channel.
    await pool.query(
      "UPDATE surface_bindings SET status = 'revoked', revoked_at = now() WHERE agent_id = $1 AND external_surface_id = $2",
      [agentId, PUBLIC],
    );
    expect(await counts("outside")).toBeNull();
    expect((await counts("inside"))?.spoke_first).toBe(2);
  });

  test("an agent in no channel has no counts", async () => {
    await pool.query(
      "UPDATE surface_bindings SET membership = 'awaiting_invite' WHERE agent_id = $1",
      [agentId],
    );
    expect(await counts()).toBeNull();
  });

  test("a member outside the agent's teams is refused", async () => {
    const refused = await counts("otherTeam").catch((error: unknown) => error);
    expect((refused as SessionServiceError).code).toBe("NOT_FOUND");
  });
});
