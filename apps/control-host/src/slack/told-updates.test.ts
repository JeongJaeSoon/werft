// What a conversation's turn is told of a package update goes with it into the
// work it starts and the routine it proposes, and no guest is shown either.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ConversationTurnId } from "@werft-ai/contracts";
import { scopesForRole } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  FOLLOW_UP_CHANNEL,
  FOLLOW_UP_TEAM,
} from "@werft-ai/db/testing/follow-ups";
import { idOf, person, teamPerson } from "@werft-ai/db/testing/people";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import { callerFor, createRoutineService } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { sessionVisibleTo } from "../../../../packages/db/src/access-control/index.ts";
import { goesOnFromUpdate } from "../../../../packages/db/src/sessions/index.ts";
import { createPostgresLookAroundPosts } from "../../../../packages/db/src/surface/look-around-posts.ts";
import { createPostgresConversationRoutineProposals } from "../../../../packages/db/src/surface/routine-proposals.ts";
import { joinFixtureTeam } from "../../../../packages/db/src/testing/fixture-team.ts";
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

const tell = async (turnId: ConversationTurnId, workId: string) =>
  expect(
    await schema
      .createPostgresWorkReadStore(w.db)
      .keepForTurn(turnId, [
        { id: workId, channels: [], sources: [], staysPrivate: false },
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
      sessionVisibleTo(w.db, {
        userId,
        apiKeyId: null,
        agentIds: [w.world.agentId],
        guest: { publicIn: [w.world.conversationId], dms: true },
      } as never),
    );
  return {
    closed: opened.closed,
    fromUpdate: await goesOnFromUpdate(w.db, opened.id),
    guestSees: seen.some(({ id }) => id === opened.id),
  };
}
const CLOSED = { closed: true, fromUpdate: true, guestSees: false };
const OPEN = { closed: false, fromUpdate: false, guestSees: true };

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
  await createPostgresLookAroundPosts(w.db)(50);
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
  await createPostgresConversationRoutineProposals(w.db, {
    openForMs: async () => 86_400_000,
  }).propose(turnId);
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

test("[보안] a routine proposed by a turn told of an update is there for members alone, whoever edits it since, and any other for guests too", async () => {
  const { workspaceId, agentId } = w.world;
  const closed = await startedRoutine(await updateSession());
  const open = await startedRoutine(null);
  const [guest, member] = [
    await person(w.db, workspaceId, "member"),
    await person(w.db, workspaceId, "member"),
  ];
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
  const unused = () => {
    throw new Error("not asked");
  };
  const outside = async () => "not_member" as const;
  const service = createRoutineService({
    authorization: databasePolicy(w.db, {
      conversations: {
        privatePlaces: async () => [],
        publicPlaces: async () => [],
        placeOf: async () => null,
        isMember: async () => false,
      } as never,
      slackGuests: { enabled: async () => true },
      linkedSlack: {
        kindOf: async ({ userId }: { userId: string }) => ({
          kind: userId === idOf(guest) ? "guest" : "member",
        }),
      } as never,
    }),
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
