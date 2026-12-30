// What a conversation's turn is told of a package update goes with it into the
// work it starts and the routine it proposes, and no guest is shown either.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ConversationTurnId } from "@werft-ai/contracts";
import { scopesForRole } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import { joinFixtureTeam } from "@werft-ai/db/testing/fixture-team";
import {
  FOLLOW_UP_CHANNEL,
  FOLLOW_UP_TEAM,
} from "@werft-ai/db/testing/follow-ups";
import { idOf, person, teamPerson } from "@werft-ai/db/testing/people";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import {
  callerFor,
  createConversationTurnListService,
  createManagingTeamService,
  createRoutineService,
  viewerFor,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import {
  type ThreadHandoffs,
  threadHandoffs,
} from "../testing/thread-handoffs.ts";
import {
  SPAWN,
  type WokenTurnWorld,
  wokenTurnWorld,
} from "../testing/woken-turns.ts";

let w: WokenTurnWorld;
let h: ThreadHandoffs;
beforeEach(async () => {
  w = await wokenTurnWorld(await migratedPGlite());
  h = await threadHandoffs(w);
}, 60_000);
afterEach(() => w.client.close());

const WORDS = "acme/app still holds lib 2.3.0, high.";

/** A session that updates a repository's packages, closed to guests. */
async function updateSession() {
  const id = randomUUID();
  await w.client.query(
    `INSERT INTO sessions (id, workspace_id, owner_id, repository_mode,
       closed_to_guests, told_channel_ids)
     VALUES ($1, $2::uuid, $2::uuid::text, 'none', true, '{}')`,
    [id, w.world.workspaceId],
  );
  await w.db.insert(schema.catalogRepositories).values({
    id: "app",
    owner: "acme",
    name: "app",
    url: "https://example.invalid/acme/app.git",
    branch: "main",
    authKind: "none",
    source: "console",
  });
  await w.db
    .insert(schema.packageUpdateSessions)
    .values({ sessionId: id, repositoryId: "app" });
  return id;
}

/** The channel the update is of, which the turn was told of with its words. */
const TOLD_CHANNEL = "C0PRIVATE";
const tell = async (turnId: ConversationTurnId, workId: string) =>
  expect(
    await schema.createPostgresWorkReadStore(w.db).keepForTurn(turnId, [
      {
        id: workId,
        channels: [TOLD_CHANNEL],
        sources: [],
        staysPrivate: false,
      },
    ]),
  ).toBe(true);

/** Queues the turn as the person's message in the topic. */
async function enqueue(topicId: string, turnId: string, text: string) {
  await w.client.query(
    `UPDATE conversation_turns t SET release_id = a.active_release_id
     FROM agents a WHERE a.id = t.agent_id AND t.id = $1`,
    [turnId],
  );
  await schema.createPostgresConversationTurnQueue(w.db, w.secretKey).enqueue(
    {
      turn_id: turnId,
      scope: {
        workspace_id: w.world.workspaceId,
        agent_id: w.world.agentId,
        conversation_id: w.world.conversationId,
        topic_id: topicId,
      },
      model: "claude-haiku-4-5",
      provider: {
        kind: "anthropic",
        endpoint: "https://provider.invalid",
        auth: { kind: "egress_token", token: randomUUID() },
      },
      call: { max_tokens: 256 },
      input: { id: randomUUID(), text },
      fresh_input: { id: randomUUID(), text },
    } as never,
    {
      inputId: randomUUID() as never,
      attempt: 1,
      priorityClass: "called",
      requester: { kind: "user", id: w.person.userId },
      takeBy: new Date(Date.now() + 60_000),
    },
  );
}

/** What became of the work the turn opened. */
async function openedBy(turnId: ConversationTurnId) {
  const [opened] = await w.db
    .select({
      id: schema.sessions.id,
      closed: schema.sessions.closedToGuests,
    })
    .from(schema.conversationTurnSessions)
    .innerJoin(
      schema.sessions,
      eq(schema.sessions.id, schema.conversationTurnSessions.sessionId),
    )
    .where(eq(schema.conversationTurnSessions.turnId, turnId));
  if (opened === undefined) throw new Error("no work was opened");
  const userId = await teamPerson(w.db, w.world.workspaceId);
  const seen = await w.db
    .select({ id: schema.sessions.id })
    .from(schema.sessions)
    .where(
      schema.sessionVisibleTo(w.db, {
        userId,
        apiKeyId: null,
        agentIds: [w.world.agentId],
        guest: { publicIn: [w.world.conversationId], dms: true },
      } as never),
    );
  return {
    closed: opened.closed,
    guestSees: seen.some(({ id }) => id === opened.id),
  };
}
const CLOSED = { closed: true, guestSees: false };
const OPEN = { closed: false, guestSees: true };

/** The card, put up in Slack, of what a look-around proposed. */
async function lookAroundCard(toldOf: string | null) {
  const run = randomUUID();
  await w.client.query(
    `INSERT INTO sessions (id, workspace_id, owner_id, repository_mode,
       closed_to_guests, told_channel_ids, parent_conversation_id)
     VALUES ($1, $2::uuid, $2::uuid::text, 'none', $4, $5, $3)`,
    [
      run,
      w.world.workspaceId,
      w.world.conversationId,
      toldOf !== null,
      toldOf === null ? null : [],
    ],
  );
  if (toldOf !== null) {
    await w.db
      .insert(schema.agentWorkReads)
      .values({ sessionId: run, workId: toldOf, ofUpdate: true });
  }
  const store = schema.createPostgresRoutineStore(w.db);
  const { id: routineId } = await store.create({
    id: randomUUID(),
    workspaceId: w.world.workspaceId,
    agentId: w.world.agentId,
    createdByUserId: null,
    name: "look around",
    instructions: "look at past work",
    schedule: { kind: "daily", time: "09:00" },
    timeZone: "Asia/Seoul",
    installationId: w.place.installationId,
    channelId: FOLLOW_UP_CHANNEL,
    threadTs: null,
    runTokenMax: null,
    kind: "look_around",
    sources: [{ id: "past", kind: "past_tasks" }],
    nextRunAt: Date.now() - 60_000,
  } as never);
  const [runId, proposalId] = [randomUUID(), randomUUID()];
  await w.client.query(
    `INSERT INTO routine_runs (id, routine_id, scheduled_at, state, ended_at,
       place_reads, session_id, turn_sequence)
     VALUES ($1, $2, now(), 'ended', now(), '[]', $3, 1)`,
    [runId, routineId, run],
  );
  await w.client.query(
    "UPDATE surface_bindings SET home = true WHERE id = $1",
    [w.place.bindingId],
  );
  await w.client.query(
    `INSERT INTO task_proposals (id, workspace_id, agent_id, source_kind,
       routine_run_id, target_key, draft, state, expires_at)
     VALUES ($1, $2, $3, 'look_around', $4, 'issue:1', $5, 'open',
       now() + interval '1 day')`,
    [
      proposalId,
      w.world.workspaceId,
      w.world.agentId,
      runId,
      {
        goal: "look into it",
        doneWhen: "done",
        repository: null,
        offer: "May I look into it?",
        changes: true,
      },
    ],
  );
  await schema.createPostgresLookAroundPosts(w.db)(50);
  const ts = w.nextTs();
  const put = await w.client.query(
    `UPDATE slack_outbox SET status = 'sent', slack_ts = $2
     WHERE dedupe_key = $1 AND session_id IS NULL`,
    [`look_around_proposal:${proposalId}`, ts],
  );
  expect(put.affectedRows).toBe(1);
  return ts;
}

describe("[보안] a person's request in a thread", () => {
  test("under a look-around's card goes on from the updates its run was told of", async () => {
    for (const [toldOf, work] of [
      [null, OPEN],
      [await updateSession(), CLOSED],
    ] as const) {
      const threadTs = await lookAroundCard(toldOf);
      const place = { teamId: FOLLOW_UP_TEAM, channelId: FOLLOW_UP_CHANNEL };
      const { id: topicId } = await schema
        .createPostgresConversationStore(w.db)
        .findOrCreateThreadTopic(w.world.conversationId, {
          ...place,
          threadTs,
        });
      const { turnId } = await w.askedTurn(topicId);
      await enqueue(topicId, turnId, "open an issue for this");
      await h.within(turnId, () =>
        w.runNext(SPAWN, async (held) => {
          // As the thread's read tool keeps what it hands on.
          const key = { inputId: null, place: { ...place, ts: threadTs } };
          await schema
            .createPostgresConversationReadToolStore(w.db)
            .addDirectSources(held.turnId, [key], []);
        }),
      );
      expect(await w.tasks().spawn(turnId)).toBe("opened");
      expect(await openedBy(turnId)).toEqual(work);
    }
  });

  test("goes on from what a turn answered before it, whichever was asked first", async () => {
    const update = await updateSession();
    const { topicId } = await w.newThread();
    const first = await w.askedTurn(topicId);
    const second = await w.askedTurn(topicId);
    await enqueue(topicId, second.turnId, "how is the update going?");
    await h.within(second.turnId, () =>
      w.runNext(
        { tool: "reply", body: WORDS, reason: "asked" } as never,
        (held) => tell(held.turnId, update),
      ),
    );
    await enqueue(topicId, first.turnId, "open an issue for it");
    await h.within(first.turnId, () =>
      w.runNext({ ...SPAWN, goal: `Open an issue: ${WORDS}` } as never),
    );
    expect(await w.tasks().spawn(first.turnId)).toBe("opened");
    expect(await openedBy(first.turnId)).toEqual(CLOSED);
  });
});

/** The routine a turn proposed, told of `toldOf`, and a person started. */
async function startedRoutine(toldOf: string | null) {
  const { workspaceId } = w.world;
  const { topicId } = await w.newThread();
  const { turnId } = await w.askedTurn(topicId);
  if (toldOf !== null) await tell(turnId, toldOf);
  await h.within(turnId, async (held) => {
    const { outcome } = await schema
      .createPostgresConversationReadToolStore(w.db)
      .recordDecision({
        ...held,
        decision: {
          tool: "propose_routine",
          name: "Weekly check",
          instructions: `Every Monday check this: ${WORDS}`,
          schedule: { kind: "daily", time: "09:00" },
          time_zone: "Asia/Seoul",
          results_in: "channel",
          body: "I can check it every Monday.",
          reason: "asked",
        },
      } as never);
    expect(outcome).toBe("recorded");
  });
  await schema
    .createPostgresConversationRoutineProposals(w.db, {
      openForMs: async () => 86_400_000,
    })
    .propose(turnId);
  const { rows: cards } = await w.client.query<{ members_only: boolean }>(
    `SELECT body->'routine_proposal' ? 'members_only' AS members_only
     FROM slack_outbox WHERE conversation_turn_id = $1`,
    [turnId],
  );
  expect(cards).toEqual([{ members_only: toldOf !== null }]);
  const { rows } = await w.client.query<{ id: string }>(
    "SELECT id FROM routine_proposals WHERE turn_id = $1",
    [turnId],
  );
  const proposalId = rows[0]?.id ?? "";
  const starts = schema.createPostgresRoutineProposalStarts(w.db);
  const standing = await starts.startable(workspaceId, proposalId);
  expect(
    await starts.start({
      workspaceId,
      proposalId,
      createdByUserId: w.person.userId,
      teamChangedAt: standing?.teamChangedAt ?? null,
      schedule: { kind: "daily", time: "09:00" },
      timeZone: "Asia/Seoul",
      nextRunAt: Date.now() + 86_400_000,
      audit: {
        principal: callerFor(
          {
            kind: "user",
            id: w.person.userId,
            workspace_id: workspaceId,
            role: "member",
            scopes: [...scopesForRole("member")],
          },
          { kind: "web" },
          randomUUID(),
        ),
        receiptId: randomUUID(),
      },
    } as never),
  ).toBe("started");
  const { rows: made } = await w.client.query<{ routine_id: string }>(
    "SELECT routine_id FROM routine_proposals WHERE id = $1",
    [proposalId],
  );
  return made[0]?.routine_id ?? "";
}

/** A guest and a member on the agent's team, in its channel, and their policy. */
async function people() {
  const { workspaceId, agentId, conversationId } = w.world;
  const guest = await person(w.db, workspaceId, "member");
  const member = await person(w.db, workspaceId, "member");
  for (const one of [guest, member]) {
    await joinFixtureTeam(w.db, workspaceId, idOf(one), "member");
  }
  await w.db.insert(schema.linkedAccounts).values({
    id: randomUUID(),
    workspaceId,
    userId: idOf(guest),
    provider: "slack",
    externalTenant: FOLLOW_UP_TEAM,
    externalUserId: "U0GUEST",
    verifiedVia: "slack_oidc",
    verifiedAt: new Date(),
  });
  const policy = databasePolicy(w.db, {
    conversations: {
      privatePlaces: async () => [],
      publicPlaces: async () => [
        { conversationId, agentId, channelId: FOLLOW_UP_CHANNEL },
      ],
      placeOf: async () => ({
        agentId,
        kind: "channel",
        channelId: FOLLOW_UP_CHANNEL,
        private: false,
      }),
      slackLinked: async () => true,
      isMember: async () => true,
      archived: async () => false,
      listening: async () => "mentions",
    } as never,
    channelMembers: {
      isMember: async () => true,
      cachedMembership: async () => "member",
    } as never,
    slackGuests: { enabled: async () => true },
    linkedSlack: {
      kindOf: async ({ userId }: { userId: string }) => ({
        kind: userId === idOf(guest) ? "guest" : "member",
      }),
    } as never,
  });
  return { guest, member, policy };
}

test("[보안] a routine proposed by a turn told of an update is there for members alone, whoever edits it since, and any other for guests too", async () => {
  const { agentId } = w.world;
  const closed = await startedRoutine(await updateSession());
  const open = await startedRoutine(null);
  const { guest, member, policy } = await people();
  const unused = () => {
    throw new Error("not asked");
  };
  const outside = async () => "not_member" as const;
  const service = createRoutineService({
    authorization: policy,
    store: schema.createPostgresRoutineStore(w.db),
    bindings: schema.createPostgresSurfaceBindingStore(w.db),
    github: schema.createPostgresAgentGitHubStore(w.db),
    workspaceMcp: schema.createPostgresAgentWorkspaceMcpStore(w.db),
    members: {
      answerMembership: outside,
      cachedMembership: outside,
      forOneRead: () => ({ cachedMembership: outside }),
    },
    channelNames: async () => new Set<string>(),
    threads: { find: unused },
    budgets: { get: async () => null },
    sharingOf: async () => "internal",
    guestsIn: async () => "absent",
    watchChannel: unused,
    runs: { placeOf: unused, watched: unused, packageUpdates: unused },
  } as never);
  const seenBy = async (who: typeof guest) =>
    (await service.list(who, agentId)).items.map(({ id }) => id).sort();
  const both = [closed, open].sort();

  expect(await seenBy(member)).toEqual(both);
  expect(await seenBy(guest)).toEqual([open]);
  await w.db
    .update(schema.routines)
    .set({ name: "Mine", instructions: "Check it.", revision: 1 })
    .where(eq(schema.routines.id, closed));
  expect(await seenBy(guest)).toEqual([open]);
  expect(await seenBy(member)).toEqual(both);
  expect(
    await service.get(guest, closed, { limit: 1 }).then(
      () => "seen",
      ({ code }: { code?: string }) => code,
    ),
  ).toBe("NOT_FOUND");
});

test("[보안] a routine keeps the channels and words its turn was told of, and is there for members alone among what the agent does at set times", async () => {
  const update = await updateSession();
  const closed = await startedRoutine(update);
  const open = await startedRoutine(null);
  const { rows } = await w.client.query(
    "SELECT told_updates FROM routines WHERE id = $1",
    [closed],
  );
  expect(rows).toEqual([
    {
      told_updates: [
        { work_id: update, channel_ids: [TOLD_CHANNEL], told_words: true },
      ],
    },
  ]);
  const work = await schema
    .createPostgresScheduledWork(w.db)
    .routines(w.world.workspaceId, w.world.agentId);
  expect(
    Object.fromEntries(
      work.map((one) => [
        one.id,
        "closedToGuests" in one && one.closedToGuests,
      ]),
    ),
  ).toEqual({ [closed]: true, [open]: false });
});

test("[보안] a run of a routine told of an update opens a session for members alone, with no thread to open it in", async () => {
  const { workspaceId, agentId } = w.world;
  const { rows } = await w.client.query<{ id: string }>(
    "SELECT active_release_id AS id FROM agents WHERE id = $1",
    [agentId],
  );
  const closedBy = async (routineId: string) => {
    const accepted = await schema
      .createPostgresSessionUnitOfWork(w.db)
      .acceptInputAtomic({
        limits: { storageLimitBytes: 1e15 },
        principal: {
          ownerId: workspaceId,
          actor: {
            principal: { kind: "installation", id: w.place.installationId },
            userId: null,
            workspaceId,
            apiKeyId: null,
            agentId,
            routineId,
          },
        },
        channel: "slack",
        idempotencyKey: randomUUID(),
        payloadHash: randomUUID(),
        agentReleaseId: rows[0]?.id,
        model: "claude-haiku-4-5",
        repository: "none",
        message: "Your routine is due.",
        title: "Weekly check",
      } as never);
    if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
    const [made] = await w.db
      .select({ closed: schema.sessions.closedToGuests })
      .from(schema.sessions)
      .where(eq(schema.sessions.id, accepted.response.session_id));
    return made?.closed;
  };
  expect(await closedBy(await startedRoutine(await updateSession()))).toBe(
    true,
  );
  expect(await closedBy(await startedRoutine(null))).toBe(false);
});

test("[보안] neither the names in the audit log nor a receipt tell a guest of a routine they are not to know of", async () => {
  const { workspaceId, agentId } = w.world;
  const closed = await startedRoutine(await updateSession());
  const open = await startedRoutine(null);
  const { guest, member, policy } = await people();
  const told = async (who: typeof guest) => {
    const { viewer } = await viewerFor(policy, who);
    const names = await schema.auditTargetNames(
      w.db,
      workspaceId,
      viewer,
      [closed, open].map((id) => ({ kind: "routine", id })),
    );
    const reader = schema.createPostgresSessionReader(w.db);
    const receipts = await Promise.all(
      [closed, open].map(async (routineId) => {
        const { agentIds } = await reader.hiddenAgentRefs(workspaceId, viewer, {
          agentIds: [],
          releaseIds: [],
          sessionId: null,
          routineId,
        });
        return !agentIds.has(agentId);
      }),
    );
    return { names: names.map(({ name }) => name), receipts };
  };
  const name = "Weekly check";
  expect(await told(member)).toEqual({
    names: [name, name],
    receipts: [true, true],
  });
  expect(await told(guest)).toEqual({
    names: [null, name],
    receipts: [false, true],
  });
});

test("[보안] a turn told of an update gives a guest neither its reason nor what it proposed, and a member both", async () => {
  const { agentId } = w.world;
  await startedRoutine(await updateSession());
  const { rows } = await w.client.query<{ id: ConversationTurnId }>(
    "SELECT id FROM conversation_turns WHERE decision = 'propose_routine'",
  );
  const routineTurn = rows[0]?.id as ConversationTurnId;
  const decided = async (decision: object, toldOf: string | null) => {
    const { topicId } = await w.newThread();
    const { turnId } = await w.askedTurn(topicId);
    if (toldOf !== null) await tell(turnId, toldOf);
    await h.within(turnId, async (held) => {
      const { outcome } = await schema
        .createPostgresConversationReadToolStore(w.db)
        .recordDecision({ ...held, decision } as never);
      expect(outcome).toBe("recorded");
    });
    return turnId;
  };
  const { rows: updates } = await w.client.query<{ session_id: string }>(
    "SELECT session_id FROM package_update_sessions",
  );
  const update = updates[0]?.session_id ?? null;
  const task = {
    tool: "propose_task",
    goal: `Fix: ${WORDS}`,
    done_when: "green",
    body: `May I? ${WORDS}`,
    reason: WORDS,
  };
  const reply = { tool: "reply", body: "Yes, one is left.", reason: WORDS };
  const taskTurn = await decided(task, update);
  const replyTurn = await decided(reply, update);
  const otherTurn = await decided(reply, null);
  const { guest, member, policy } = await people();
  const service = createConversationTurnListService({
    authorization: policy,
    agents: { get: async () => ({ id: agentId }) },
    store: schema.createPostgresConversationTurnListStore(w.db),
    postTexts: { texts: async () => new Map() },
    auditPostTexts: { texts: async () => new Map() },
    channels: async (_caller: unknown, turns: unknown[]) =>
      turns.map(() => ({
        id: FOLLOW_UP_CHANNEL,
        name: "ops",
        is_private: false,
      })),
  } as never);
  const read = (who: typeof guest, turnId: ConversationTurnId) =>
    service.readConversationTurn(who, agentId, turnId).then(
      (one) => JSON.stringify(one),
      ({ code }: { code?: string }) => code ?? "",
    );
  const listed = async (who: typeof guest) =>
    (
      await service.listConversationTurns(who, agentId, { limit: 50 } as never)
    ).items.map(({ id }) => id);

  expect(await listed(member)).toContain(routineTurn);
  expect(await listed(guest)).not.toContain(routineTurn);
  expect(await listed(guest)).toContain(replyTurn);
  expect(await read(guest, routineTurn)).toBe("NOT_FOUND");
  expect(await read(guest, taskTurn)).not.toContain("acme/app");
  const replied = await read(guest, replyTurn);
  expect(replied).not.toContain("acme/app");
  expect(replied).toContain("Yes, one is left.");
  expect(await read(guest, otherTurn)).toContain("acme/app");
  expect(await read(member, routineTurn)).toContain("propose_routine");
  for (const turnId of [taskTurn, replyTurn]) {
    expect(await read(member, turnId)).toContain("acme/app");
  }
});

test("[보안] a change of managing team counts for a guest only the routines they may know of", async () => {
  const { workspaceId, agentId } = w.world;
  await startedRoutine(await updateSession());
  await startedRoutine(null);
  const { guest, member, policy } = await people();
  const team = randomUUID();
  await w.client.query(
    "INSERT INTO member_teams (id, workspace_id, name) VALUES ($1, $2, 'Next')",
    [team, workspaceId],
  );
  for (const one of [guest, member]) {
    await w.client.query(
      "INSERT INTO agent_admins (workspace_id, agent_id, user_id) VALUES ($1, $2, $3)",
      [workspaceId, agentId, idOf(one)],
    );
    await w.client.query(
      `INSERT INTO member_team_members (id, team_id, workspace_id, user_id, role)
       VALUES (gen_random_uuid(), $1, $2, $3, 'manager')`,
      [team, workspaceId, idOf(one)],
    );
  }
  const service = createManagingTeamService({
    authorization: policy,
    store: schema.createPostgresManagingTeamStore(w.db),
  } as never);
  const on = async (who: typeof guest) =>
    (await service.preview(who, agentId, team)).routines_on;
  expect([await on(guest), await on(member)]).toEqual([1, 2]);
  await service.set(member, agentId, { team_id: team } as never);
  const stopped = async (who: typeof guest) =>
    (await service.review(who, agentId)).review?.paused_routine_count;
  expect([await stopped(guest), await stopped(member)]).toEqual([1, 2]);
});
