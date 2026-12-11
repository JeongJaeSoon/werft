import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  ConversationId,
  ConversationTopicId,
  ConversationTurnId,
  TaskProposalId,
  UserId,
} from "@werft-ai/contracts";
import {
  type OpenTaskWork,
  type RecordedTaskProposal,
  type TaskProposalOpenInput,
  taskProposalSkip,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { createPostgresConversationStore } from "./conversation-store.ts";
import { createPostgresTaskProposalStore } from "./task-proposals.ts";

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
    } = {},
  ): Promise<ConversationTurnId> {
    const id = randomUUID() as ConversationTurnId;
    await client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id,
         conversation_id, topic_id, origin, state, requester_kind, requester_id)
       VALUES ($1, $2, $3, $4, $5, 'm2', 'running', $6, $7)`,
      [
        id,
        workspaceId,
        agentId,
        conversationId,
        options.topic ?? topicId,
        options.requester ?? "agent",
        options.requester === "slack_user" ? "U0ASKER" : agentId,
      ],
    );
    return id;
  }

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
    await store().expireDue({ limit: 10 });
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

    const first = await store().expireDue({ limit: 1 });
    expect(first.expired.map((p) => p.proposalId)).toEqual([a]);
    const rest = await store().expireDue({ limit: 10 });
    expect(rest.expired.map((p) => p.proposalId)).toEqual([b]);
    expect(rest.expired[0]).toEqual({
      proposalId: b,
      workspaceId,
      agentId,
      topicId,
      turnId: expect.any(String),
    });
    const states = await client.query<{ id: string; state: string }>(
      "SELECT id, state FROM task_proposals",
    );
    expect(
      Object.fromEntries(states.rows.map((row) => [row.id, row.state])),
    ).toEqual({
      [a]: "expired",
      [b]: "expired",
      [fresh]: "open",
      [started]: "started",
    });
  });

  test("withdrawOfSource withdraws the open proposals of that message in that channel alone", async () => {
    const hit = await opened({ sourceTs: "1700000000.000700" });
    const other = await opened({ sourceTs: "1700000000.000701" });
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
    ).toEqual({ [hit]: "withdrawn", [other]: "open", [started]: "started" });
  });

  test("a proposal goes with its turn, and the table refuses a start with no starter or an end left open", async () => {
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
    await client.query("DELETE FROM conversation_engagements");
    await client.query("DELETE FROM conversation_turns WHERE id = $1", [
      turnId,
    ]);
    expect(await proposalRows()).toEqual([]);
  });
});
