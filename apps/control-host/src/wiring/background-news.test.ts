// What a thread is told while the work a turn left running goes on, over the
// stored outbox and the pass the slack role runs: which of what the engine
// says is a post of its own, and what the one progress message says.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  SLACK_CHANNEL_THREAD_TS,
  WERFT_PROGRESS_TOOL,
} from "@werft-ai/contracts";
import { createPostgresWorkerUnitOfWork } from "@werft-ai/db";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  AGENT,
  afterTurnThreads,
  attemptOf,
  inThread,
  PERSON,
  said,
  WORKSPACE,
  type Work,
} from "../testing/after-turn-threads.ts";

const { query, work, turn, write, passes, db } =
  afterTurnThreads(migratedPGlite);
// Several passes each, over every thread there is.
setDefaultTimeout(60_000);

const RUNNING = "배경 작업을 하고 있습니다.";
const ENDED = "배경 작업이 끝나 이어서 알려 드립니다.";
const CUT =
  "배경 작업이 끝나기 전에 멈췄습니다. 멈추기 전까지 적은 내용입니다.";
const [GOING, DONE, HALTED] = ["진행 중", "마침", "멈춤"] as const;
const LEFT_ON = `${DONE} · 켜 둔 배경 명령은 멈췄습니다.`;

const session = (at: Work, set: string) =>
  query(`UPDATE sessions SET ${set} WHERE id = $1`, [at.session]);

/** In each thread a turn asked, begun and shown at work, whose reply left work running. */
async function leavesWork(...threads: Work[]) {
  await query("UPDATE users SET locale = 'ko'");
  for (const at of threads) {
    await turn(at, 1, "running");
    await query(
      `INSERT INTO attempts (id, session_id, execution_id, lease_epoch,
         execution_generation, auth_revision, state, lease_expires_at)
       VALUES ($1, $2, 'exe-1', 1, 1, 0, 'running', now() + interval '1 hour')`,
      [attemptOf(at, 1), at.session],
    );
  }
  await passes();
  for (const at of threads) {
    await write(at, 1, [said("started"), ["result", {}]], null);
    await query(
      `UPDATE turns SET status = 'completed', ended_at = now()
       WHERE session_id = $1 AND sequence = 1`,
      [at.session],
    );
    await session(
      at,
      `execution_id = 'exe-1', checkpoint_pending_reason = 'background_writer',
       checkpoint_pending_attempt_id = '${attemptOf(at, 1)}'`,
    );
  }
  expect((await passes()).sort()).toEqual(
    threads.flatMap((at) => inThread(at, "started")).sort(),
  );
}

// The passes go over every thread there is, so the rows of a table below are
// threads of one outbox and share them.
type Row = { what: string; at: Work };
/** Each row with a thread of its own, whose first reply left work running. */
async function leftRunning<R extends { what: string; mode?: string }>(
  rows: readonly R[],
) {
  const threads: (R & Row)[] = [];
  for (const row of rows) {
    threads.push({ ...row, at: await work(row.mode ?? null) });
  }
  await leavesWork(...threads.map(({ at }) => at));
  return threads;
}
/** What `read` says of each row, by what the row is. */
async function ofEach<R extends Row, T>(
  rows: readonly R[],
  read: (row: R) => T | Promise<T>,
) {
  const all: Record<string, T> = {};
  for (const row of rows) all[row.what] = await read(row);
  return all;
}
/** What the passes post in each row's thread. */
async function told(rows: readonly Row[]) {
  const posted = await passes();
  return ofEach(rows, ({ at }) => {
    const [place = ""] = inThread(at, "");
    return posted
      .filter((line) => line.startsWith(place))
      .map((line) => line.slice(place.length));
  });
}

const calls = (
  input: Record<string, unknown>,
  name = `mcp__werft__${WERFT_PROGRESS_TOOL}`,
) => ["tool_use", { tool_call: { id: "note-1", name, input } }] as const;
const tells = calls({ steps: [], tell_now: true });
/** The same with a step of the work still to do. */
const tellsPart = calls({
  steps: [
    { text: "build", state: "done" },
    { text: "test", state: "now" },
  ],
  tell_now: true,
});

