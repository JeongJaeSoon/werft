import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationId,
  type ConversationTopicId,
  type ConversationTurnId,
  conversationInputIdSchema,
  parseSessionId,
  type TaskProposalId,
  type UserId,
} from "@werft-ai/contracts";
import {
  type OpenTaskWork,
  type RecordedTaskProposal,
  type StoredSourceSet,
  type TaskProposalOpenInput,
  taskProposalSkip,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { deleteConversationRecords } from "../surface/conversation-records.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { createPostgresConversationStore } from "./conversation-store.ts";
import {
  createPostgresTaskProposalStore,
  openIntroductionProposals,
  withdrawForThreadWork,
} from "./task-proposals.ts";

const TEAM = "T0PROPOSE";
const CHANNEL = "C0PROPOSE";
const THREAD = "1700000000.000100";
const DAY_MS = 24 * 60 * 60 * 1000;
const draft = {
  goal: "fix the flaky test",
  doneWhen: "CI green",
  repository: null,
};

describe("task proposals", () => {
  let client: PGlite;
  let db: Database;
  let workspaceId: string;
  let agentId: string;
  let conversationId: ConversationId;
  let topicId: ConversationTopicId;
  const store = () => createPostgresTaskProposalStore(db);

  const newTopic = async (threadTs: string) =>
    (
      await createPostgresConversationStore(db).findOrCreateThreadTopic(
        conversationId,
        { teamId: TEAM, channelId: CHANNEL, threadTs },
      )
    ).id;

  /** A running turn of the topic, the agent's own unless `requester` says. */
  async function turn(
    options: {
      topic?: ConversationTopicId;
      requester?: "agent" | "slack_user";
      sources?: StoredSourceSet;
    } = {},
  ): Promise<ConversationTurnId> {
    const id = randomUUID() as ConversationTurnId;
    await client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id,
         conversation_id, topic_id, origin, state, requester_kind, requester_id,
         sources)
       VALUES ($1, $2, $3, $4, $5, 'm2', 'running', $6, $7, $8::jsonb)`,
      [
        id,
        workspaceId,
        agentId,
        conversationId,
        options.topic ?? topicId,
        options.requester ?? "agent",
        options.requester === "slack_user" ? "U0ASKER" : agentId,
        options.sources === undefined ? null : JSON.stringify(options.sources),
      ],
    );
    return id;
  }

  const slackKey = (ts: string, channel = CHANNEL) => ({
    team_id: TEAM,
    channel_id: channel,
    ts,
  });

  const sourceRefs = async (proposalId: TaskProposalId) =>
    (
      await client.query<{ team_id: string; channel_id: string; ts: string }>(
        "SELECT team_id, channel_id, ts FROM task_proposal_sources WHERE proposal_id = $1 ORDER BY channel_id, ts",
        [proposalId],
      )
    ).rows;

  const openInput = (
    turnId: ConversationTurnId,
    overrides: Partial<TaskProposalOpenInput> = {},
  ): TaskProposalOpenInput => ({
    proposalId: randomUUID() as TaskProposalId,
    workspaceId,
    agentId,
    conversationId,
    topicId,
    turnId,
    sourceTs: "1700000000.000200",
    draft,
    openForMs: DAY_MS,
    skip: () => null,
    ...overrides,
  });

  async function opened(
    overrides: Partial<TaskProposalOpenInput> = {},
  ): Promise<TaskProposalId> {
    const input = openInput(overrides.turnId ?? (await turn()), overrides);
    const result = await store().openAtomic(input);
    if (result.outcome !== "opened") throw new Error(result.outcome);
    return input.proposalId;
  }

  const proposalRows = async () =>
    (
      await client.query<{ id: string; state: string }>(
        "SELECT id, state FROM task_proposals ORDER BY opened_at, id",
      )
    ).rows;

  const pastExpiry = (id: TaskProposalId) =>
    client.query(
      "UPDATE task_proposals SET opened_at = now() - interval '2 days', expires_at = now() - interval '1 day' WHERE id = $1",
      [id],
    );

  async function newUser(): Promise<UserId> {
    const id = randomUUID();
    await client.query(
      "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'person')",
      [id, `${id}@example.invalid`],
    );
    return id as UserId;
  }

  beforeEach(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    workspaceId = randomUUID();
    agentId = randomUUID();
    await client.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'acme', 'acme')",
      [workspaceId],
    );
    const adminId = randomUUID();
    await client.query(
      "INSERT INTO users (id, email, display_name) VALUES ($1, 'admin@example.invalid', 'admin')",
      [adminId],
    );
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'admin')",
      [workspaceId, adminId],
    );
    const team = await fixtureTeam(db, workspaceId);
    await client.query(
      withAdminTeam(
        "INSERT INTO agents (id, workspace_id, managing_team_id, slug, name, status) VALUES ($1, $2, $3, 'agent', 'agent', 'active')",
      ),
      [agentId, workspaceId, team],
    );
    conversationId = (
      await createPostgresConversationStore(db).findOrCreateConversation({
        kind: "channel",
        workspaceId,
        agentId,
        teamId: TEAM,
        channelId: CHANNEL,
      })
    ).id;
    topicId = await newTopic(THREAD);
  }, 60_000);

  afterEach(async () => {
    await client.close();
  });

  test("a proposal opens open, expiring its open time plus the time given later, and engages its source as proactive", async () => {
    const turnId = await turn();
    const result = await store().openAtomic(
      openInput(turnId, { openForMs: 90_000 }),
    );
    if (result.outcome !== "opened") throw new Error(result.outcome);
    expect(result.expiresAt.getTime() - result.openedAt.getTime()).toBe(90_000);
    expect(await proposalRows()).toEqual([
      { id: expect.any(String), state: "open" },
    ]);
    const engaged = await client.query(
      "SELECT team_id, channel_id, ts, kind, conversation_turn_id FROM conversation_engagements",
    );
    expect(engaged.rows).toEqual([
      {
        team_id: TEAM,
        channel_id: CHANNEL,
        ts: "1700000000.000200",
        kind: "proactive",
        conversation_turn_id: turnId,
      },
    ]);
  });

  test("a proposal keeps as refs its message and its turn's Slack sources, once each, and no input or text", async () => {
    const turnId = await turn({
      sources: {
        direct: [
          slackKey("1700000000.000200"),
          slackKey("1700000000.000210"),
          { input_id: conversationInputIdSchema.parse(randomUUID()) },
        ],
        inherited: [
          slackKey("1700000000.000050", "C0EARLIER"),
          slackKey("1700000000.000210"),
        ],
      },
    });
    const id = await opened({ turnId });
    expect(await sourceRefs(id)).toEqual([
      slackKey("1700000000.000050", "C0EARLIER"),
      slackKey("1700000000.000200"),
      slackKey("1700000000.000210"),
    ]);
    const row = await client.query(
      "SELECT sources_overflow FROM task_proposals WHERE id = $1",
      [id],
    );
    expect(row.rows).toEqual([{ sources_overflow: false }]);
  });

  test("a turn with no sources gives its message alone; one whose sources overflowed says so", async () => {
    const bare = await opened({ sourceTs: "1700000000.000300" });
    expect(await sourceRefs(bare)).toEqual([slackKey("1700000000.000300")]);
    const full = await opened({
      sourceTs: "1700000000.000301",
      turnId: await turn({
        sources: {
          direct: [slackKey("1700000000.000302")],
          inherited: [],
          overflow: true,
        },
      }),
    });
    expect(await sourceRefs(full)).toEqual([
      slackKey("1700000000.000301"),
      slackKey("1700000000.000302"),
    ]);
    const row = await client.query(
      "SELECT sources_overflow FROM task_proposals WHERE id = $1",
      [full],
    );
    expect(row.rows).toEqual([{ sources_overflow: true }]);
  });

  test("a message engaged already keeps its engagement, and the proposal still opens", async () => {
    const earlier = await turn();
    await client.query(
      `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
         channel_id, ts, kind, conversation_turn_id)
       VALUES ($1, $2, $3, $4, '1700000000.000200', 'mention', $5)`,
      [workspaceId, agentId, TEAM, CHANNEL, earlier],
    );
    await opened();
    const engaged = await client.query(
      "SELECT kind, conversation_turn_id FROM conversation_engagements",
    );
    expect(engaged.rows).toEqual([
      { kind: "mention", conversation_turn_id: earlier },
    ]);
  });

  test("a turn proposes once: its second proposal is a duplicate and writes nothing", async () => {
    const turnId = await turn();
    await opened({ turnId });
    expect(await store().openAtomic(openInput(turnId))).toEqual({
      outcome: "duplicate",
    });
    expect(await proposalRows()).toHaveLength(1);
  });

  test("a person's turn, a turn of another topic, or another agent's place is unknown", async () => {
    const asked = await turn({ requester: "slack_user" });
    expect(await store().openAtomic(openInput(asked))).toEqual({
      outcome: "unknown_turn",
    });
    const elsewhere = await turn({
      topic: await newTopic("1700000000.000900"),
    });
    expect(await store().openAtomic(openInput(elsewhere))).toEqual({
      outcome: "unknown_turn",
    });
    const own = await turn();
    expect(
      await store().openAtomic(openInput(own, { agentId: randomUUID() })),
    ).toEqual({ outcome: "unknown_turn" });
    expect(await proposalRows()).toEqual([]);
  });

  test("skip reads the thread's proposals with the database's now, and its reason opens nothing", async () => {
    const first = await opened({ sourceTs: "1700000000.000200" });
    await opened({
      sourceTs: "1700000000.000500",
      topicId: await newTopic("1700000000.000800"),
      turnId: await turn({ topic: await newTopic("1700000000.000800") }),
    });
    let seen:
      | { now: number; proposals: readonly RecordedTaskProposal[] }
      | undefined;
    const before = Date.now();
    const result = await store().openAtomic(
      openInput(await turn(), {
        sourceTs: "1700000000.000300",
        skip: (thread) => {
          seen = thread;
          return "open_proposal";
        },
      }),
    );
    expect(result).toEqual({ outcome: "skipped", reason: "open_proposal" });
    // The other thread's proposal is not this thread's.
    expect(seen?.proposals).toEqual([
      {
        thread: { channelId: CHANNEL, threadTs: THREAD },
        sourceTs: "1700000000.000200",
        state: "open",
        openedAt: expect.any(Number),
        expiresAt: expect.any(Number),
      },
    ]);
    const [recorded] = seen?.proposals ?? [];
    expect((recorded?.expiresAt ?? 0) - (recorded?.openedAt ?? 0)).toBe(DAY_MS);
    expect(seen?.now).toBeGreaterThanOrEqual(before - 60_000);
    const ids = (await proposalRows()).map((row) => row.id);
    expect(ids).toHaveLength(2);
    expect(ids).toContain(first);
  });

  test("with the rule itself: an open proposal in the thread stops a second, one past its expiry lets a new signal through", async () => {
    const rule =
      (signalAt: () => number) =>
      (thread: Parameters<TaskProposalOpenInput["skip"]>[0]) =>
        taskProposalSkip({
          thread: { channelId: CHANNEL, threadTs: THREAD },
          signalAt: signalAt(),
          now: thread.now,
          proposals: thread.proposals,
          openWork: thread.openWork,
        });
    const first = await opened({ skip: rule(() => Date.now()) });
    expect(
      await store().openAtomic(
        openInput(await turn(), { skip: rule(() => Date.now()) }),
      ),
    ).toEqual({ outcome: "skipped", reason: "open_proposal" });

    await pastExpiry(first);
    expect(
      await store().openAtomic(
        openInput(await turn(), { skip: rule(() => Date.now() - 3 * DAY_MS) }),
      ),
    ).toEqual({ outcome: "skipped", reason: "expired_without_new_signal" });
    const next = await store().openAtomic(
      openInput(await turn(), { skip: rule(() => Date.now()) }),
    );
    expect(next.outcome).toBe("opened");
  });

  test("open work linked to the thread reaches skip, with when it was linked", async () => {
    await client.exec("SET session_replication_role = replica");
    const installationId = randomUUID();
    const bindingId = randomUUID();
    await client.query(
      "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0PROPOSE', $3)",
      [installationId, workspaceId, TEAM],
    );
    await client.query(
      `INSERT INTO slack_apps (id, workspace_id, kind, state, redirect_url,
         app_id, client_id, agent_id)
       VALUES ($1, $2, 'agent', 'created', 'https://console.example/slack',
         'A0PROPOSE', 'client', $3)`,
      [randomUUID(), workspaceId, agentId],
    );
    const { sessionId, ownerId } = await newPartitionedSession(db, "work");
    await client.query(
      "UPDATE sessions SET admission_state = 'active' WHERE id = $1",
      [sessionId],
    );
    const linkedAt = "2026-12-01T00:00:00.000Z";
    await client.query(
      `INSERT INTO session_links (id, workspace_id, owner_id, session_id,
         installation_id, surface_binding_id, surface_ref, channel_id,
         thread_id, opened_by_ts, agent_id, release_id, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, $10, 'rel', $11)`,
      [
        randomUUID(),
        workspaceId,
        ownerId,
        sessionId,
        installationId,
        bindingId,
        `${CHANNEL}:${THREAD}`,
        CHANNEL,
        THREAD,
        agentId,
        linkedAt,
      ],
    );
    await client.exec("SET session_replication_role = origin");
    let work: readonly OpenTaskWork[] | undefined;
    const result = await store().openAtomic(
      openInput(await turn(), {
        skip: (thread) => {
          work = thread.openWork;
          return "open_work";
        },
      }),
    );
    expect(result).toEqual({ outcome: "skipped", reason: "open_work" });
    expect(work).toEqual([
      {
        thread: { channelId: CHANNEL, threadTs: THREAD },
        startedAt: Date.parse(linkedAt),
      },
    ]);

    // Closing work is no open work.
    await client.query(
      "UPDATE sessions SET admission_state = 'closing' WHERE id = $1",
      [sessionId],
    );
    await store().openAtomic(
      openInput(await turn(), {
        skip: (thread) => {
          work = thread.openWork;
          return null;
        },
      }),
    );
    expect(work).toEqual([]);
  });

  test("start moves an open proposal to started once; the second press is already_started", async () => {
    const id = await opened();
    const starter = await newUser();
    const started = await store().startAtomic({
      proposalId: id,
      agentId,
      starter,
    });
    expect(started).toEqual({
      outcome: "started",
      proposalId: id,
      workspaceId,
      conversationId,
      topicId,
      turnId: expect.any(String),
      draft,
    });
    const again = await Promise.all([
      store().startAtomic({
        proposalId: id,
        agentId,
        starter: await newUser(),
      }),
      store().startAtomic({ proposalId: id, agentId, starter }),
    ]);
    expect(again).toEqual([
      { outcome: "already_started" },
      { outcome: "already_started" },
    ]);
    const row = await client.query(
      "SELECT state, started_by_user_id FROM task_proposals WHERE id = $1",
      [id],
    );
    expect(row.rows).toEqual([
      { state: "started", started_by_user_id: starter },
    ]);
  });

  test("two presses at once start it once", async () => {
    const id = await opened();
    const results = await Promise.all([
      store().startAtomic({
        proposalId: id,
        agentId,
        starter: await newUser(),
      }),
      store().startAtomic({
        proposalId: id,
        agentId,
        starter: await newUser(),
      }),
    ]);
    expect(results.map((r) => r.outcome).sort()).toEqual([
      "already_started",
      "started",
    ]);
  });

  test("a press at or past the expiry is expired; withdrawn, another agent's or unknown is unavailable", async () => {
    const starter = await newUser();
    const late = await opened();
    await pastExpiry(late);
    expect(
      await store().startAtomic({ proposalId: late, agentId, starter }),
    ).toEqual({ outcome: "expired" });
    await store().expireDue({ limit: 10, dryRun: false });
    expect(
      await store().startAtomic({ proposalId: late, agentId, starter }),
    ).toEqual({ outcome: "expired" });

    const gone = await opened({ sourceTs: "1700000000.000400" });
    await store().withdrawOfSource({
      workspaceId,
      teamId: TEAM,
      channelId: CHANNEL,
      ts: "1700000000.000400",
    });
    expect(
      await store().startAtomic({ proposalId: gone, agentId, starter }),
    ).toEqual({ outcome: "unavailable" });

    const open = await opened({ sourceTs: "1700000000.000600" });
    expect(
      await store().startAtomic({
        proposalId: open,
        agentId: randomUUID(),
        starter,
      }),
    ).toEqual({ outcome: "unavailable" });
    expect(
      await store().startAtomic({
        proposalId: randomUUID() as TaskProposalId,
        agentId,
        starter,
      }),
    ).toEqual({ outcome: "unavailable" });
    expect(
      (
        await client.query("SELECT state FROM task_proposals WHERE id = $1", [
          open,
        ])
      ).rows,
    ).toEqual([{ state: "open" }]);
  });

  test("expireDue closes open proposals at or past their expiry alone, the earliest first, as many as asked", async () => {
    const a = await opened({ sourceTs: "1700000000.000201" });
    const b = await opened({ sourceTs: "1700000000.000202" });
    const fresh = await opened({ sourceTs: "1700000000.000203" });
    const started = await opened({ sourceTs: "1700000000.000204" });
    await store().startAtomic({
      proposalId: started,
      agentId,
      starter: await newUser(),
    });
    await client.query(
      "UPDATE task_proposals SET opened_at = now() - interval '3 days', expires_at = now() - interval '2 days' WHERE id = $1",
      [a],
    );
    await pastExpiry(b);
    // At its expiry exactly, it is expired.
    await client.query(
      "UPDATE task_proposals SET opened_at = now() - interval '1 day', expires_at = now() WHERE id = $1",
      [started],
    );

    const states = async () =>
      Object.fromEntries(
        (
          await client.query<{ id: string; state: string }>(
            "SELECT id, state FROM task_proposals",
          )
        ).rows.map((row) => [row.id, row.state]),
      );
    const before = await states();
    const dry = await store().expireDue({ limit: 10, dryRun: true });
    expect(dry.expired.map((p) => p.proposalId)).toEqual([a, b]);
    expect(await states()).toEqual(before);

    const first = await store().expireDue({ limit: 1, dryRun: false });
    expect(first.expired.map((p) => p.proposalId)).toEqual([a]);
    const rest = await store().expireDue({ limit: 10, dryRun: false });
    expect(rest.expired.map((p) => p.proposalId)).toEqual([b]);
    expect(rest.expired[0]).toEqual({
      proposalId: b,
      workspaceId,
      agentId,
      topicId,
      turnId: expect.any(String),
      routineRunId: null,
    });
    expect(await states()).toEqual({
      [a]: "expired",
      [b]: "expired",
      [fresh]: "open",
      [started]: "started",
    });
  });

  test("expireDue lists many at once in expiry order, whatever order the rows were written in", async () => {
    const ids: TaskProposalId[] = [];
    for (let i = 0; i < 6; i += 1) {
      ids.push(await opened({ sourceTs: `1700000000.00080${i}` }));
    }
    // Written first, expiring last.
    for (const [i, id] of ids.entries()) {
      await client.query(
        "UPDATE task_proposals SET opened_at = now() - interval '30 days', expires_at = now() - make_interval(hours => $2) WHERE id = $1",
        [id, i + 1],
      );
    }
    const expired = await store().expireDue({ limit: 10, dryRun: false });
    expect(expired.expired.map((p) => p.proposalId)).toEqual(
      [...ids].reverse(),
    );
  });

  test("withdrawOfSource withdraws the open proposals with that message among their sources, in that channel alone", async () => {
    const hit = await opened({ sourceTs: "1700000000.000700" });
    const other = await opened({ sourceTs: "1700000000.000701" });
    const fromTurn = await opened({
      sourceTs: "1700000000.000703",
      turnId: await turn({
        sources: { direct: [slackKey("1700000000.000704")], inherited: [] },
      }),
    });
    expect(
      (
        await store().withdrawOfSource({
          workspaceId,
          teamId: TEAM,
          channelId: CHANNEL,
          ts: "1700000000.000704",
        })
      ).withdrawn.map((p) => p.proposalId),
    ).toEqual([fromTurn]);
    const started = await opened({ sourceTs: "1700000000.000702" });
    await store().startAtomic({
      proposalId: started,
      agentId,
      starter: await newUser(),
    });
    expect(
      await store().withdrawOfSource({
        workspaceId,
        teamId: TEAM,
        channelId: "C0ELSEWHERE",
        ts: "1700000000.000700",
      }),
    ).toEqual({ withdrawn: [] });
    const result = await store().withdrawOfSource({
      workspaceId,
      teamId: TEAM,
      channelId: CHANNEL,
      ts: "1700000000.000700",
    });
    expect(result.withdrawn.map((p) => p.proposalId)).toEqual([hit]);
    expect(
      await store().withdrawOfSource({
        workspaceId,
        teamId: TEAM,
        channelId: CHANNEL,
        ts: "1700000000.000702",
      }),
    ).toEqual({ withdrawn: [] });
    const states = await client.query<{ id: string; state: string }>(
      "SELECT id, state FROM task_proposals",
    );
    expect(
      Object.fromEntries(states.rows.map((row) => [row.id, row.state])),
    ).toEqual({
      [hit]: "withdrawn",
      [other]: "open",
      [started]: "started",
      [fromTurn]: "withdrawn",
    });
  });

  test("an admin's delete of the conversation's records takes its turns, their proposals and their source refs", async () => {
    const turnId = await turn({
      sources: { direct: [slackKey("1700000000.000210")], inherited: [] },
    });
    await opened({ turnId });
    const result = await deleteConversationRecords(db, {
      conversationId,
      by: "admin@example.invalid",
    });
    expect(result).toMatchObject({ outcome: "deleted", counts: { turns: 1 } });
    expect(await proposalRows()).toEqual([]);
    expect(
      (await client.query("SELECT 1 FROM task_proposal_sources")).rows,
    ).toEqual([]);
  });

  test("the table refuses a start with no starter, an end left open, or a state it does not know", async () => {
    const turnId = await turn();
    const id = await opened({ turnId });
    await expect(
      client.query(
        "UPDATE task_proposals SET state = 'started' WHERE id = $1",
        [id],
      ),
    ).rejects.toThrow(/task_proposals_shape_check/);
    await expect(
      client.query(
        "UPDATE task_proposals SET state = 'expired' WHERE id = $1",
        [id],
      ),
    ).rejects.toThrow(/task_proposals_shape_check/);
    await expect(
      client.query(
        "UPDATE task_proposals SET state = 'declined', ended_at = now() WHERE id = $1",
        [id],
      ),
    ).rejects.toThrow(/task_proposals_state_check/);
  });

  const reasonOf = async (id: TaskProposalId) =>
    (
      await client.query<{ state: string; withdrawn_reason: string | null }>(
        "SELECT state, withdrawn_reason FROM task_proposals WHERE id = $1",
        [id],
      )
    ).rows[0];

  test("a withdrawal says why: a source deleted, or work opened in the thread", async () => {
    const deleted = await opened({ sourceTs: "1700000000.000800" });
    await store().withdrawOfSource({
      workspaceId,
      teamId: TEAM,
      channelId: CHANNEL,
      ts: "1700000000.000800",
    });
    expect(await reasonOf(deleted)).toEqual({
      state: "withdrawn",
      withdrawn_reason: "source_deleted",
    });
    const taken = await opened();
    await withdrawForThreadWork(db, { agentId, topicId });
    expect(await reasonOf(taken)).toEqual({
      state: "withdrawn",
      withdrawn_reason: "thread_work",
    });
  });

  test("work opened in a thread withdraws the agent's open proposal there alone", async () => {
    const other = await newTopic("1700000000.000900");
    const elsewhere = await opened({
      topicId: other,
      turnId: await turn({ topic: other }),
    });
    const started = await opened();
    await store().startAtomic({
      proposalId: started,
      agentId,
      starter: await newUser(),
    });
    const open = await opened();
    await withdrawForThreadWork(db, { agentId: randomUUID(), topicId });
    expect((await reasonOf(open))?.state).toBe("open");
    await withdrawForThreadWork(db, { agentId, topicId });
    expect(await reasonOf(open)).toEqual({
      state: "withdrawn",
      withdrawn_reason: "thread_work",
    });
    expect((await reasonOf(started))?.state).toBe("started");
    expect((await reasonOf(elsewhere))?.state).toBe("open");
  });

  test("the table refuses a reason on a proposal not withdrawn, or one it does not know; an older image's withdrawal with none stands", async () => {
    const id = await opened();
    await expect(
      client.query(
        "UPDATE task_proposals SET withdrawn_reason = 'thread_work' WHERE id = $1",
        [id],
      ),
    ).rejects.toThrow(/task_proposals_withdrawn_check/);
    await expect(
      client.query(
        "UPDATE task_proposals SET state = 'withdrawn', ended_at = now(), withdrawn_reason = 'declined' WHERE id = $1",
        [id],
      ),
    ).rejects.toThrow(/task_proposals_withdrawn_check/);
    await client.query(
      "UPDATE task_proposals SET state = 'withdrawn', ended_at = now() WHERE id = $1",
      [id],
    );
    expect(await reasonOf(id)).toEqual({
      state: "withdrawn",
      withdrawn_reason: null,
    });
  });

  describe("what a press of [Start] reads and writes", () => {
    const INSTALL = randomUUID();
    const SOURCE = "1700000000.000200";

    /** The turn's Slack install and the channel's ready binding of `kind`. */
    async function slackPlace(
      turnId: ConversationTurnId,
      kind: "public_channel" | "private_channel" | null,
    ): Promise<string | null> {
      // The rows those name are not what is under test.
      await client.exec("SET session_replication_role = replica");
      await client.query(
        "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0APP', $3) ON CONFLICT DO NOTHING",
        [INSTALL, workspaceId, TEAM],
      );
      await client.query(
        "UPDATE conversation_turns SET slack_installation_id = $1 WHERE id = $2",
        [INSTALL, turnId],
      );
      if (kind === null) return null;
      const binding = randomUUID();
      await client.query(
        `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface, installation_id,
           external_surface_id, surface_kind, mode, ceiling_actions, ceiling_disclosure, status)
         VALUES ($1, $2, $3, 'slack', $4, $5, $6, 'on', '{}', 'full', 'ready')`,
        [binding, workspaceId, agentId, INSTALL, CHANNEL, kind],
      );
      return binding;
    }

    test("startable reads the proposal, its thread, its turn's sources and the channel's binding, in any state", async () => {
      const sources = {
        direct: [slackKey(SOURCE)],
        inherited: [],
      } satisfies StoredSourceSet;
      const turnId = await turn({ sources });
      const binding = await slackPlace(turnId, "private_channel");
      const id = await opened({ turnId });
      const release = randomUUID();
      await client.query(
        `UPDATE conversation_turns SET release_id = $1, state = 'decided',
           decision = 'propose_task', answer_text = 'May I fix it?',
           ended_at = now() WHERE id = $2`,
        [release, turnId],
      );
      expect(await store().startable({ proposalId: id, agentId })).toEqual({
        proposalId: id,
        workspaceId,
        agentId,
        conversationId,
        topicId,
        turnId,
        draft,
        offered: "May I fix it?",
        state: "open",
        startedByUserId: null,
        startedSessionId: null,
        startReplyTs: null,
        siblingSessionId: null,
        sourceTs: SOURCE,
        sources,
        sourcesOverflow: false,
        repositoryReads: [],
        releaseId: release,
        thread: {
          installationId: INSTALL,
          surfaceBindingId: binding,
          teamId: TEAM,
          channelId: CHANNEL,
          threadTs: THREAD,
        },
        shareScope: "private_channel",
        lookAround: null,
      });
      const starter = await newUser();
      await store().startAtomic({ proposalId: id, agentId, starter });
      expect(
        await store().startable({ proposalId: id, agentId }),
      ).toMatchObject({
        state: "started",
        startedByUserId: starter,
        startReplyTs: null,
      });
    });

    test("startable reads the places its turn read of repositories, the first read first, as places only", async () => {
      const turnId = await turn();
      await slackPlace(turnId, "public_channel");
      const id = await opened({ turnId });
      const [tree, file] = [
        randomBytes(20).toString("hex"),
        randomBytes(20).toString("hex"),
      ];
      const read = (
        at: string,
        kind: string,
        path: string | null,
        number: number | null,
        commit: string | null,
      ) =>
        client.query(
          `INSERT INTO conversation_turn_repository_reads
             (turn_id, repository, kind, path, number, commit_sha, read_at)
           VALUES ($1, 'acme-api', $2, $3, $4, $5, $6)`,
          [turnId, kind, path, number, commit, at],
        );
      await read("2026-12-16T00:00:03Z", "ci_log", null, 9001, null);
      await read("2026-12-16T00:00:01Z", "tree", "", null, tree);
      await read("2026-12-16T00:00:02Z", "file", "src/a.ts", null, file);
      await read("2026-12-16T00:00:02Z", "pull_request", null, 412, null);
      const other = await turn();
      await client.query(
        `INSERT INTO conversation_turn_repository_reads
           (turn_id, repository, kind, path, number, commit_sha)
         VALUES ($1, 'acme-web', 'ci_log', NULL, 7, NULL)`,
        [other],
      );
      expect(
        (await store().startable({ proposalId: id, agentId }))?.repositoryReads,
      ).toEqual([
        {
          kind: "tree",
          repository: "acme-api",
          path: "",
          number: null,
          commit: tree,
        },
        {
          kind: "file",
          repository: "acme-api",
          path: "src/a.ts",
          number: null,
          commit: file,
        },
        {
          kind: "pull_request",
          repository: "acme-api",
          path: null,
          number: 412,
          commit: null,
        },
        {
          kind: "ci_log",
          repository: "acme-api",
          path: null,
          number: 9001,
          commit: null,
        },
      ]);
    });

    test("a start by a reply keeps the reply's place alone, no text; the table refuses a place on a proposal not started", async () => {
      const turnId = await turn();
      await slackPlace(turnId, "public_channel");
      const id = await opened({ turnId });
      const REPLY = "1700000000.000300";
      await expect(
        client.query(
          "UPDATE task_proposals SET start_reply_ts = $1 WHERE id = $2",
          [REPLY, id],
        ),
      ).rejects.toThrow(/task_proposals_start_reply_check/);
      const starter = await newUser();
      await store().startAtomic({
        proposalId: id,
        agentId,
        starter,
        replyTs: REPLY,
      });
      expect(
        await store().startable({ proposalId: id, agentId }),
      ).toMatchObject({ state: "started", startReplyTs: REPLY });
      await expect(
        client.query(
          "UPDATE task_proposals SET start_reply_ts = 'not a ts' WHERE id = $1",
          [id],
        ),
      ).rejects.toThrow(/task_proposals_start_reply_check/);
    });

    test("startable takes the agent's active release when the turn has none, and a public channel shares nothing", async () => {
      const turnId = await turn();
      await slackPlace(turnId, "public_channel");
      const id = await opened({ turnId });
      const active = randomUUID();
      await client.query(
        "UPDATE agents SET active_release_id = $1, activation_revision = 1 WHERE id = $2",
        [active, agentId],
      );
      expect(
        await store().startable({ proposalId: id, agentId }),
      ).toMatchObject({ releaseId: active, shareScope: null });
    });

    test("startable is null for another agent's proposal, an unknown one, or a turn with no Slack install; with no binding it names none", async () => {
      const bare = await opened({ turnId: await turn() });
      expect(await store().startable({ proposalId: bare, agentId })).toBeNull();
      const turnId = await turn();
      await slackPlace(turnId, null);
      const id = await opened({ turnId, sourceTs: "1700000000.000300" });
      expect(
        await store().startable({ proposalId: id, agentId: randomUUID() }),
      ).toBeNull();
      expect(
        await store().startable({
          proposalId: randomUUID() as TaskProposalId,
          agentId,
        }),
      ).toBeNull();
      expect(
        (await store().startable({ proposalId: id, agentId }))?.thread
          .surfaceBindingId,
      ).toBeNull();
    });

    test("expireOnPress moves an open proposal to expired once, and leaves a started one", async () => {
      const id = await opened();
      expect(await store().expireOnPress({ proposalId: id, agentId })).toBe(
        true,
      );
      expect(await store().expireOnPress({ proposalId: id, agentId })).toBe(
        false,
      );
      const started = await opened({ sourceTs: "1700000000.000500" });
      await store().startAtomic({
        proposalId: started,
        agentId,
        starter: await newUser(),
      });
      expect(
        await store().expireOnPress({ proposalId: started, agentId }),
      ).toBe(false);
      const states = await client.query<{ id: string; state: string }>(
        "SELECT id, state FROM task_proposals WHERE id IN ($1, $2) ORDER BY state",
        [id, started],
      );
      expect(states.rows).toEqual([
        { id, state: "expired" },
        { id: started, state: "started" },
      ]);
    });

    describe("the tasks of one introduction's turn", () => {
      const introduced = async () => {
        const turnId = await turn();
        await slackPlace(turnId, "public_channel");
        const ids = [
          randomUUID(),
          randomUUID(),
          randomUUID(),
        ] as TaskProposalId[];
        await openIntroductionProposals(db, {
          workspaceId,
          agentId,
          conversationId,
          topicId,
          turnId,
          team: { teamId: TEAM, channelId: CHANNEL },
          postTs: THREAD,
          proposals: ids.map((id) => ({ id, draft })),
          sources: null,
          openForMs: DAY_MS,
        });
        return { turnId, ids };
      };

      test("written again for the same turn, they are the same rows: no clash, no second set", async () => {
        const { turnId, ids } = await introduced();
        await openIntroductionProposals(db, {
          workspaceId,
          agentId,
          conversationId,
          topicId,
          turnId,
          team: { teamId: TEAM, channelId: CHANNEL },
          postTs: THREAD,
          proposals: [randomUUID(), randomUUID(), randomUUID()].map((id) => ({
            id: id as TaskProposalId,
            draft,
          })),
          sources: null,
          openForMs: DAY_MS,
        });
        const rows = await client.query<{ id: string }>(
          "SELECT id FROM task_proposals WHERE turn_id = $1 ORDER BY seq",
          [turnId],
        );
        expect(rows.rows.map((row) => row.id)).toEqual(ids);
      });

      test("each is started once and on its own: the others stay open, and a second press of the same one is already_started", async () => {
        const { ids } = await introduced();
        const [first, second, third] = ids as [
          TaskProposalId,
          TaskProposalId,
          TaskProposalId,
        ];
        const starter = await newUser();
        const presses = await Promise.all([
          store().startAtomic({ proposalId: second, agentId, starter }),
          store().startAtomic({ proposalId: second, agentId, starter }),
        ]);
        expect(presses.map((press) => press.outcome).sort()).toEqual([
          "already_started",
          "started",
        ]);
        const states = await client.query<{ id: string; state: string }>(
          "SELECT id, state FROM task_proposals WHERE id = ANY($1) ORDER BY seq",
          [ids],
        );
        expect(states.rows).toEqual([
          { id: first, state: "open" },
          { id: second, state: "started" },
          { id: third, state: "open" },
        ]);
      });

      test("startable reads what each one's part of the post says", async () => {
        const { turnId, ids } = await introduced();
        await client.query(
          `UPDATE conversation_turns SET state = 'decided',
             decision = 'introduce', answer_text = 'Hello, all.',
             ended_at = now() WHERE id = $1`,
          [turnId],
        );
        expect(
          await store().startable({
            proposalId: ids[0] as TaskProposalId,
            agentId,
          }),
        ).toMatchObject({ offered: draft.goal });
      });

      test("startable names the session a sibling was started in, and none before one was recorded", async () => {
        const { ids } = await introduced();
        const [first, second] = ids as [TaskProposalId, TaskProposalId];
        const starter = await newUser();
        await store().startAtomic({ proposalId: first, agentId, starter });
        expect(
          (await store().startable({ proposalId: second, agentId }))
            ?.siblingSessionId,
        ).toBeNull();
        const { sessionId } = await newPartitionedSession(db, "sibling");
        await store().recordSession({
          proposalId: first,
          agentId,
          sessionId: parseSessionId(sessionId),
        });
        expect(
          (await store().startable({ proposalId: second, agentId }))
            ?.siblingSessionId,
        ).toBe(sessionId);
        // Its own session is not a sibling's.
        expect(
          (await store().startable({ proposalId: first, agentId }))
            ?.siblingSessionId,
        ).toBeNull();
      });

      test("a proposal of another turn names no sibling", async () => {
        const { ids } = await introduced();
        const starter = await newUser();
        await store().startAtomic({
          proposalId: ids[0] as TaskProposalId,
          agentId,
          starter,
        });
        const { sessionId } = await newPartitionedSession(db, "sibling-other");
        await store().recordSession({
          proposalId: ids[0] as TaskProposalId,
          agentId,
          sessionId: parseSessionId(sessionId),
        });
        // The channel is bound already; this turn only names the installation.
        const turnId = await turn();
        await slackPlace(turnId, null);
        const apart = await opened({ turnId, sourceTs: "1700000000.000900" });
        expect(
          (await store().startable({ proposalId: apart, agentId }))
            ?.siblingSessionId,
        ).toBeNull();
      });
    });

    test("recordSession writes a started proposal's session once, and none on an open proposal", async () => {
      const { sessionId } = await newPartitionedSession(db, "proposal");
      const parsed = parseSessionId(sessionId);
      const open = await opened();
      expect(
        await store().recordSession({
          proposalId: open,
          agentId,
          sessionId: parsed,
        }),
      ).toBe(false);
      const id = await opened({ sourceTs: "1700000000.000700" });
      await store().startAtomic({
        proposalId: id,
        agentId,
        starter: await newUser(),
      });
      expect(
        await store().recordSession({
          proposalId: id,
          agentId,
          sessionId: parsed,
        }),
      ).toBe(true);
      const other = (await newPartitionedSession(db, "other")).sessionId;
      expect(
        await store().recordSession({
          proposalId: id,
          agentId,
          sessionId: parseSessionId(other),
        }),
      ).toBe(false);
      const row = await client.query<{ started_session_id: string | null }>(
        "SELECT started_session_id FROM task_proposals WHERE id = $1",
        [id],
      );
      expect(row.rows).toEqual([{ started_session_id: sessionId }]);
    });

    test("reopen moves only its starter's proposal with no session, once, with one deny on the audit log", async () => {
      const starter = await newUser();
      const deny = () =>
        ({
          request: {
            action: "task.spawn",
            subject: { surface: { kind: "slack" } },
            resource: {
              kind: "conversation",
              id: conversationId,
              owner_scope: workspaceId,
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
        }) as unknown as Parameters<
          ReturnType<typeof store>["reopen"]
        >[0]["denial"];
      const reopen = (proposalId: TaskProposalId, by = starter) =>
        store().reopen({ proposalId, agentId, starter: by, denial: deny() });

      const id = await opened();
      expect(await reopen(id)).toBe(false);
      await store().startAtomic({ proposalId: id, agentId, starter });
      expect(await reopen(id, await newUser())).toBe(false);
      // Another agent's: the row stays, and nothing is said on the audit log
      // (the one denial counted below is its own agent's).
      expect(
        await store().reopen({
          proposalId: id,
          agentId: randomUUID(),
          starter,
          denial: deny(),
        }),
      ).toBe(false);
      expect(
        (
          await client.query("SELECT state FROM task_proposals WHERE id = $1", [
            id,
          ])
        ).rows,
      ).toEqual([{ state: "started" }]);
      expect(await reopen(id)).toBe(true);
      expect(await reopen(id)).toBe(false);

      const sessionHeld = await opened({ sourceTs: "1700000000.000800" });
      await store().startAtomic({ proposalId: sessionHeld, agentId, starter });
      const { sessionId } = await newPartitionedSession(db, "reopen");
      await store().recordSession({
        proposalId: sessionHeld,
        agentId,
        sessionId: parseSessionId(sessionId),
      });
      expect(await reopen(sessionHeld)).toBe(false);

      const denials = await client.query(
        "SELECT reason_code FROM authz_decisions WHERE resource_id = $1",
        [conversationId],
      );
      expect(denials.rows).toEqual([{ reason_code: "repository_not_allowed" }]);
    });

    test("a press read on the database's clock at exactly the expiry is expired; a millisecond before it starts", async () => {
      const starter = await newUser();
      const at = await opened();
      const before = await opened({ sourceTs: "1700000000.000900" });
      // One transaction: its now() is one instant for the update and the press.
      const pressAt = (id: TaskProposalId, offset: string) =>
        db.transaction(async (tx) => {
          await tx.execute(
            sql`UPDATE task_proposals SET opened_at = now() - interval '1 day', expires_at = now() + ${offset}::interval WHERE id = ${id}::uuid`,
          );
          return createPostgresTaskProposalStore(tx).startAtomic({
            proposalId: id,
            agentId,
            starter,
          });
        });
      expect(await pressAt(at, "0 milliseconds")).toEqual({
        outcome: "expired",
      });
      expect((await pressAt(before, "1 millisecond")).outcome).toBe("started");
    });
  });
});
