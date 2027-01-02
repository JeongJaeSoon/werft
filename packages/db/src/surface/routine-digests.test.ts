import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { TaskProposalId } from "@werft-ai/contracts";
import type { ChannelRoutineCreateInput } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { insertHiddenConversation } from "../conversations/hidden-conversation-rows.ts";
import type { Database } from "../queries.ts";
import {
  leaveRoutineContinue,
  takeRoutineContinue,
} from "../routines/routine-digest-writes.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import { putAway } from "../sessions/index.ts";
import { packagesRepository } from "../testing/package-sessions.ts";
import {
  type RoutineWorld,
  routineInput,
  routineWorld,
} from "../testing/routines.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { partitionedSession } from "../testing/sessions.ts";
import { endHiddenPost } from "./hidden-threads.ts";
import { routineContinueKey, routineDigestKey } from "./routine-digest-rows.ts";
import {
  createPostgresRoutineDigestStore,
  routineContinueLine,
} from "./routine-digests.ts";
import { slackSessionPurgeParticipation } from "./session-purge-participation.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

const NOW = Date.now();
const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000);
const HOURS = { start: minutesAgo(12 * 60), end: new Date(NOW) };
const NOT_DONE = "Summed it up.\n\nNot done: post it to the wiki";

describe("what the overnight digest reads", () => {
  let client: PGlite;
  let db: Database;
  let world: RoutineWorld;
  let releaseId: string;
  let slackAppId: string;
  /** Channel C1's, where the runs are. */
  let conversationId: string;

  beforeEach(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    world = await routineWorld(db);
    const [session] = await db
      .select({ releaseId: schema.sessions.agentReleaseId })
      .from(schema.sessions)
      .where(eq(schema.sessions.id, world.sessionId));
    releaseId = session?.releaseId as string;
    const [app] = await db
      .select({ id: schema.slackApps.id })
      .from(schema.slackApps)
      .where(eq(schema.slackApps.agentId, world.agentId));
    slackAppId = app?.id as string;
    conversationId = randomUUID();
    const channel = {
      workspaceId: world.workspaceId,
      teamId: "T1",
      channelId: "C1",
    };
    await db
      .insert(schema.channelContexts)
      .values({ id: randomUUID(), ...channel });
    await db.insert(schema.conversations).values({
      id: conversationId,
      agentId: world.agentId,
      kind: "channel",
      ...channel,
    });
  }, 60_000);

  afterEach(async () => {
    await client.close();
  });

  const store = () => createPostgresRoutineDigestStore(db);
  const read = () => store().runsIn(world, HOURS);
  const runs = async () => (await read()).flatMap((channel) => channel.runs);

  const routine = async (over: Partial<ChannelRoutineCreateInput> = {}) =>
    (
      await createPostgresRoutineStore(db).create(
        routineInput(world, { nextRunAt: NOW + 3_600_000, ...over }),
      )
    ).id;

  /** A run that ended `ago` minutes before now, ten after it began. */
  async function run(
    routineId: string,
    over: { ago?: number; sessionId?: string; turnSequence?: number } = {},
  ) {
    const ago = over.ago ?? 60;
    const sessionId =
      over.sessionId ??
      (await partitionedSession(db, `digest-${randomUUID()}`, {
        principal: { ownerId: world.workspaceId },
        agentReleaseId: releaseId,
      }));
    await db
      .update(schema.sessions)
      .set({
        workspaceId: world.workspaceId,
        parentConversationId: conversationId,
      })
      .where(eq(schema.sessions.id, sessionId));
    const runId = randomUUID();
    const sequence = over.turnSequence ?? 1;
    await db.execute(sql`
      INSERT INTO routine_runs (id, routine_id, scheduled_at, state, notice_ts,
        session_id, turn_sequence, created_at, ended_at)
      VALUES (${runId}::uuid, ${routineId}::uuid,
        ${minutesAgo(ago + 10).toISOString()}::timestamptz, 'ended',
        ${`${ago}.000100`}, ${sessionId}::uuid, ${sequence},
        ${minutesAgo(ago + 10).toISOString()}::timestamptz,
        ${minutesAgo(ago).toISOString()}::timestamptz)`);
    const turn = {
      requesterKind: "routine" as const,
      requesterId: routineId,
      status: "completed" as const,
      startedAt: minutesAgo(ago + 10),
      endedAt: minutesAgo(ago),
    };
    const kept = await db
      .update(schema.turns)
      .set(turn)
      .where(
        sql`${schema.turns.sessionId} = ${sessionId}::uuid AND ${schema.turns.sequence} = ${sequence}`,
      )
      .returning({ id: schema.turns.id });
    if (kept.length === 0) {
      await db
        .insert(schema.turns)
        .values({ sessionId, sequence, message: "work", ...turn });
    }
    return { runId, sessionId, ago };
  }

  const usage = async (
    sessionId: string,
    ago: number,
    costUsd: number,
    pricedBy: "table" | "unknown" = "table",
  ) => {
    const attemptId = randomUUID();
    await db.insert(schema.attempts).values({
      id: attemptId,
      sessionId,
      executionId: randomUUID(),
      leaseEpoch: ago,
      executionGeneration: 0,
      authRevision: 0,
      state: "exited",
      leaseExpiresAt: minutesAgo(ago),
    });
    await db.insert(schema.providerUsage).values({
      exchangeId: randomUUID(),
      sessionId,
      attemptId,
      model: "claude-sonnet-5",
      inputTokens: 100,
      outputTokens: 20,
      cacheCreationInputTokens: 3,
      cacheCreation1hInputTokens: 0,
      cacheReadInputTokens: 1_000,
      estimated: false,
      costUsd,
      pricedBy,
      recordedAt: minutesAgo(ago),
    });
  };

  const reply = (
    sessionId: string,
    text: string,
    over: {
      turn?: number;
      channelId?: string;
      tail?: string;
      status?: "sent" | "pending" | "failed";
    } = {},
  ) =>
    db.insert(schema.slackOutbox).values({
      id: randomUUID(),
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      slackAppId,
      installationId: world.installationId,
      kind: "reply",
      channelId: over.channelId ?? "C1",
      threadTs: "60.000100",
      sessionId,
      body: {
        text: `${text}${over.tail ?? ""}`,
        ...(over.tail !== undefined && { tail: over.tail }),
      },
      dedupeKey: randomUUID(),
      status: over.status ?? "sent",
      slackTs: (over.status ?? "sent") === "sent" ? `${Math.random()}` : null,
      sourcesTurn: over.turn ?? 1,
    });

  const user = async (displayName = "someone") => {
    const id = randomUUID();
    await db
      .insert(schema.users)
      .values({ id, email: `${id}@example.com`, displayName });
    return id;
  };

  const refusal = (sessionId: string, ago: number) =>
    db.insert(schema.noApproverNotices).values({
      sessionId,
      requestId: randomUUID(),
      notedAt: minutesAgo(ago),
    });

  const share = (sessionId: string, scope: string) =>
    db
      .insert(schema.sessionShares)
      .values({
        sessionId,
        ownerId: world.workspaceId,
        workspaceId: world.workspaceId,
        scope,
      })
      .onConflictDoUpdate({
        target: schema.sessionShares.sessionId,
        set: { scope },
      });

  /** Whether anyone may use the agent, or some of its people alone. */
  const usable = (scope: "workspace" | "private") =>
    db
      .insert(schema.agentUsage)
      .values({
        agentId: world.agentId,
        workspaceId: world.workspaceId,
        scope,
      })
      .onConflictDoUpdate({
        target: schema.agentUsage.agentId,
        set: { scope },
      });

  /** Whether the digest telling of the run goes out in the channel. */
  const goesTo = async (channelId: string, runId: string) => {
    const outbox = createPostgresSlackOutboxStore(db);
    const id = await digest(new Date(NOW), channelId, [runId]);
    const [row] = await outbox.claim({ limit: 10, leaseMs: 30_000 });
    const began = row && (await outbox.beginSend(row));
    await db.delete(schema.slackOutbox).where(eq(schema.slackOutbox.id, id));
    return typeof began === "object";
  };

  test("a run's answer as it went up without Werft's lines, its time, its pull request and what its turns cost", async () => {
    const routineId = await routine({ name: "weekly report" });
    const { runId, sessionId } = await run(routineId);
    await reply(sessionId, "Working on it.", { turn: 0 });
    await reply(sessionId, "All 3 passed.", { tail: "\n\n_Werft: 2 files_" });
    await reply(sessionId, "Elsewhere.", { channelId: "C2" });
    await usage(sessionId, 65, 0.25);
    await usage(sessionId, 62, 0.5);
    await db.insert(schema.sessionOutcomes).values({
      id: randomUUID(),
      ownerId: world.workspaceId,
      sessionId,
      type: "github_pull_request",
      url: "https://github.com/acme/app/pull/31",
      externalId: "31",
      state: "open",
      stateChangedAt: minutesAgo(61),
      createdAt: minutesAgo(61),
    });
    const [channel, ...more] = await read();
    expect(more).toEqual([]);
    expect(channel?.place).toMatchObject({
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      slackAppId,
      installationId: world.installationId,
      channelId: "C1",
    });
    expect(channel?.runs).toEqual([
      {
        runId,
        routineId,
        name: "weekly report",
        kind: "task",
        schedule: { kind: "daily", time: "09:00" as never },
        scheduledAt: minutesAgo(70),
        state: "ended",
        reason: null,
        pausedReason: null,
        startedAt: minutesAgo(70),
        endedAt: minutesAgo(60),
        post: { ts: "60.000100" },
        tokens: 2_246,
        costUsd: 0.75,
        answer: "All 3 passed.",
        refused: false,
        continued: false,
        pullRequests: [
          { number: 31, url: "https://github.com/acme/app/pull/31" },
        ],
        proposals: 0,
      },
    ]);
  });

  test("a run is of the hours its time came in, and of the channel its routine reports to", async () => {
    await run(await routine({ name: "before" }), { ago: 12 * 60 });
    await run(await routine({ name: "first" }), { ago: 11 * 60 });
    await run(await routine({ name: "elsewhere", channelId: "C2" }));
    const deleted = await routine({ name: "deleted" });
    await run(deleted);
    await client.query(
      "UPDATE routines SET state = 'deleted', deleted_at = now() WHERE id = $1",
      [deleted],
    );
    expect(
      (await read()).map(({ place, runs }) => [
        place.channelId,
        runs.map(({ name }) => name),
      ]),
    ).toEqual([
      ["C1", ["first"]],
      ["C2", ["elsewhere"]],
    ]);
    // Another workspace's asking reads nothing.
    expect(
      await store().runsIn({ ...world, workspaceId: randomUUID() }, HOURS),
    ).toEqual([]);
  });

  test("a run that updates packages says why it was skipped in its own words", async () => {
    const plain = await run(await routine());
    const updating = await routine();
    const updates = await run(updating);
    await client.query(
      "UPDATE routines SET updates_repository_id = $2 WHERE id = $1",
      [updating, await packagesRepository(db, `app-${randomUUID()}`)],
    );
    const said = async (reason: string) => {
      await client.query(
        "UPDATE routine_runs SET state = 'skipped', reason = $1",
        [reason],
      );
      const read = new Map(
        (await runs()).map((one) => [one.runId, one.reason]),
      );
      return [read.get(plain.runId), read.get(updates.runId)];
    };
    expect(await said("sharing_unconfirmed")).toEqual([
      "sharing_unconfirmed",
      "channel_guests",
    ]);
    expect(await said("source_unreadable")).toEqual([
      "source_unreadable",
      "packages_unread",
    ]);
  });

  test("a cost with a part of no known price is not known; what a person asked of the session after the run is not the run's", async () => {
    const { sessionId } = await run(await routine());
    await usage(sessionId, 65, 0.25);
    await db.insert(schema.turns).values({
      sessionId,
      sequence: 2,
      message: "and another thing",
      status: "completed",
      requesterKind: "user",
      requesterId: randomUUID(),
      startedAt: minutesAgo(30),
      endedAt: minutesAgo(20),
    });
    await usage(sessionId, 25, 9);
    await reply(sessionId, "The run's.");
    await reply(sessionId, "The person's.", { turn: 2 });
    expect(await runs()).toMatchObject([
      { tokens: 1_123, costUsd: 0.25, answer: "The run's." },
    ]);
    await usage(sessionId, 64, 0, "unknown");
    expect(await runs()).toMatchObject([{ tokens: 2_246, costUsd: null }]);
  });

  test("a routine with a run in a session that not everyone in the channel may read is left out whole", async () => {
    const kept = await routine({ name: "kept" });
    await run(kept);
    const narrowed = await routine({ name: "narrowed" });
    await run(narrowed, { ago: 120 });
    const { sessionId } = await run(narrowed);
    const names = async () => (await runs()).map(({ name }) => name);
    for (const [scope, seen] of [
      ["workspace", ["narrowed", "kept", "narrowed"]],
      ["private_channel", ["narrowed", "kept", "narrowed"]],
      ["private", ["kept"]],
      ["team", ["kept"]],
    ] as const) {
      await share(sessionId, scope);
      expect((await names()).sort()).toEqual([...seen].sort());
    }
  });

  test("a run whose work moved to a private channel's code channel is left out, from the digest and from the lines", async () => {
    const { sessionId } = await run(await routine());
    await reply(sessionId, NOT_DONE);
    await refusal(sessionId, 65);
    const counts = async () => [
      (await runs()).length,
      (await store().leftUndone(10)).length,
    ];
    expect(await counts()).toEqual([1, 1]);
    await db.insert(schema.codeChannels).values({
      id: randomUUID(),
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      sessionId,
      installationId: world.installationId,
      originLinkId: randomUUID(),
      originChannelId: "C1",
      originThreadTs: "60.000100",
      originPrivate: true,
      requestedSlackUserId: "U1",
      locale: "en",
      state: "open",
      channelId: "CCODE",
      conversationId: randomUUID(),
      linkId: randomUUID(),
      openedAt: new Date(),
    });
    expect(await counts()).toEqual([0, 0]);
  });

  test("a look-around run that watched another channel is of the agent's home channel, and of none without one or from a private channel", async () => {
    const { runId, sessionId } = await run(
      await routine({
        kind: "look_around",
        sources: [
          { id: randomUUID(), kind: "issues", repositoryId: randomUUID() },
        ],
      }),
    );
    const places = async () =>
      (await read()).map(({ place }) => place.channelId);
    const madeIn = (kind: string | null) =>
      client.query(
        "UPDATE surface_bindings SET surface_kind = $1, status = $2 WHERE external_surface_id = 'C1'",
        // One of a kind not known is not ready.
        [kind, kind === null ? "pending_approval" : "ready"],
      );
    for (const [kind, told] of [
      ["private_channel", ["C1"]],
      [null, []],
      ["public_channel", ["C1"]],
    ] as const) {
      await madeIn(kind);
      expect([kind, await places()]).toEqual([kind, [...told]]);
    }
    await client.query(
      "INSERT INTO look_around_channels (run_id, source_id, channel_id) VALUES ($1, $2, 'C2')",
      [runId, randomUUID()],
    );
    expect(await places()).toEqual([]);
    await db.insert(schema.surfaceBindings).values({
      id: randomUUID(),
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      surface: "slack",
      installationId: world.installationId,
      externalSurfaceId: "CHOME",
      surfaceKind: "public_channel",
      mode: "on",
      status: "ready",
      home: true,
      ceilingActions: [],
      ceilingDisclosure: "summary",
    });
    expect(await places()).toEqual(["CHOME"]);
    // Its first line is in the routine's channel, not in this one.
    expect(await runs()).toMatchObject([{ post: null }]);
    await share(sessionId, "private_channel");
    expect(await places()).toEqual([]);
    await share(sessionId, "workspace");
    await usable("private");
    expect([await places(), await goesTo("CHOME", runId)]).toEqual([[], false]);
    await usable("workspace");
    expect(await goesTo("CHOME", runId)).toBe(true);

    // Told there while its own channel is known to be public, as the digest
    // is made and as it goes, with a session or without.
    const outbox = createPostgresSlackOutboxStore(db);
    const goes = async (whenClaimed: () => Promise<unknown>) => {
      await digest(new Date(NOW), "CHOME", [runId]);
      const [row] = await outbox.claim({ limit: 10, leaseMs: 30_000 });
      await whenClaimed();
      const began = row && (await outbox.beginSend(row));
      await db.delete(schema.slackOutbox);
      return typeof began === "object";
    };
    for (const session of ["with", "without"]) {
      if (session === "without") {
        await client.query(
          "UPDATE routine_runs SET state = 'skipped', reason = 'unchanged', session_id = NULL, turn_sequence = NULL WHERE id = $1",
          [runId],
        );
      }
      for (const kind of ["public_channel", "private_channel", null]) {
        const told = kind === "public_channel";
        await madeIn(kind);
        expect([
          session,
          kind,
          await places(),
          await goes(async () => {}),
        ]).toEqual([session, kind, told ? ["CHOME"] : [], told]);
        await madeIn("public_channel");
        expect([session, kind, await goes(() => madeIn(kind))]).toEqual([
          session,
          kind,
          told,
        ]);
      }
    }
  });

  test("the names people of the workspace have in Werft, of accounts linked in the install's own team", async () => {
    const link = async (
      name: string,
      externalUserId: string,
      over: { externalTenant?: string; status?: "revoked" } = {},
    ) =>
      db.insert(schema.linkedAccounts).values({
        id: randomUUID(),
        workspaceId: world.workspaceId,
        userId: await user(name),
        provider: "slack",
        externalTenant: "T1",
        externalUserId,
        verifiedVia: "slack_oidc",
        verifiedAt: new Date(),
        ...over,
        ...(over.status && {
          revokedAt: new Date(),
          revokedReason: "unlinked" as const,
        }),
      });
    await link("Kim", "U1");
    await link("Lee", "U2", { externalTenant: "T2" });
    await link("Park", "U3", { status: "revoked" });
    await link("mail@example.com", "U4");
    await link("Choi", "U5");
    expect(
      await store().namesOf(world, ["U1", "U2", "U3", "U4", "U9"]),
    ).toEqual(
      new Map([
        ["U1", "Kim"],
        ["U4", "mail"],
      ]),
    );
    expect(await store().namesOf(world, [])).toEqual(new Map());
  });

  test("a proposal read from a thread an owner hid since is not counted", async () => {
    const { runId } = await run(await routine());
    for (const ts of ["70.000100", "70.000200"]) {
      const proposalId = randomUUID() as TaskProposalId;
      await db.insert(schema.taskProposals).values({
        id: proposalId,
        workspaceId: world.workspaceId,
        agentId: world.agentId,
        sourceKind: "look_around",
        routineRunId: runId,
        targetKey: ts as never,
        draft: { goal: "g", doneWhen: "d", repository: null },
        state: "open",
        expiresAt: new Date(NOW + 3_600_000),
      });
      await db.insert(schema.taskProposalSources).values({
        proposalId,
        workspaceId: world.workspaceId,
        teamId: "T1",
        channelId: "C1",
        ts,
      });
      await db.insert(schema.slackOutbox).values({
        id: randomUUID(),
        workspaceId: world.workspaceId,
        agentId: world.agentId,
        slackAppId,
        installationId: world.installationId,
        kind: "routine_notice",
        channelId: "C1",
        threadTs: "",
        body: { text: "card" },
        dedupeKey: `look_around_proposal:${proposalId}`,
        status: "sent",
        slackTs: `${ts}1`,
      });
    }
    expect((await runs()).map(({ proposals }) => proposals)).toEqual([2]);
    await insertHiddenConversation(db, {
      id: randomUUID(),
      workspaceId: world.workspaceId,
      sessionId: null,
      topicId: randomUUID(),
      thread: { teamId: "T1", channelId: "C1", threadTs: "70.000100" },
      reason: "mistake",
      userId: null,
      saw: false,
      at: new Date(),
    });
    expect((await runs()).map(({ proposals }) => proposals)).toEqual([1]);
  });

  test("a hidden or narrowed session's routine is left out, from the digest and from the lines about undone work", async () => {
    const { sessionId } = await run(await routine());
    await reply(sessionId, NOT_DONE);
    await refusal(sessionId, 65);
    expect(await runs()).toHaveLength(1);
    expect(await store().leftUndone(10)).toHaveLength(1);
    await share(sessionId, "private");
    expect(await store().leftUndone(10)).toEqual([]);
    await share(sessionId, "workspace");
    expect(await store().leftUndone(10)).toHaveLength(1);
    await seedSessionCleanup(db, {
      sessionId,
      workspaceId: world.workspaceId,
      state: "deleted",
    });
    expect(await runs()).toEqual([]);
    expect(await store().leftUndone(10)).toEqual([]);
  });

  test("[보안] a run is told in the channel it ran in whoever may use its agent, and in any other only while anyone may", async () => {
    const routineId = await routine();
    const { runId, sessionId } = await run(routineId);
    await reply(sessionId, NOT_DONE);
    await refusal(sessionId, 65);
    const told = async (channelId: string) => [
      (await read()).map(({ place }) => place.channelId),
      (await store().leftUndone(10)).length,
      await goesTo(channelId, runId),
    ];
    await usable("private");
    expect(await told("C1")).toEqual([["C1"], 1, true]);
    // A routine that reports elsewhere now: the run is still of C1.
    await client.query("UPDATE routines SET channel_id = 'C2' WHERE id = $1", [
      routineId,
    ]);
    expect(await told("C2")).toEqual([[], 0, false]);
    await usable("workspace");
    // Its answer is up in C1, so there is none to go on from in C2.
    expect(await told("C2")).toEqual([["C2"], 0, true]);
    expect(await runs()).toMatchObject([{ answer: null }]);
  });

  test("[보안] a run of handed work is told only where the session it came from is open to them too", async () => {
    const giver = await run(await routine(), { ago: 24 * 60 });
    const { runId, sessionId } = await run(await routine());
    await reply(sessionId, NOT_DONE);
    await refusal(sessionId, 65);
    await db
      .update(schema.sessions)
      .set({ handedFromSessionId: giver.sessionId })
      .where(eq(schema.sessions.id, sessionId));
    const told = async () => [
      (await runs()).length,
      (await store().leftUndone(10)).length,
      await goesTo("C1", runId),
    ];
    expect(await told()).toEqual([1, 1, true]);
    await share(giver.sessionId, "private");
    expect(await told()).toEqual([0, 0, false]);
    await share(giver.sessionId, "workspace");
    expect(await told()).toEqual([1, 1, true]);
    await seedSessionCleanup(db, {
      sessionId: giver.sessionId,
      workspaceId: world.workspaceId,
      state: "deleted",
    });
    expect(await told()).toEqual([0, 0, false]);
  });

  test("[보안] a run with no answer up in the channel is told without its session's title or a word its agent wrote", async () => {
    const { runId, sessionId } = await run(await routine({ name: "nightly" }));
    await db
      .update(schema.sessions)
      .set({ title: "A session title" })
      .where(eq(schema.sessions.id, sessionId));
    await refusal(sessionId, 65);
    await reply(sessionId, "Words that wait.", { status: "pending" });
    await reply(sessionId, "Words that failed.", { status: "failed" });
    await reply(sessionId, "Words of elsewhere.", { channelId: "C2" });
    for (const [state, reason] of [
      ["ended", null],
      ["failed", "failed"],
    ] as const) {
      await client.query(
        "UPDATE routine_runs SET state = $2, reason = $3 WHERE id = $1",
        [runId, state, reason],
      );
      const told = await runs();
      expect(told).toMatchObject([
        { name: "nightly", state, reason, answer: null },
      ]);
      expect(JSON.stringify(told)).not.toMatch(/Words|session title/);
    }
    expect(await store().leftUndone(10)).toEqual([]);
  });

  test("[보안] a run whose source message was deleted has no answer to tell of, and what was made of it before does not go out", async () => {
    const { runId, sessionId } = await run(await routine());
    await reply(sessionId, "Built on a deleted message.");
    expect(await goesTo("C1", runId)).toBe(true);
    const deletedAt = (ago: string) =>
      client.query(
        "UPDATE sessions SET source_deleted_at = now() - $2::interval WHERE id = $1",
        [sessionId, ago],
      );
    await deletedAt("0 minutes");
    expect(await runs()).toMatchObject([{ answer: null }]);
    expect(await goesTo("C1", runId)).toBe(false);
    // Made after it: there was nothing of it to hold.
    await deletedAt("5 minutes");
    expect(await goesTo("C1", runId)).toBe(true);
  });

  test("a run that was refused a call in its own turns, and has its answer up, is told of once under it", async () => {
    const { runId, sessionId } = await run(await routine());
    await reply(sessionId, NOT_DONE);
    // The same words of a run that was refused nothing are just its words.
    expect(await store().leftUndone(10)).toEqual([]);
    await refusal(sessionId, 65);
    // One that says so before its last line, or says no work, takes no place.
    for (const [text, places] of [
      [`${NOT_DONE}\nAll is well.`, 0],
      ["Not done: ", 0],
      ["*Not done:* post it\n", 1],
      [NOT_DONE, 1],
    ] as const) {
      await db.delete(schema.slackOutbox);
      await reply(sessionId, text);
      expect([text, (await store().leftUndone(10)).length]).toEqual([
        text,
        places,
      ]);
    }
    const [left, ...more] = await store().leftUndone(10);
    expect(more).toEqual([]);
    expect(left).toMatchObject({
      runId,
      threadTs: "60.000100",
      answer: NOT_DONE,
      place: { channelId: "C1", agentId: world.agentId },
      membersOnly: false,
    });
    await share(sessionId, "private");
    expect(await store().leftUndone(10)).toEqual([]);
    await share(sessionId, "workspace");
    await line(runId, sessionId);
    expect(await store().leftUndone(10)).toEqual([]);
  });

  test("[보안] a routine told of an update has its undone work told of to members alone, where it ran; a look-around's runs are of the home channel", async () => {
    const task = await routine();
    const rounds = await routine({
      kind: "look_around",
      sources: [
        { id: randomUUID(), kind: "issues", repositoryId: randomUUID() },
      ],
    });
    const { runId, sessionId } = await run(task);
    await reply(sessionId, NOT_DONE);
    await refusal(sessionId, 65);
    const looked = await run(rounds);
    await db.insert(schema.surfaceBindings).values({
      id: randomUUID(),
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      surface: "slack",
      installationId: world.installationId,
      externalSurfaceId: "CHOME",
      surfaceKind: "public_channel",
      mode: "on",
      status: "ready",
      home: true,
      ceilingActions: [],
      ceilingDisclosure: "summary",
    });
    const told = async () => [
      (await store().leftUndone(10)).map((left) => [
        left.runId,
        left.place.channelId,
        left.membersOnly,
      ]),
      Object.fromEntries(
        (await read()).flatMap((at) =>
          at.runs.map((one) => [one.runId, at.place.channelId]),
        ),
      ),
    ];
    expect(await told()).toEqual([
      [[runId, "C1", false]],
      { [runId]: "C1", [looked.runId]: "C1" },
    ]);
    await client.query("UPDATE routines SET told_updates = $1::jsonb", [
      JSON.stringify([
        { work_id: randomUUID(), channel_ids: [], told_words: true },
      ]),
    ]);
    expect(await told()).toEqual([
      [[runId, "C1", true]],
      { [runId]: "C1", [looked.runId]: "CHOME" },
    ]);
  });

  test("a call refused outside the run's own turns is not the run's", async () => {
    const { sessionId } = await run(await routine());
    await reply(sessionId, NOT_DONE);
    await refusal(sessionId, 5);
    expect(await store().leftUndone(10)).toEqual([]);
    expect(await runs()).toMatchObject([{ refused: false }]);
  });

  /** The line about the run's undone work, as Slack has it. */
  const line = (
    runId: string,
    sessionId: string,
    status: "sent" | "pending" = "sent",
  ) =>
    db.insert(schema.slackOutbox).values({
      id: randomUUID(),
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      slackAppId,
      installationId: world.installationId,
      kind: "routine_notice",
      channelId: "C1",
      threadTs: "60.000100",
      sessionId: null,
      body: {
        tells: "routine.not_done",
        text: `Not done: ${sessionId}`,
        continue_run_id: runId,
      },
      dedupeKey: routineContinueKey(runId),
      status,
      ...(status === "sent" && { slackTs: "61.000100" }),
    });

  test("one person continues a run: a second is refused, the first may ask again, and one given back is anyone's", async () => {
    const { runId, sessionId } = await run(await routine());
    expect(await routineContinueLine(db, runId)).toBeNull();
    await line(runId, sessionId);
    expect(await routineContinueLine(db, runId)).toMatchObject({
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      sessionId,
      channelId: "C1",
      threadTs: "60.000100",
      ts: "61.000100",
    });
    const [one, two] = [await user(), await user()];
    expect(await takeRoutineContinue(db, runId, one)).toBe(true);
    expect(await takeRoutineContinue(db, runId, two)).toBe(false);
    expect(await takeRoutineContinue(db, runId, one)).toBe(true);
    expect(await runs()).toMatchObject([{ continued: true }]);
    await leaveRoutineContinue(db, runId, two);
    expect(await takeRoutineContinue(db, runId, two)).toBe(false);
    await leaveRoutineContinue(db, runId, one);
    expect(await takeRoutineContinue(db, runId, two)).toBe(true);
  });

  /** The digest of the channel on the day, as it waits to go out. */
  const digest = async (day: Date, channelId = "C1", runIds: string[] = []) => {
    const id = randomUUID();
    await db.insert(schema.slackOutbox).values({
      id,
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      slackAppId,
      installationId: world.installationId,
      kind: "routine_notice",
      channelId,
      threadTs: "",
      sessionId: null,
      body: {
        tells: "routine.digest",
        text: "What the run said.",
        run_ids: runIds,
      },
      dedupeKey: routineDigestKey(
        { ...world, channelId },
        day.toISOString().slice(0, 10),
      ),
    });
    return id;
  };
  const kept = async () =>
    (await db.select({ id: schema.slackOutbox.id }).from(schema.slackOutbox))
      .map(({ id }) => id)
      .sort();

  test("a session's purge takes the line and the digests that tell of its runs, and leaves the others", async () => {
    const { runId, sessionId } = await run(await routine());
    const other = await run(await routine());
    await line(runId, sessionId);
    const day = 24 * 60;
    await db.insert(schema.surfaceBindings).values({
      id: randomUUID(),
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      surface: "slack",
      installationId: world.installationId,
      externalSurfaceId: "C2",
      surfaceKind: "public_channel",
      mode: "on",
      status: "ready",
      ceilingActions: [],
      ceilingDisclosure: "summary",
    });
    /** A digest that is up in Slack at `ts`. */
    const up = async (ts: string, ...of: Parameters<typeof digest>) => {
      const id = await digest(...of);
      await db
        .update(schema.slackOutbox)
        .set({ status: "sent", slackTs: ts })
        .where(eq(schema.slackOutbox.id, id));
      return id;
    };
    // Its own, with another's or alone, in a channel its agent is not in too.
    await up("62.000100", new Date(NOW), "C1", [other.runId, runId]);
    await up("62.000200", new Date(NOW), "C9", [runId]);
    await up("62.000300", minutesAgo(-40 * day), "C1", [runId]);
    await digest(minutesAgo(40 * day), "C9", [runId, other.runId]);
    const stay = [
      await up("64.000100", minutesAgo(day), "C1", [other.runId]),
      await up("64.000200", minutesAgo(-day), "C1", [other.runId]),
      await up("64.000300", new Date(NOW), "C2", [other.runId]),
    ];
    await line(other.runId, other.sessionId);
    const [otherLine] = await db
      .update(schema.slackOutbox)
      .set({ slackTs: "63.000100" })
      .where(eq(schema.slackOutbox.dedupeKey, routineContinueKey(other.runId)))
      .returning({ id: schema.slackOutbox.id });
    expect(
      await slackSessionPurgeParticipation.clear(db, {
        sessionId,
        turnIds: [],
      }),
    ).toBe(5);
    expect(await kept()).toEqual([...stay, otherLine?.id as string].sort());
    // What is up in Slack of them comes down there too.
    expect(
      (
        await client.query<{ ts: string; says: string | null }>(
          "SELECT ts, says FROM slack_post_removals ORDER BY ts",
        )
      ).rows,
    ).toEqual([
      { ts: "61.000100", says: null },
      { ts: "62.000100", says: null },
      { ts: "62.000200", says: null },
      { ts: "62.000300", says: null },
    ]);
  });

  test("a digest or a line goes out only while everyone in its channel may open the runs it tells of", async () => {
    const outbox = createPostgresSlackOutboxStore(db);
    const told = async () => {
      const { runId, sessionId } = await run(await routine());
      const other = await run(await routine());
      return { sessionId, runIds: [other.runId, runId] };
    };
    const ways = {
      digest: (runIds: string[]) => digest(new Date(NOW), "C1", runIds),
      line: async (runIds: string[]) => {
        await line(runIds[1] as string, "x", "pending");
      },
    };
    for (const [name, write] of Object.entries(ways)) {
      for (const narrowed of ["never", "before the claim", "after it"]) {
        const { sessionId, runIds } = await told();
        await write(runIds);
        if (narrowed === "before the claim") await share(sessionId, "private");
        const [row] = await outbox.claim({ limit: 10, leaseMs: 30_000 });
        if (narrowed === "after it") await share(sessionId, "private");
        const goes =
          row !== undefined &&
          typeof (await outbox.beginSend(row)) === "object";
        expect([name, narrowed, row !== undefined, goes]).toEqual([
          name,
          narrowed,
          narrowed !== "before the claim",
          narrowed === "never",
        ]);
        await db.delete(schema.slackOutbox);
      }
    }
  });

  test("a digest that tells of a run hidden since does not go out; one that tells of others does", async () => {
    const { runId, sessionId } = await run(await routine());
    const other = await run(await routine());
    const before = await digest(new Date(NOW), "C1", [other.runId, runId]);
    expect(await endHiddenPost(db, before)).toBe(false);
    const hiddenId = randomUUID();
    await insertHiddenConversation(db, {
      id: hiddenId,
      workspaceId: world.workspaceId,
      sessionId: sessionId as never,
      topicId: null,
      thread: null,
      reason: "other",
      userId: await user(),
      saw: true,
      at: new Date(),
    });
    await putAway(db, {
      cause: "person_hid",
      hiddenId,
      sessions: [{ sessionId, relation: "own" }],
    });
    const without = await digest(new Date(NOW + 24 * 3_600_000), "C1", [
      other.runId,
    ]);
    expect(await endHiddenPost(db, without)).toBe(false);
    expect(await endHiddenPost(db, before)).toBe(true);
  });

  test("the digests that are on, and until when each is dealt with", async () => {
    await db.insert(schema.agentRoutineDigests).values({
      agentId: world.agentId,
      workspaceId: world.workspaceId,
      enabled: false,
      startsAt: "20:00",
      endsAt: "09:00",
      timeZone: "Asia/Seoul",
      handledAt: minutesAgo(600),
    });
    expect(await store().on()).toEqual([]);
    await db.update(schema.agentRoutineDigests).set({ enabled: true });
    const on = {
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      startsAt: "20:00",
      endsAt: "09:00",
      timeZone: "Asia/Seoul",
    };
    expect(await store().on()).toEqual([{ ...on, handledAt: minutesAgo(600) }]);
    await store().handled(world.agentId, minutesAgo(5));
    // Never back: a change of the setting may have moved it on.
    await store().handled(world.agentId, minutesAgo(50));
    expect(await store().on()).toEqual([{ ...on, handledAt: minutesAgo(5) }]);
    const by = await user();
    await client.query(
      "UPDATE agents SET status = 'archived', deleted_at = now(), deleted_by = $2 WHERE id = $1",
      [world.agentId, by],
    );
    expect(await store().on()).toEqual([]);
  });
});
