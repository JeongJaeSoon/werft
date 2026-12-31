import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { routineNoticeText, type UserLocale } from "@werft-ai/contracts";
import type {
  RoutineRecord,
  RoutineRunPlace,
  RoutineRunRecord,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import {
  type RoutineWorld,
  routineInput,
  routineWorld,
} from "../testing/routines.ts";
import {
  createPostgresRoutineBudgetLines,
  createPostgresRoutinePausedLines,
  createPostgresRoutineRunLines,
  createPostgresRoutineRunNotices,
  routineBudgetShortKey,
  routinePausedKey,
  routinePauseMentions,
} from "./routine-run-notices.ts";
import { createPostgresScheduledWork } from "./scheduled-work.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

describe("a routine's pause line", () => {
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

  /** A live member of the workspace, with a Slack account in `team` unless null. */
  const member = async (
    slackUserId: string,
    link: { team: string; status?: "active" | "stale" } | null = {
      team: "T1",
    },
  ) => {
    const userId = randomUUID();
    await client.query(
      "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'person')",
      [userId, `${userId}@example.invalid`],
    );
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
      [world.workspaceId, userId],
    );
    if (link !== null) {
      await client.query(
        "INSERT INTO linked_accounts (id, workspace_id, user_id, provider, external_tenant, external_user_id, status, verified_via, verified_at) VALUES ($1, $2, $3, 'slack', $4, $5, $6, 'slack_oidc', now())",
        [
          randomUUID(),
          world.workspaceId,
          userId,
          link.team,
          slackUserId,
          link.status ?? "active",
        ],
      );
    }
    return userId;
  };
  const admin = (userId: string) =>
    client.query(
      "INSERT INTO agent_admins (workspace_id, agent_id, user_id) VALUES ($1, $2, $3)",
      [world.workspaceId, world.agentId, userId],
    );
  const inManagingTeam = async (userId: string, removed = false) => {
    await client.query(
      `INSERT INTO member_team_members (id, workspace_id, team_id, user_id, removed_at, role)
       SELECT $1, $2, a.managing_team_id, $3, CASE WHEN $4 THEN now() END, 'manager'
       FROM agents a WHERE a.id = $5`,
      [randomUUID(), world.workspaceId, userId, removed, world.agentId],
    );
  };

  const routineMadeBy = (createdByUserId: string | null) =>
    createPostgresRoutineStore(db).create(
      routineInput(world, { createdByUserId }),
    );

  test("calls the maker and every manager of the agent, the people in its managing team among them, once each", async () => {
    const maker = await member("U0MAKER");
    await admin(maker);
    await inManagingTeam(maker);
    await admin(await member("U0ADMIN"));
    await inManagingTeam(await member("U0TEAM"));
    const routine = await routineMadeBy(maker);
    expect(await routinePauseMentions(db, routine)).toEqual([
      "U0ADMIN",
      "U0MAKER",
      "U0TEAM",
    ]);
  });

  test("leaves out one with no active Slack account in the routine's team, one no longer a live member, and one taken off the managing team", async () => {
    await admin(await member("U0KEPT"));
    await admin(await member("U0NOLINK", null));
    await admin(await member("U0ELSEWHERE", { team: "T2" }));
    await admin(await member("U0STALE", { team: "T1", status: "stale" }));
    const gone = await member("U0GONE");
    await admin(gone);
    await client.query(
      "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
      [gone],
    );
    await inManagingTeam(await member("U0LEFTTEAM"), true);
    const maker = await member("U0MAKERGONE");
    await client.query(
      "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
      [maker],
    );
    const routine = await routineMadeBy(maker);
    expect(await routinePauseMentions(db, routine)).toEqual(["U0KEPT"]);
  });

  test("a routine with no maker left calls its agent's managers", async () => {
    await admin(await member("U0ADMIN"));
    const routine = await routineMadeBy(null);
    expect(await routinePauseMentions(db, routine)).toEqual(["U0ADMIN"]);
  });

  test("a run the budget did not take is told of once where its runs go, naming no amount, until a run got past the budget", async () => {
    const store = createPostgresRoutineStore(db);
    const routine = await routineMadeBy(null);
    const say = createPostgresRoutineBudgetLines(
      db,
      createPostgresSlackOutboxStore(db),
    );
    const claimed = async (reason: RoutineRunRecord["reason"]) => {
      const claim = await store.claim(
        ({ routine: held }) => ({
          start: null,
          skipped: {
            at: held.nextRunAt ?? Date.now(),
            reason: reason ?? "failed",
            count: 1,
          },
          nextRunAt: (held.nextRunAt ?? Date.now()) + 1_000,
        }),
        { routineId: routine.id },
      );
      if (claim?.run == null) throw new Error("no run");
      return claim.run;
    };
    const told = async () =>
      (
        await client.query<{
          dedupe_key: string;
          channel_id: string;
          body: { tells: string; text: string };
        }>(
          "SELECT dedupe_key, channel_id, body FROM slack_outbox WHERE dedupe_key LIKE 'routine-budget-short:%' ORDER BY seq",
        )
      ).rows;

    const first = await claimed("budget_refused");
    await say(routine, first);
    await say(routine, first);
    expect(await told()).toEqual([
      {
        dedupe_key: routineBudgetShortKey(first.id),
        channel_id: "C1",
        body: expect.objectContaining({ tells: "routineBudgetShort" }),
      },
    ]);
    expect((await told())[0]?.body.text).not.toMatch(/[$\d]/);

    // A server that was down says nothing of the budget.
    await claimed("server_down");
    await say(routine, await claimed("budget_zero"));
    expect(await told()).toHaveLength(1);

    await claimed("unchanged");
    const again = await claimed("budget_refused");
    await say(routine, again);
    expect((await told()).map((line) => line.dedupe_key)).toEqual([
      routineBudgetShortKey(first.id),
      routineBudgetShortKey(again.id),
    ]);
  });

  const pausedRun = (
    routine: RoutineRecord,
    reason: RoutineRunRecord["reason"] = "budget_refused",
  ): RoutineRunRecord => ({
    id: randomUUID(),
    routineId: routine.id,
    scheduledAt: Date.now(),
    manual: false,
    state: "skipped",
    reason,
    missedCount: 0,
    noticeTs: null,
    sessionId: null,
    turnSequence: null,
    sessionTokensAtStart: null,
    sessionTokensAtEnd: null,
    endedAt: Date.now(),
  });

  const lines = async () =>
    (
      await client.query<{
        dedupe_key: string;
        kind: string;
        channel_id: string;
        thread_ts: string;
        body: {
          tells?: string;
          text: string;
          locale: UserLocale;
          mention_user_ids?: string[];
          resume_routine_id?: string;
        };
      }>(
        "SELECT dedupe_key, kind, channel_id, thread_ts, body FROM slack_outbox WHERE dedupe_key LIKE 'routine-paused:%'",
      )
    ).rows;

  test("goes once to the top of a channel routine's channel, calling the people, however often it is asked for", async () => {
    const maker = await member("U0MAKER");
    await admin(await member("U0ADMIN"));
    const made = await routineMadeBy(maker);
    const routine = { ...made, consecutiveMisses: 3 };
    const run = pausedRun(routine);
    const say = createPostgresRoutinePausedLines(
      db,
      createPostgresSlackOutboxStore(db),
    );
    await say(routine, run);
    await say(routine, run);
    const [line, ...more] = await lines();
    expect(more).toEqual([]);
    const locale = line?.body.locale ?? "en";
    expect(line).toEqual({
      dedupe_key: routinePausedKey(run.id),
      kind: "routine_notice",
      channel_id: "C1",
      thread_ts: "",
      body: {
        tells: "routinePausedMissed",
        text: routineNoticeText(locale, {
          kind: "paused_itself",
          name: routine.name,
          cause: "missed",
          count: 3,
          mentionUserIds: ["U0ADMIN", "U0MAKER"],
        }),
        locale,
        mention_user_ids: ["U0ADMIN", "U0MAKER"],
      },
    });
  });

  test("[보안] every line about a routine no guest is to know of is for members alone, but in a direct message", async () => {
    const made = await routineMadeBy(await member("U0MAKER"));
    const outbox = createPostgresSlackOutboxStore(db);
    const scheduled = createPostgresScheduledWork(db);
    const { rows: apps } = await client.query<{ id: string; release: string }>(
      `SELECT sa.id, a.active_release_id AS release
       FROM slack_apps sa JOIN agents a ON a.id = sa.agent_id`,
    );
    const place = {
      slackAppId: apps[0]?.id,
      releaseId: apps[0]?.release,
    } as RoutineRunPlace;
    for (const [change, alone] of [
      [{ closedToGuests: true }, true],
      [
        {
          closedToGuests: true,
          channelId: "D0TALK",
          threadTs: "1792700000.000900",
        },
        false,
      ],
      [{}, false],
    ] as const) {
      await client.query("DELETE FROM slack_outbox");
      const routine = { ...made, consecutiveMisses: 3, ...change };
      const run = pausedRun(routine);
      const open = { routine, run, createdByName: "Kim" };
      await createPostgresRoutineRunNotices(db, outbox)(open, place);
      const said = createPostgresRoutineRunLines(db, outbox);
      await said.serverDown(open, place, "1792800000.000100");
      await said.codeChannelHeld(open, place, "1792800000.000100", {
        sessionId: randomUUID(),
        again: false,
      });
      await createPostgresRoutinePausedLines(db, outbox)(routine, run);
      await createPostgresRoutineBudgetLines(db, outbox)(routine, run);
      // Asked for in words, and stopped by a person.
      const { workspaceId, agentId, channelId, closedToGuests } = routine;
      const [work] = await scheduled.routines(workspaceId, agentId);
      if (work === undefined) throw new Error("no routine");
      const by = { stopped: { by: "U0MAKER", at: new Date() } };
      for (const line of [{}, by]) {
        await scheduled.say(
          { workspaceId, agentId, teamId: "T1", channelId, threadTs: "" },
          { ...work, closedToGuests } as typeof work,
          { ...line, userId: null, dedupeKey: randomUUID() },
        );
      }
      const { rows } = await client.query<{ alone: boolean }>(
        "SELECT body ? 'members_only' AS alone FROM slack_outbox",
      );
      expect(rows).toEqual(Array(7).fill({ alone }));
    }
  });

  test("goes in the thread of a routine made in a thread, and with no one to call carries no mentions", async () => {
    const made = await createPostgresRoutineStore(db).create(
      routineInput(world, { threadTs: "100.000100" }),
    );
    const routine = { ...made, consecutiveMisses: 4 };
    await createPostgresRoutinePausedLines(
      db,
      createPostgresSlackOutboxStore(db),
    )(routine, pausedRun(routine));
    const [line] = await lines();
    expect(line?.thread_ts).toBe("100.000100");
    expect(line?.body.mention_user_ids).toBeUndefined();
    expect(line?.body.text).toBe(
      routineNoticeText(line?.body.locale ?? "en", {
        kind: "paused_itself",
        name: routine.name,
        cause: "missed",
        count: 4,
        mentionUserIds: [],
      }),
    );
  });

  test("goes to the top of the channel for a routine made in a thread when the run that paused it could not reach its thread", async () => {
    const made = await createPostgresRoutineStore(db).create(
      routineInput(world, { threadTs: "100.000100" }),
    );
    const routine = { ...made, consecutiveMisses: 3 };
    await createPostgresRoutinePausedLines(
      db,
      createPostgresSlackOutboxStore(db),
    )(routine, pausedRun(routine, "place_unreachable"), "thread_gone");
    const [line] = await lines();
    expect(line).toMatchObject({ channel_id: "C1", thread_ts: "" });
    const text = line?.body.text ?? "";
    expect(text).toBe(
      routineNoticeText(line?.body.locale ?? "en", {
        kind: "paused_itself",
        name: routine.name,
        cause: "thread_gone",
        count: 3,
        mentionUserIds: [],
      }),
    );
    expect(text).not.toBe(
      routineNoticeText(line?.body.locale ?? "en", {
        kind: "paused_itself",
        name: routine.name,
        cause: "missed",
        count: 3,
        mentionUserIds: [],
      }),
    );
  });

  test("goes to the top of the channel when the thread is gone, whatever skipped the run that paused it", async () => {
    const made = await createPostgresRoutineStore(db).create(
      routineInput(world, { threadTs: "100.000100" }),
    );
    const routine = { ...made, consecutiveMisses: 3 };
    await createPostgresRoutinePausedLines(
      db,
      createPostgresSlackOutboxStore(db),
    )(routine, pausedRun(routine, "previous_run_open"), "thread_gone");
    const [line] = await lines();
    expect(line).toMatchObject({ channel_id: "C1", thread_ts: "" });
  });

  test("one paused for its maker says so at the top of the channel, having missed no run yet", async () => {
    const made = await createPostgresRoutineStore(db).create(
      routineInput(world, { threadTs: "100.000100" }),
    );
    await createPostgresRoutinePausedLines(
      db,
      createPostgresSlackOutboxStore(db),
    )(made, pausedRun(made, "server_down"), "maker_unseen");
    const [line] = await lines();
    expect(line).toMatchObject({ channel_id: "C1", thread_ts: "" });
    expect(line?.body.text).toBe(
      routineNoticeText(line?.body.locale ?? "en", {
        kind: "paused_itself",
        name: made.name,
        cause: "maker_unseen",
        count: 0,
        mentionUserIds: [],
      }),
    );
  });

  test("a look-around paused for ignored runs says so at the top of the channel, counting three whatever its misses, with [Turn back on] for that routine alone", async () => {
    const maker = await member("U0MAKER");
    const made = await routineMadeBy(maker);
    const routine = { ...made, consecutiveMisses: 0 };
    await createPostgresRoutinePausedLines(
      db,
      createPostgresSlackOutboxStore(db),
    )(routine, pausedRun(routine, null), "ignored");
    const [line] = await lines();
    expect(line).toMatchObject({ channel_id: "C1", thread_ts: "" });
    expect(line?.body.resume_routine_id).toBe(routine.id);
    expect(line?.body.text).toBe(
      routineNoticeText(line?.body.locale ?? "en", {
        kind: "paused_itself",
        name: routine.name,
        cause: "ignored",
        count: 3,
        mentionUserIds: ["U0MAKER"],
      }),
    );
  });

  test("one-time routine skipped for its maker says it was skipped, not paused", async () => {
    const made = await createPostgresRoutineStore(db).create(
      routineInput(world),
    );
    const ended = { ...made, state: "ended" as const };
    await createPostgresRoutinePausedLines(
      db,
      createPostgresSlackOutboxStore(db),
    )(ended, pausedRun(ended, "place_unreachable"), "maker_unseen");
    const [line] = await lines();
    expect(line?.body.text).toBe(
      routineNoticeText(line?.body.locale ?? "en", {
        kind: "paused_itself",
        name: made.name,
        cause: "once_maker_unseen",
        count: 0,
        mentionUserIds: [],
      }),
    );
  });

  test("a place_unreachable run that did not find the thread gone keeps the plain pause words", async () => {
    const made = await createPostgresRoutineStore(db).create(
      routineInput(world, { threadTs: "100.000100" }),
    );
    const routine = { ...made, consecutiveMisses: 3 };
    await createPostgresRoutinePausedLines(
      db,
      createPostgresSlackOutboxStore(db),
    )(routine, pausedRun(routine, "place_unreachable"));
    const [line] = await lines();
    expect(line?.body.text).toBe(
      routineNoticeText(line?.body.locale ?? "en", {
        kind: "paused_itself",
        name: routine.name,
        cause: "missed",
        count: 3,
        mentionUserIds: [],
      }),
    );
  });
});