type Said = readonly [string, Record<string, unknown>];
const says = (
  at: Work,
  background: {
    running?: boolean;
    failed?: boolean;
    ended_meanwhile?: boolean;
  },
  ...events: Said[]
) =>
  write(
    at,
    1,
    [
      ...events,
      [
        "result",
        {
          background: {
            running: false,
            failed: false,
            ended_meanwhile: false,
            ...background,
          },
        },
      ],
    ],
    { after_turn: true },
  );
/** Nothing of the work runs any more, and the session is saved. */
async function saved(at: Work) {
  await query(
    `INSERT INTO checkpoints (session_id, revision, manifest_ref,
       manifest_sha256)
     SELECT $1, count(*) + 1, 'ref', 'sha' FROM checkpoints
     WHERE session_id = $1`,
    [at.session],
  );
  await session(
    at,
    "checkpoint_pending_reason = NULL, checkpoint_pending_attempt_id = NULL",
  );
}
const gone = (at: Work) => session(at, "execution_id = NULL");
/** Its worker says that it stopped the work, then saves. */
const stoppedFor =
  (reason?: string, lastTurn = 1) =>
  async (at: Work) => {
    await write(
      at,
      lastTurn,
      [
        [
          "system",
          {
            type: "system",
            subtype: "background_tasks_stopped",
            commands: ["npm test"],
            ...(reason && { reason }),
          },
        ],
      ],
      { after_turn: true },
    );
    await saved(at);
  };
/** A person's stop of what the first turn left running. */
const pressed = (at: Work) =>
  query(
    `INSERT INTO session_stops (session_id, idempotency_key, kind, asked_by,
       running_turn_id, cancelled, created_at)
     VALUES ($1, 'stop-1', 'stop', $2, '1', 0, now())`,
    [at.session, PERSON],
  );
/** A turn asked once the first had ended, taken by the same worker or not. */
async function nextTurn(at: Work, status: string, sameWorker = true) {
  await turn(at, 2, "running");
  await query(
    `UPDATE turns SET status = $2, started_at = now(),
       ended_at = CASE WHEN $2 IN ('queued', 'running') THEN NULL ELSE now() END,
       attempt_id = CASE WHEN $3 THEN $4 ELSE attempt_id END
     WHERE session_id = $1 AND sequence = 2`,
    [at.session, status, sameWorker, attemptOf(at, 1)],
  );
}
const answers = (at: Work, ...events: Said[]) =>
  write(at, 2, [...events, ["result", {}]], null);

/** The thread's last such answer, whole. */
const lastReply = async (at: Work) =>
  (
    await query<{ text: string }>(
      `SELECT body ->> 'text' AS text FROM slack_outbox
       WHERE session_link_id = $1 AND kind = 'reply' ORDER BY seq DESC LIMIT 1`,
      [at.link],
    )
  ).rows[0]?.text;
/** The progress message as it stands, whole. */
const shown = async (at: Work) =>
  (
    await query<{ body: string }>(
      `SELECT body::text AS body FROM slack_outbox
       WHERE session_link_id = $1 AND kind = 'progress' ORDER BY seq DESC LIMIT 1`,
      [at.link],
    )
  ).rows[0]?.body;
/** How the progress message says the work stands, without its times. */
const progress = async (at: Work) =>
  (
    await query<{ foot: string }>(
      `SELECT body -> 'foot' ->> 'text' AS foot FROM slack_outbox
       WHERE session_link_id = $1 AND kind = 'progress' ORDER BY seq DESC LIMIT 1`,
      [at.link],
    )
  ).rows[0]?.foot
    .split(" · ")
    .filter((part) => !/\d/.test(part))
    .join(" · ");
const updates = async (at: Work) =>
  (
    await query(
      "SELECT id FROM slack_outbox WHERE session_link_id = $1 AND kind = 'progress'",
      [at.link],
    )
  ).rows.length;

