// What a thread is told while the work a turn left running goes on, over the
// stored outbox and the pass the slack role runs: which of what the engine
// says is a post of its own, and what the one progress message says.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { WERFT_PROGRESS_TOOL } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  afterTurnThreads,
  attemptOf,
  inThread,
  PERSON,
  said,
  type Work,
} from "../testing/after-turn-threads.ts";

const { query, work, turn, write, passes } = afterTurnThreads(migratedPGlite);
// Several passes each, over every thread there is.
setDefaultTimeout(60_000);

const RUNNING = "배경 작업을 하고 있습니다.";
const ENDED = "배경 작업이 끝나 이어서 알려 드립니다.";
const [GOING, DONE, HALTED] = ["진행 중", "마침", "멈춤"];

const session = (at: Work, set: string) =>
  query(`UPDATE sessions SET ${set} WHERE id = $1`, [at.session]);

/** A turn asked, begun and shown at work, whose reply left work running. */
async function leavesWork(at: Work, sequence = 1) {
  await query("UPDATE users SET locale = 'ko'");
  await turn(at, sequence, "running");
  await query(
    `INSERT INTO attempts (id, session_id, execution_id, lease_epoch,
       execution_generation, auth_revision, state, lease_expires_at)
     VALUES ($1, $2, 'exe-1', 1, 1, 0, 'running', now() + interval '1 hour')`,
    [attemptOf(at, sequence), at.session],
  );
  await passes();
  await write(at, sequence, [said("started"), ["result", {}]], null);
  await query(
    `UPDATE turns SET status = 'completed', ended_at = now()
     WHERE session_id = $1 AND sequence = $2`,
    [at.session, sequence],
  );
  await session(
    at,
    `execution_id = 'exe-1', checkpoint_pending_reason = 'background_writer',
     checkpoint_pending_attempt_id = '${attemptOf(at, sequence)}'`,
  );
  expect(await passes()).toEqual(inThread(at, "started"));
}

const tells = [
  "tool_use",
  {
    tool_call: {
      id: "note-1",
      name: `mcp__werft__${WERFT_PROGRESS_TOOL}`,
      input: { steps: [], tell_now: true },
    },
  },
] as const;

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
const saved = (at: Work) =>
  session(
    at,
    "checkpoint_pending_reason = NULL, checkpoint_pending_attempt_id = NULL",
  );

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
    for (let minute = 1; minute <= 11; minute += 1) {
      await says(at, { running: true }, said(`${minute} minutes in`));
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

    // The server went off with its worker's save: nothing is told twice.
    await saved(at);
    expect(await passes()).toEqual([]);
    expect(await progress(at)).toBe(DONE);
  });
});

describe("work that ends with no word of its end", () => {
  const ends: Record<string, [string, (at: Work) => Promise<unknown>]> = {
    "its worker saved": [DONE as string, saved],
    "its worker could save nothing": [
      DONE as string,
      (at) => session(at, "checkpoint_pending_reason = 'publish_failed'"),
    ],
    "its worker was gone": [
      HALTED as string,
      (at) => session(at, "execution_id = NULL"),
    ],
    "it was stopped for its worker's seat": [
      HALTED as string,
      async (at) => {
        await saved(at);
        await query(
          `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
             installation_id, kind, channel_id, thread_ts, session_id,
             session_link_id, body, dedupe_key, status)
           SELECT gen_random_uuid(), workspace_id, agent_id, slack_app_id,
             installation_id, 'input_notice', channel_id, thread_ts, session_id,
             session_link_id, '{"text":"stopped"}', 'seat-stop:' || workspace_id
               || ':' || session_id || ':' || $2 || ':' || session_link_id, 'sent'
           FROM slack_outbox WHERE session_link_id = $1 AND kind = 'reply'`,
          [at.link, attemptOf(at, 1)],
        );
      },
    ],
  };

  test.each(Object.keys(ends))(
    "once %s, its last words are posted and the message no longer says it goes on",
    async (how) => {
      const [stands, end] = ends[how] as (typeof ends)[string];
      const at = await work();
      await leavesWork(at);
      await says(at, { running: true }, said("earlier"));
      await says(at, { running: true }, said("The tests passed."));
      expect(await passes()).toEqual([]);
      await end(at);
      expect(await passes()).toEqual(inThread(at, "The tests passed."));
      // Neither that it runs nor that it finished: neither is known.
      expect(await lastReply(at)).toBe("The tests passed.");
      expect(await progress(at)).toBe(stands);
      expect(await passes()).toEqual([]);
    },
  );

  test("a person's stop is said once nothing runs, and by the one message", async () => {
    const at = await work();
    await leavesWork(at);
    await query(
      `INSERT INTO session_stops (session_id, idempotency_key, kind, asked_by,
         running_turn_id, cancelled, created_at)
       VALUES ($1, 'stop-1', 'stop', $2, '1', 0, now())`,
      [at.session, PERSON],
    );
    await passes();
    expect(await progress(at)).toBe(`${GOING} · ${RUNNING}`);
    await saved(at);
    expect(await passes()).toEqual([]);
    expect(await shown(at)).toContain("멈췄어요");
  });

  test("not once the person has asked again: the next turn tells them", async () => {
    const at = await work();
    await leavesWork(at);
    await says(at, { running: true }, said("halfway"));
    await turn(at, 2, "running");
    await saved(at);
    expect(await passes()).toEqual([]);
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
