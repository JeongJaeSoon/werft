import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  budgetMissedSaid,
  type RoutineLocalDate,
  type RoutineLocalTime,
  routineNoticeText,
  type UserLocale,
} from "@werft-ai/contracts";
import type {
  RoutinePassDeps,
  RoutineRecord,
  RoutineRunPlace,
  RoutineRunRecord,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import { agentBudgetStands } from "../testing/agent-budget.ts";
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
  routineMaker,
  routinePausedKey,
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
  const routineMadeBy = (createdByUserId: string | null) =>
    createPostgresRoutineStore(db).create(
      routineInput(world, { createdByUserId }),
    );
  const calledOf = async (maker: string | null) =>
    routineMaker(db, await routineMadeBy(maker));

  test("calls the one who made it alone, and no manager in their place where they have no active Slack account in the routine's team or left", async () => {
    await admin(await member("U0ADMIN"));
    expect(await calledOf(await member("U0MAKER"))).toBe("U0MAKER");
    const gone = await member("U0GONE");
    await client.query(
      "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
      [gone],
    );
    for (const maker of [
      await member("U0NOLINK", null),
      await member("U0ELSEWHERE", { team: "T2" }),
      await member("U0STALE", { team: "T1", status: "stale" }),
      gone,
      null,
    ]) {
      expect(await calledOf(maker)).toBeUndefined();
    }
  });

  /** The run's first line, up in Slack in `locale`. */
  const lineUp = async (
    routine: RoutineRecord,
    run: RoutineRunRecord,
    locale: UserLocale,
  ) => {
    const { rows } = await client.query<{ id: string }>(
      "SELECT id FROM slack_apps",
    );
    await createPostgresRoutineRunNotices(
      db,
      createPostgresSlackOutboxStore(db),
    )({ routine, run, createdByName: null }, {
      slackAppId: rows[0]?.id,
      releaseId: null,
    } as unknown as RoutineRunPlace);
    await client.query(
      `UPDATE slack_outbox SET status = 'sent', slack_ts = '1792800000.000100',
         body = body || jsonb_build_object('locale', $1::text)`,
      [locale],
    );
  };
  const posts = async () =>
    (
      await client.query<{ dedupe_key: string; over: string | null }>(
        "SELECT dedupe_key, body ->> 'over' AS over FROM slack_outbox ORDER BY seq",
      )
    ).rows;

  test.each([
    [false, "次の実行は予定の時刻に行います。"],
    [true, "1回だけのルーティンのため、もう実行されません。"],
  ])(
    "a run the server let pass says why on its first line, in that line's language, and posts nothing (once: %p)",
    async (once, next) => {
      const made = await routineMadeBy(null);
      const routine = {
        ...made,
        ...(once && { schedule: { ...made.schedule, kind: "once" } }),
      } as RoutineRecord;
      const run = pausedRun(routine, null);
      await lineUp(routine, run, "ja");
      // Nothing of anyone's, so who is in the channel is not asked.
      await whyNot("present", { routine, run }, "server_down");
      expect(await posts()).toEqual([
        {
          dedupe_key: `routine-run:${run.id}`,
          over: `予定の時刻から10分以内に開始できず、今回の実行をスキップしました。${next}`,
        },
      ]);
    },
  );

  const whyNot = (
    guests: "absent" | "present" | "unknown",
    ...said: Parameters<RoutinePassDeps["whyNot"]>
  ) =>
    createPostgresRoutineRunLines(db, createPostgresSlackOutboxStore(db), {
      guestsIn: async () => guests,
    }).whyNot(...said);

  test.each([
    ["ko", "이 회차는 실패했습니다. 에이전트에 관리자가 없었습니다."],
    ["en", "This run failed. The agent had no manager."],
    ["ja", "この回は失敗しました。エージェントに管理者がいませんでした。"],
  ] as const)(
    "[보안] a run that failed says the run list's reason on its first line in %s where everyone in the channel is known to be of the workspace, and nowhere else",
    async (locale, said) => {
      const routine = await routineMadeBy(null);
      const run = pausedRun(routine, null);
      await lineUp(routine, run, locale);
      for (const [guests, over] of [
        ["present", null],
        ["unknown", null],
        ["absent", said],
      ] as const) {
        await whyNot(guests, { routine, run }, "no_agent_admin");
        expect((await posts())[0]?.over).toBe(over);
      }
    },
  );

  test.each([
    "budget_refused",
    "budget_zero",
    "provider_refused",
    "failed",
  ] as const)(
    "[보안] a run's first line never gives %s as its reason",
    async (reason) => {
      const routine = await routineMadeBy(null);
      const run = pausedRun(routine, null);
      await lineUp(routine, run, "en");
      await whyNot("absent", { routine, run }, reason);
      expect((await posts())[0]?.over).toBeNull();
    },
  );

  describe("when the budget did not take a run", () => {
    beforeEach(async () => {
      await client.query(
        "UPDATE surface_bindings SET external_shared_at = now()",
      );
      await agentBudgetStands(db, world, "spent");
    });

    const say = (routine: RoutineRecord, run: RoutineRunRecord) =>
      createPostgresRoutineBudgetLines(db, createPostgresSlackOutboxStore(db))(
        routine,
        run,
      );
    /** The routine's next time, recorded as not run for `reason`. */
    const claimed = async (
      routine: RoutineRecord,
      reason: NonNullable<RoutineRunRecord["reason"]>,
    ) => {
      const claim = await createPostgresRoutineStore(db).claim(
        ({ routine: held }) => ({
          start: null,
          skipped: {
            at: held.nextRunAt ?? Date.now(),
            reason,
            count: 1,
          },
          nextRunAt: (held.nextRunAt ?? Date.now()) + 1_000,
        }),
        { routineId: routine.id },
      );
      if (claim?.run == null) throw new Error("no run");
      return claim.run;
    };
    const refuse = async (routine: RoutineRecord) => {
      const run = await claimed(routine, "budget_refused");
      await say(routine, run);
      return routineBudgetShortKey(run.id);
    };
    const routineOf = (input: Parameters<typeof routineInput>[1]) =>
      createPostgresRoutineStore(db).create(routineInput(world, input));
    const told = async () =>
      (
        await client.query<{
          dedupe_key: string;
          channel_id: string;
          thread_ts: string;
          body: {
            tells: string;
            text: string;
            locale: UserLocale;
            mention_user_ids?: string[];
          };
        }>(
          "SELECT dedupe_key, channel_id, thread_ts, body FROM slack_outbox WHERE dedupe_key LIKE 'routine-budget-short:%' ORDER BY seq",
        )
      ).rows;
    const keys = async () => (await told()).map((line) => line.dedupe_key);

    test("its channel is told once for all the agent's routines there, until one got past the budget and is stopped by it anew", async () => {
      const routine = await routineMadeBy(await member("U0MAKER"));
      const other = await routineOf({ name: "friday report" });
      const first = await claimed(routine, "budget_refused");
      await say(routine, first);
      await say(routine, first);
      expect(await told()).toEqual([
        {
          dedupe_key: routineBudgetShortKey(first.id),
          channel_id: "C1",
          thread_ts: "",
          // No one is called, and no amount is named.
          body: {
            tells: "routineBudgetShort",
            text: budgetMissedSaid("en", {
              work: "routine",
              name: routine.name,
              why: "spent",
            }).text,
            locale: "en",
          },
        },
      ]);

      // Its next runs, another routine's, and one a server that was down let
      // pass, which says nothing of the budget.
      await refuse(routine);
      await claimed(other, "server_down");
      await refuse(other);
      const zero = await claimed(routine, "budget_zero");
      await say(routine, zero);
      expect(await keys()).toEqual([routineBudgetShortKey(first.id)]);

      // The other one got past it: the next refusal is a new one, for both.
      await claimed(other, "unchanged");
      const again = await refuse(routine);
      await refuse(other);
      expect(await keys()).toEqual([routineBudgetShortKey(first.id), again]);
    });

    test("another channel, and a thread a routine was made in, are told on their own", async () => {
      await refuse(await routineMadeBy(null));
      await refuse(await routineOf({ channelId: "C2" }));
      const inThread = { threadTs: "1700000000.000100" };
      await refuse(await routineOf(inThread));
      await refuse(await routineOf(inThread));
      expect(
        (await told()).map((line) => [line.channel_id, line.thread_ts]),
      ).toEqual([
        ["C1", ""],
        ["C2", ""],
        ["C1", "1700000000.000100"],
      ]);
    });

    test("one that runs once calls its maker alone each time, whatever was said of the others, and no one who left", async () => {
      await refuse(await routineMadeBy(null));
      await admin(await member("U0ADMIN"));
      const maker = await member("U0MAKER");
      const once = () =>
        routineOf({
          createdByUserId: maker,
          schedule: {
            kind: "once",
            date: "2030-01-01" as RoutineLocalDate,
            time: "09:00" as RoutineLocalTime,
          },
        });
      await refuse(await once());
      await client.query(
        "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
        [maker],
      );
      await refuse(await once());
      const text = budgetMissedSaid("en", {
        work: "once",
        name: "monday pull requests",
        why: "spent",
      }).text;
      expect((await told()).slice(1).map(({ body }) => body)).toMatchObject([
        { text: `<@U0MAKER> ${text}`, mention_user_ids: ["U0MAKER"] },
        { text },
      ]);
      expect((await told())[2]?.body.mention_user_ids).toBeUndefined();
      // One line for all the others is still what the channel was told.
      await refuse(await routineMadeBy(null));
      expect(await told()).toHaveLength(3);
    });

    test.each(["short", "zero"] as const)(
      "with the budget %s, it ran short",
      async (stands) => {
        await agentBudgetStands(db, world, stands);
        await refuse(await routineMadeBy(null));
        expect((await told())[0]?.body.text).toStartWith(
          "This agent doesn't have enough budget left this month, so the routine",
        );
      },
    );

    test("[보안] a channel another organization may read is told nothing of a budget", async () => {
      const routine = await routineMadeBy(null);
      for (const binding of [
        "external_shared = true",
        "external_shared = false, external_shared_at = NULL",
      ]) {
        await client.query("DELETE FROM slack_outbox");
        await client.query(`UPDATE surface_bindings SET ${binding}`);
        await refuse(routine);
        const [line] = await told();
        expect(line?.body.tells).toBe("missedRoutine");
        expect(line?.body.text).not.toMatch(/budget/i);
      }
    });

    test.each([
      ["all of it spent", { budget_owner: "agent" }, "has used all of"],
      [
        "too little left for the call",
        { budget_owner: "agent", reserve_cost_usd: 2 },
        "doesn't have enough budget left",
      ],
      [
        "what other calls hold",
        { budget_owner: "agent", reserve_cost_usd: 2, budget_held: true },
        null,
      ],
      ["the session's own limit", { session_limit: "cost" }, null],
      [
        "a model of unknown price",
        { session_limit: "unknown_price_tokens" },
        null,
      ],
    ])(
      "a run whose own call was refused for %s is told of when it is the month's budget alone",
      async (_why, payload, says) => {
        await agentBudgetStands(db, world, "nearly");
        const routine = await routineMadeBy(null);
        const run = {
          ...(await claimed(routine, "budget_refused")),
          sessionId: world.sessionId,
          turnSequence: 7,
        };
        await client.query(
          `WITH turn AS (
             INSERT INTO turns (session_id, sequence, message, status,
               requester_kind, requester_id)
             VALUES ($1, 7, 'go', 'failed', 'routine', $2) RETURNING id)
           INSERT INTO events (session_id, turn_id, type, payload)
           SELECT $1, id, 'error', $3::jsonb FROM turn`,
          [
            world.sessionId,
            routine.id,
            JSON.stringify({ code: "BUDGET_EXCEEDED", ...payload }),
          ],
        );
        await say(routine, run);
        const text = (await told()).map(({ body }) => body.text);
        expect(text).toHaveLength(says === null ? 0 : 1);
        if (says !== null) expect(text[0]).toContain(says);
      },
    );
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

  test("goes once to the top of a channel routine's channel, calling its maker alone, however often it is asked for", async () => {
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
          mentionUserIds: ["U0MAKER"],
        }),
        locale,
        mention_user_ids: ["U0MAKER"],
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
      await createPostgresRoutineRunLines(db, outbox, {
        guestsIn: async () => "absent",
      }).codeChannelHeld(open, place, "1792800000.000100", {
        sessionId: randomUUID(),
        again: false,
      });
      await createPostgresRoutinePausedLines(db, outbox)(routine, run);
      await createPostgresRoutineBudgetLines(db, outbox)(routine, run);
      // Asked for in words, and stopped by a person.
      const { workspaceId, agentId, channelId, closedToGuests } = routine;
      const [work] = await scheduled.routines(workspaceId, agentId);
      if (work === undefined) throw new Error("no routine");
      const stopped = { by: "U0MAKER", at: new Date() };
      await scheduled.say(
        { workspaceId, agentId, teamId: "T1", channelId, threadTs: "" },
        { ...work, closedToGuests, stopped },
        { userId: null, dedupeKey: randomUUID() },
      );
      const { rows } = await client.query<{ alone: boolean }>(
        "SELECT body ? 'members_only' AS alone FROM slack_outbox",
      );
      expect(rows).toEqual(Array(5).fill({ alone }));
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