describe("news on the way", () => {
  test("eleven of them are no post, and tell anew that the work goes on; the end is the one post", async () => {
    const at = await work();
    await leavesWork(at);
    expect(await progress(at)).toBe(`${GOING} · ${RUNNING}`);
    const before = await updates(at);
    // Neither a note that asks for no post nor another tool's word is an ask.
    const beside: Record<number, Said> = {
      2: calls({ steps: [] }),
      7: calls({ tell_now: true }, "mcp__other__update_progress"),
    };
    for (let minute = 1; minute <= 11; minute += 1) {
      const call = beside[minute];
      await says(
        at,
        { running: true },
        ...(call ? [call] : []),
        said(`${minute} minutes in`),
      );
      if (minute % 5 === 1) expect(await passes()).toEqual([]);
    }
    expect(await updates(at)).toBe(before + 3);
    expect(await progress(at)).toBe(`${GOING} · ${RUNNING}`);

    await says(at, {}, said("All of it passed."));
    await saved(at);
    expect(await passes()).toEqual(inThread(at, "All of it passed."));
    expect(await lastReply(at)).toBe(`${ENDED}\n\nAll of it passed.`);
    expect(await progress(at)).toBe(DONE);
    expect(await passes()).toEqual([]);
  });

  test("a short command that ends first is not the end of the work", async () => {
    const at = await work();
    await leavesWork(at);
    // What a subagent's call asks is not the agent's to have told.
    await says(
      at,
      { running: true },
      ["tool_use", { ...tells[1], parent_tool_use_id: "task-1" }],
      said("Launcher exited; load is on."),
    );
    expect(await passes()).toEqual([]);
    await says(at, {}, said("The numbers."));
    expect(await passes()).toEqual(inThread(at, "The numbers."));
  });

  test("work that ends under an answer is told once, by the answer that knows it", async () => {
    const at = await work();
    await leavesWork(at);
    await says(at, { ended_meanwhile: true }, said("Waiting for the end."));
    expect(await passes()).toEqual([]);
    await says(at, {}, said("The numbers."));
    await saved(at);
    expect(await passes()).toEqual(inThread(at, "The numbers."));

    // None follows where the answer had taken it in already.
    const other = await work();
    await leavesWork(other);
    await says(other, { ended_meanwhile: true }, said("All of it passed."));
    await saved(other);
    expect(await passes()).toEqual(inThread(other, "All of it passed."));
    expect(await lastReply(other)).toBe("All of it passed.");
  });

  test("a worker that does not say what it left running has each posted, as before", async () => {
    const at = await work();
    await leavesWork(at);
    await write(at, 1, [said("done"), ["result", {}]], { after_turn: true });
    expect(await passes()).toEqual(inThread(at, "done"));
    expect(await lastReply(at)).toStartWith(ENDED);
  });
});

describe("what cannot wait is posted while other work runs, and says that it does", () => {
  test.each<[string, { failed?: boolean }, Said[]]>([
    ["a failure", { failed: true }, [said("The migration failed.")]],
    [
      "what the agent asks to have told",
      {},
      [tells, said("Which of the two do you want?")],
    ],
  ])("%s", async (_what, background, events) => {
    const at = await work();
    await leavesWork(at);
    await says(at, { running: true, ...background }, ...events);
    const text = String(events.at(-1)?.[1].text);
    expect(await passes()).toEqual(inThread(at, text));
    expect(await lastReply(at)).toBe(`${RUNNING}\n\n${text}`);
    expect(await progress(at)).toBe(`${GOING} · ${RUNNING}`);

    // The next one is news on the way again.
    await says(at, { running: true }, said("still going"));
    expect(await passes()).toEqual([]);
  });

  test("the result, once by the agent's word only a server it left on still runs", async () => {
    const at = await work();
    await leavesWork(at);
    await says(at, { running: true }, said("The build is done."));
    expect(await passes()).toEqual([]);
    await says(at, { running: true }, tells, said("24 tests passed."));
    expect(await passes()).toEqual(inThread(at, "24 tests passed."));
    // Not that background work ended: the server is on.
    expect(await lastReply(at)).toBe(`${RUNNING}\n\n24 tests passed.`);
    expect(await progress(at)).toBe(`${GOING} · ${RUNNING}`);
  });

  test("a server left on that stops is a line of the message alone, once the whole result was told", async () => {
    const rows = await leftRunning(
      [
        { why: "its worker saved", end: saved },
        { why: "it was idle too long", end: stoppedFor() },
        { why: "its worker's seat", end: stoppedFor("seat_handover") },
        { why: "its worker was gone", end: gone },
      ].flatMap(({ why, end }) => [
        {
          what: why,
          end,
          tell: tells,
          text: "24 tests passed.",
          stands: LEFT_ON,
        },
        // What was told with work still to do is no whole result.
        {
          what: `${why}, told in part`,
          end,
          tell: tellsPart,
          text: "Which one?",
          stands: HALTED,
        },
      ]),
    );
    for (const { at, tell, text } of rows) {
      await says(at, { running: true }, tell, said(text));
    }
    expect(await told(rows)).toEqual(await ofEach(rows, ({ text }) => [text]));
    for (const { at, end } of rows) await end(at);
    expect(await passes()).toEqual([]);
    expect(await ofEach(rows, ({ at }) => progress(at))).toEqual(
      await ofEach(rows, ({ stands }) => stands),
    );
  });
});

