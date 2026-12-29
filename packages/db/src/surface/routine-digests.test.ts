import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { TaskProposalId } from "@werft-ai/contracts";
import type { RoutineCreateInput } from "@werft-ai/platform";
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
import { hideSessions } from "../sessions/index.ts";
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
  }, 60_000);

  afterEach(async () => {
    await client.close();
  });

  const store = () => createPostgresRoutineDigestStore(db);
  const read = () => store().runsIn(world, HOURS);
  const runs = async () => (await read()).flatMap((channel) => channel.runs);

  const routine = async (over: Partial<RoutineCreateInput> = {}) =>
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
        principal: { ownerId: randomUUID() },
        agentReleaseId: releaseId,
      }));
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
    over: { turn?: number; channelId?: string; tail?: string } = {},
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
      status: "sent",
      slackTs: `${Math.random()}`,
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
    client.query("UPDATE sessions SET handed_share_scope = $2 WHERE id = $1", [
      sessionId,
      scope,
    ]);

  test("a run's answer as it went up without Werft's lines, its time, its pull request and what its turns cost", async () => {
    const routineId = await routine({ name: "weekly report" });
    const { runId, sessionId } = await run(routineId);
    await reply(sessionId, "Working on it.", { turn: 0 });
    await reply(sessionId, "All 3 passed.", { tail: "\n\n_Werft: 2 files_" });
    await reply(sessionId, "Elsewhere.", { channelId: "C2" });
    await usage(sessionId, 65, 0.25);
    await usage(sessionId, 62, 0.5);
    await db.insert(schema.pullRequests).values({
      sessionId,
      url: "https://github.com/acme/app/pull/31",
      number: 31,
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
    for (const kind of ["private_channel", null, "public_channel"]) {
      await madeIn(kind);
      expect([kind, await places()]).toEqual([kind, ["C1"]]);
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

  test("a run whose source message was deleted has no answer to tell of", async () => {
    const { sessionId } = await run(await routine());
    await reply(sessionId, "Built on a deleted message.");
    await client.query(
      "UPDATE sessions SET source_deleted_at = now() WHERE id = $1",
      [sessionId],
    );
    expect(await runs()).toMatchObject([{ answer: null }]);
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
    });
    await share(sessionId, "private");
    expect(await store().leftUndone(10)).toEqual([]);
    await share(sessionId, "workspace");
    await line(runId, sessionId);
    expect(await store().leftUndone(10)).toEqual([]);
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
      body: { text: `Not done: ${sessionId}`, continue_run_id: runId },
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
      body: { text: "What the run said.", run_ids: runIds },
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
    await digest(new Date(NOW));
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
    await digest(new Date(NOW), "CHOME");
    const stay = [
      await digest(minutesAgo(5 * 24 * 60)),
      await digest(new Date(NOW), "C2"),
    ];
    await line(other.runId, other.sessionId);
    const [otherLine] = await db
      .select({ id: schema.slackOutbox.id })
      .from(schema.slackOutbox)
      .where(eq(schema.slackOutbox.dedupeKey, routineContinueKey(other.runId)));
    expect(
      await slackSessionPurgeParticipation.clear(db, {
        sessionId,
        turnIds: [],
      }),
    ).toBe(3);
    expect(await kept()).toEqual([...stay, otherLine?.id as string].sort());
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
    await hideSessions(db, hiddenId, [{ sessionId, relation: "own" }]);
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