describe("a server left on past more turns, once the whole result was told", () => {
  /** What the engine says as what runs in the background is another set. */
  const CHANGED: Said = [
    "system",
    { type: "system", subtype: "background_tasks_changed" },
  ];
  test("and stopped is left on, unless more was left running or the result was told in part", async () => {
    const rows = await leftRunning<{
      what: string;
      tell: Said;
      events: Said[];
      stands: string;
    }>([
      {
        what: "only thanks were said",
        tell: tells,
        events: [],
        stands: LEFT_ON,
      },
      {
        what: "the agent ran a command to its end",
        tell: tells,
        events: [calls({ command: "date" }, "Bash")],
        stands: LEFT_ON,
      },
      {
        what: "more was left running",
        tell: tells,
        events: [CHANGED],
        stands: HALTED,
      },
      {
        what: "the result was told in part",
        tell: tellsPart,
        events: [],
        stands: HALTED,
      },
    ]);
    for (const { at, tell } of rows) {
      // What changed before the result was told is told of with it.
      await write(at, 1, [CHANGED], { after_turn: true });
      await says(at, { running: true }, tell, said("24 tests passed."));
    }
    await passes();
    for (const { at, events } of rows) {
      await nextTurn(at, "completed");
      await answers(at, ...events, said("You are welcome."));
      await turn(at, 3, "running");
      await query(
        `UPDATE turns SET status = 'completed', started_at = now(),
           ended_at = now(), attempt_id = $2
         WHERE session_id = $1 AND sequence = 3`,
        [at.session, attemptOf(at, 1)],
      );
      await write(at, 3, [said("Bye."), ["result", {}]], null);
    }
    const posted = await told(rows);
    for (const { what } of rows) expect(posted[what], what).toContain("Bye.");
    expect(await ofEach(rows, ({ at }) => progress(at))).toEqual(
      await ofEach(rows, () => `${GOING} · ${RUNNING}`),
    );
    for (const { at } of rows) await stoppedFor(undefined, 3)(at);
    expect(await passes()).toEqual([]);
    expect(await ofEach(rows, ({ at }) => progress(at))).toEqual(
      await ofEach(rows, ({ stands }) => stands),
    );
  });
});

describe("the last words held", () => {
  const RESULT = "24 tests passed.";
  async function held() {
    const at = await work();
    await leavesWork(at);
    await says(at, { running: true }, said(RESULT));
    expect(await passes()).toEqual([]);
    return at;
  }
  const postedOnce = async (at: Work, lead: string | null = CUT) => {
    expect(await passes()).toEqual(inThread(at, RESULT));
    expect(await lastReply(at)).toBe(
      lead === null ? RESULT : `${lead}\n\n${RESULT}`,
    );
    expect(await passes()).toEqual([]);
  };

  test("are posted once where the next turn is not answered", async () => {
    const rows = await leftRunning(
      ["cancelled", "failed", "interrupted", "outcome_unknown", "queued"].map(
        (what) => ({ what }),
      ),
    );
    for (const { at } of rows) await says(at, { running: true }, said(RESULT));
    expect(await passes()).toEqual([]);
    for (const { at, what } of rows) {
      await nextTurn(at, what);
      await answers(at, said("On it."));
      await saved(at);
    }
    expect(await told(rows)).toEqual(await ofEach(rows, () => [RESULT]));
    expect(await ofEach(rows, ({ at }) => lastReply(at))).toEqual(
      await ofEach(rows, () => `${CUT}\n\n${RESULT}`),
    );
    expect(await passes()).toEqual([]);
  });

  test("are left to a next turn of the same worker, while it runs and once it has answered", async () => {
    const at = await held();
    await nextTurn(at, "running");
    await saved(at);
    expect(await passes()).toEqual([]);
    await answers(at, said("They passed, as I said."));
    await query(
      `UPDATE turns SET status = 'completed', ended_at = now()
       WHERE session_id = $1 AND sequence = 2`,
      [at.session],
    );
    expect(await passes()).toEqual(inThread(at, "They passed, as I said."));
    expect(await passes()).toEqual([]);
  });

  /** Turn `sequence`, taken by the first one's worker, comes to `status`. */
  const comesTo = (at: Work, sequence: number, status: string) =>
    query(
      `UPDATE turns SET status = $3, attempt_id = $4, started_at = now(),
         ended_at = CASE WHEN $3 = 'running' THEN NULL ELSE now() END
       WHERE session_id = $1 AND sequence = $2`,
      [at.session, sequence, status, attemptOf(at, 1)],
    );
  const THEIRS = "They passed, as I said.";
  test("are posted once unless an answer that knows them is, of two turns asked at once", async () => {
    const rows = await leftRunning<{
      what: string;
      mode?: string;
      status: string;
      events: Said[];
      tells: string;
    }>([
      {
        what: "the second fails",
        status: "failed",
        events: [],
        tells: RESULT,
      },
      {
        what: "the second fails, with no progress message",
        mode: "notify_only",
        status: "failed",
        events: [],
        tells: RESULT,
      },
      {
        what: "the second has no words",
        status: "completed",
        events: [calls({ steps: [] })],
        tells: RESULT,
      },
      {
        what: "the second answers",
        status: "completed",
        events: [said("Did that.")],
        tells: "Did that.",
      },
      {
        what: "the second is interrupted",
        status: "interrupted",
        events: [],
        tells: THEIRS,
      },
      {
        what: "the second is cancelled",
        status: "cancelled",
        events: [],
        tells: THEIRS,
      },
    ]);
    for (const { at } of rows) {
      await says(at, { running: true }, said(RESULT));
      await turn(at, 2, "queued");
      await turn(at, 3, "queued");
    }
    expect(await passes()).toEqual([]);
    for (const { at } of rows) {
      await comesTo(at, 2, "running");
      await answers(at, said(THEIRS));
      await comesTo(at, 2, "completed");
    }
    expect(await passes()).toEqual([]);
    for (const { at } of rows) await comesTo(at, 3, "running");
    expect(await passes()).toEqual([]);
    for (const { at, status, events } of rows) {
      await write(at, 3, [...events, ["result", {}]], null);
      await comesTo(at, 3, status);
    }
    const first = await told(rows);
    for (const { at } of rows) await saved(at);
    const then = await told(rows);
    expect(
      await ofEach(rows, ({ what }) =>
        [...(first[what] ?? []), ...(then[what] ?? [])].filter((text) =>
          [RESULT, THEIRS, "Did that."].includes(text),
        ),
      ),
    ).toEqual(await ofEach(rows, (row) => [row.tells]));
    expect(await passes()).toEqual([]);
  });

  test("are left to an answer once posted, whatever is asked after it", async () => {
    for (const mode of [null, "per_step"]) {
      const at = await work(mode);
      await leavesWork(at);
      await says(at, { running: true }, said(RESULT));
      await nextTurn(at, "running");
      await answers(at, said(THEIRS));
      await comesTo(at, 2, "completed");
      expect(await passes()).toEqual(inThread(at, THEIRS));
      await saved(at);
      await turn(at, 3, "queued");
      await comesTo(at, 3, "failed");
      expect((await passes()).join()).not.toContain(RESULT);
    }
  });

  test("are posted once in the thread the work left, where the next turn was answered in its code channel", async () => {
    const at = await held();
    const origin = "C0ORIGIN";
    await query(
      `INSERT INTO code_channels (id, workspace_id, agent_id, session_id,
         link_id, installation_id, origin_link_id, origin_channel_id,
         origin_thread_ts, origin_private, requested_slack_user_id, locale,
         state, channel_id, conversation_id, opened_at, told_at)
       SELECT gen_random_uuid(), $1, $2, $3, l.id, l.installation_id,
         gen_random_uuid(), $5, '800.1', false, 'U0PERSON', 'ko', 'open',
         l.channel_id, gen_random_uuid(), now() - interval '30 minutes', now()
       FROM session_links l WHERE l.id = $4`,
      [WORKSPACE, AGENT, at.session, at.link, origin],
    );
    await query("UPDATE session_links SET thread_id = $2 WHERE id = $1", [
      at.link,
      SLACK_CHANNEL_THREAD_TS,
    ]);
    await query(
      `UPDATE turns SET slack_message = jsonb_build_object('channel_id', $2::text)
       WHERE session_id = $1`,
      [at.session, origin],
    );
    await nextTurn(at, "running");
    await answers(at, said(THEIRS));
    await comesTo(at, 2, "completed");
    await saved(at);
    await passes();
    // What its members may read decides when each goes; here, that it is owed.
    const { rows } = await query<{ told: string }>(
      `SELECT coalesce(channel_id, '') || ' ' || (body ->> 'text') AS told
       FROM slack_outbox WHERE session_link_id = $1 AND kind = 'reply'
       ORDER BY seq`,
      [at.link],
    );
    expect(rows.map(({ told }) => told.split("\n\n").at(-1))).toEqual([
      `${at.place} started`,
      `${at.place} ${THEIRS}`,
      RESULT,
    ]);
  });

  test("are posted once where that turn's worker went before it answered", async () => {
    const at = await held();
    await nextTurn(at, "running");
    await gone(at);
    await postedOnce(at);
  });

  test("are posted once where the next turn ends with no words of its own", async () => {
    const at = await held();
    await nextTurn(at, "completed");
    await answers(at, said("Looking."), calls({ steps: [] }));
    // The turn's own line, which says that it has no words, is beside them.
    expect(await passes()).toHaveLength(1);
    await saved(at);
    await postedOnce(at);
  });

  test("are posted once where another worker answers the next turn", async () => {
    const at = await held();
    await nextTurn(at, "completed", false);
    await answers(at, said("What tests?"));
    await saved(at);
    expect((await passes()).sort()).toEqual(
      inThread(at, RESULT, "What tests?").sort(),
    );
    expect(await passes()).toEqual([]);
  });

  test("are posted once where the next turn began after the work was over", async () => {
    const at = await held();
    await saved(at);
    await nextTurn(at, "running");
    await query(
      `UPDATE turns SET started_at = now() + interval '1 second'
       WHERE session_id = $1 AND sequence = 2`,
      [at.session],
    );
    await postedOnce(at);
  });

  test.each<[string, Said[]]>([
    ["nothing", []],
    ["nothing but a note of its progress", [calls({ steps: [] })]],
  ])("are posted once where the work's end says %s", async (_what, events) => {
    const at = await held();
    await says(at, {}, ...events);
    await saved(at);
    await postedOnce(at, null);
    expect(await progress(at)).toBe(DONE);
  });

  test("are posted, all of them in order, in one post under what stopped", async () => {
    const at = await work();
    await leavesWork(at);
    await says(at, { running: true }, said("Shard 1 passed."));
    await says(at, { running: true }, calls({ steps: [] }));
    await says(at, { running: true }, tellsPart, said("Shard 2 failed."));
    await says(at, { running: true }, said("Shard 3 passed."));
    expect(await passes()).toEqual(inThread(at, "Shard 2 failed."));
    await saved(at);
    expect(await passes()).toEqual(inThread(at, "Shard 3 passed."));
    expect(await lastReply(at)).toBe(
      `${CUT}\n\nShard 1 passed.\n\nShard 3 passed.`,
    );
    expect(await passes()).toEqual([]);
  });

  test("posted once are in no later post", async () => {
    const at = await held();
    await session(at, "checkpoint_pending_reason = 'publish_failed'");
    await postedOnce(at);
    await says(at, { running: true }, said("Shard 2 passed."));
    expect(await passes()).toEqual(inThread(at, "Shard 2 passed."));
    expect(await lastReply(at)).toBe(`${CUT}\n\nShard 2 passed.`);
  });

  test("before the whole result was told are in none", async () => {
    const at = await held();
    await says(at, { running: true }, tells, said("All of it passed."));
    await says(at, { running: true }, said("The server is still up."));
    expect(await passes()).toEqual(inThread(at, "All of it passed."));
    await saved(at);
    expect(await passes()).toEqual(inThread(at, "The server is still up."));
    expect(await lastReply(at)).toBe(`${CUT}\n\nThe server is still up.`);
  });
});

describe("work that ends with no word of its end", () => {
  test("the post and the message both say that it stopped, whatever stopped it", async () => {
    const rows = await leftRunning([
      { what: "its worker saved", end: saved },
      {
        what: "its worker could save nothing",
        end: (at: Work) =>
          session(at, "checkpoint_pending_reason = 'publish_failed'"),
      },
      { what: "its worker was gone", end: gone },
      { what: "it was idle too long", end: stoppedFor() },
      { what: "its worker's seat", end: stoppedFor("seat_handover") },
      { what: "a new worker", end: stoppedFor("worker_change") },
    ]);
    for (const { at } of rows) {
      await says(at, { running: true }, said("earlier"));
      await says(at, { running: true }, said("The tests passed."));
    }
    expect(await passes()).toEqual([]);
    for (const { at, end } of rows) await end(at);
    expect(await told(rows)).toEqual(
      await ofEach(rows, () => ["The tests passed."]),
    );
    expect(await ofEach(rows, ({ at }) => lastReply(at))).toEqual(
      await ofEach(rows, () => `${CUT}\n\nearlier\n\nThe tests passed.`),
    );
    expect(await ofEach(rows, ({ at }) => progress(at))).toEqual(
      await ofEach(rows, () => HALTED),
    );
    expect(await passes()).toEqual([]);
  });

  test("a turn that ended well stands done, though work of an earlier asker was stopped while it ran", async () => {
    const at = await work();
    await leavesWork(at);
    await nextTurn(at, "completed");
    await write(
      at,
      2,
      [
        [
          "system",
          {
            type: "system",
            subtype: "background_tasks_stopped",
            commands: ["npm test"],
            reason: "asker_gone",
          },
        ],
      ],
      null,
    );
    await answers(at, said("Here it is."));
    await saved(at);
    await passes();
    expect(await progress(at)).toBe(DONE);
  });

  test("what its worker stopped once it had said that none was left is told as left on", async () => {
    const at = await work();
    await leavesWork(at);
    await says(at, {}, said("All of it passed."));
    await stoppedFor()(at);
    expect(await passes()).toEqual(inThread(at, "All of it passed."));
    expect(await progress(at)).toBe(LEFT_ON);
  });

  test("a person's stop is said once nothing runs, and by the one message", async () => {
    const at = await work();
    await leavesWork(at);
    await pressed(at);
    await passes();
    expect(await progress(at)).toBe(`${GOING} · ${RUNNING}`);
    await saved(at);
    expect(await passes()).toEqual([]);
    expect(await shown(at)).toContain("멈췄어요");
  });

  test("a person's stop that came once all of it had ended by itself is not said", async () => {
    const at = await work();
    await leavesWork(at);
    await pressed(at);
    await says(at, {}, said("All of it passed."));
    await saved(at);
    expect(await passes()).toEqual(inThread(at, "All of it passed."));
    expect(await lastReply(at)).toBe(`${ENDED}\n\nAll of it passed.`);
    expect(await progress(at)).toBe(DONE);
  });

  test("work that failed at its end stands halted, and says so once", async () => {
    const at = await work();
    await leavesWork(at);
    await says(at, { failed: true }, said("It crashed."));
    await saved(at);
    expect(await passes()).toEqual(inThread(at, "It crashed."));
    expect(await progress(at)).toBe(HALTED);
  });

  test("a session that must be decided on says that, not that the work goes on", async () => {
    const at = await work();
    await leavesWork(at);
    await session(at, "admission_state = 'recovery_required'");
    await passes();
    expect(await progress(at)).not.toContain(GOING as string);
  });
});

describe("a worker that went with the work and said nothing of it", () => {
  /** The execution is seen gone, in a session with a save to go on from. */
  async function lost(at: Work) {
    await query(
      `INSERT INTO checkpoints (session_id, revision, manifest_ref,
         manifest_sha256) VALUES ($1, 0, 'ref', 'sha')`,
      [at.session],
    );
    await session(
      at,
      `checkpoint_revision = 0, runtime_spec = '{}', spec_source = '{}',
       spec_source_digest = 'sha', spec_digest = 'sha'`,
    );
    await query(
      "UPDATE turns SET delivery_started_at = created_at WHERE session_id = $1",
      [at.session],
    );
    await createPostgresWorkerUnitOfWork(db()).confirmExecutionGoneAtomic({
      executionId: "exe-1",
      now: new Date(),
    });
    const { rows } = await query<{ pending: string | null }>(
      "SELECT checkpoint_pending_reason AS pending FROM sessions WHERE id = $1",
      [at.session],
    );
    expect(rows).toEqual([{ pending: null }]);
  }
  const notices = async (at: Work) =>
    (
      await query<{ text: string }>(
        `SELECT body ->> 'text' AS text FROM slack_outbox
         WHERE session_link_id = $1 AND kind = 'model_notice'`,
        [at.link],
      )
    ).rows.map(({ text }) => text);

  test("is told to whoever asked, and the message says that it stopped", async () => {
    await query(
      `INSERT INTO linked_accounts (id, workspace_id, user_id, provider,
         external_tenant, external_user_id, status, verified_via, verified_at)
       VALUES (gen_random_uuid(), $1, $2, 'slack', 'T0AFTER', 'U0ASKER',
         'active', 'slack_oidc', now())`,
      [WORKSPACE, PERSON],
    );
    const at = await work();
    await leavesWork(at);
    await lost(at);
    expect(await passes()).toEqual([]);
    expect(await progress(at)).toBe(HALTED);
    expect(await notices(at)).toEqual([
      "<@U0ASKER> 배경 작업이 끝나기 전에 멈췄습니다. 다시 필요하면 띄워 달라고 요청해 주세요.",
    ]);
  });

  test("is told with the words held until then, where there are any", async () => {
    const at = await work();
    await leavesWork(at);
    await says(at, { running: true }, said("Shard 1 passed."));
    await passes();
    await lost(at);
    expect(await passes()).toEqual(inThread(at, "Shard 1 passed."));
    expect(await lastReply(at)).toBe(`${CUT}\n\nShard 1 passed.`);
    expect(await progress(at)).toBe(HALTED);
    expect(await notices(at)).toEqual([]);
  });

  test("is told where what was said before had gone out at once", async () => {
    const at = await work();
    await leavesWork(at);
    await says(at, { running: true }, tellsPart, said("Which one?"));
    await passes();
    await lost(at);
    expect(await passes()).toEqual([]);
    expect(await progress(at)).toBe(HALTED);
    expect(await notices(at)).toHaveLength(1);
  });

  test.each<[string, Said[], { running?: boolean }, string]>([
    ["all of it had ended", [], {}, DONE],
    ["only what was left on ran", [tells], { running: true }, LEFT_ON],
  ])("is not told where %s", async (_what, events, background, stands) => {
    const at = await work();
    await leavesWork(at);
    await says(at, background, ...events, said("All of it passed."));
    await passes();
    await lost(at);
    expect(await passes()).toEqual([]);
    expect(await progress(at)).toBe(stands);
    expect(await notices(at)).toEqual([]);
  });

  test("is not told again where its worker had said that it stopped the work", async () => {
    const at = await work();
    await leavesWork(at);
    await stoppedFor("seat_handover")(at);
    await session(
      at,
      `checkpoint_pending_reason = 'background_writer',
       checkpoint_pending_attempt_id = '${attemptOf(at, 1)}'`,
    );
    await lost(at);
    await passes();
    expect(await progress(at)).toBe(HALTED);
    expect(await notices(at)).toEqual([]);
  });
});
