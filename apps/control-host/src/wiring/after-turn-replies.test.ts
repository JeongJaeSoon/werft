// What an agent says once its background work is over, after the turn that
// started it ended: one post in the thread that asked, whatever the thread's
// report mode, over the stored outbox and the pass the slack role runs. How
// long such an answer is still posted is after-turn-day.test.ts's.
import { describe, expect, test } from "bun:test";
import {
  createPostgresAgentEmergencyStopStore,
  createPostgresSlackSourceMarkStore,
  createPostgresSurfaceBindingStore,
  createPostgresWorkspaceEmergencyStopStore,
} from "@werft-ai/db";
import { idOf, person } from "@werft-ai/db/testing/people";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  AGENT,
  afterTurnThreads,
  BINDINGS,
  inThread,
  said,
  WORKSPACE,
  type Work,
} from "../testing/after-turn-threads.ts";

const { store, db, query, exec, work, turn, sayAfter, passes } =
  afterTurnThreads(migratedPGlite);

const toolCall = [
  "assistant",
  { tool_call: { id: "call-1", name: "Bash", input: {} } },
] as const;

const end = (at: Work, sequence: number, status: string) =>
  query(
    "UPDATE turns SET status = $3 WHERE session_id = $1 AND sequence = $2",
    [at.session, sequence, status],
  );

describe("an answer given after its turn ended", () => {
  test("goes once to the thread that asked, in a channel under each report mode or none, and in a direct message", async () => {
    const threads = [
      await work("per_step"),
      await work("progress"),
      await work("notify_only"),
      await work(),
      await work(null, "D0PERSON"),
    ];
    const each = (text: string) =>
      threads.flatMap((at) => inThread(at, text)).sort();
    for (const at of threads) {
      await turn(at, 1, "completed", "I will write once it is done.");
    }
    expect((await passes()).sort()).toEqual(
      each("I will write once it is done."),
    );
    for (const at of threads) await sayAfter(at, 1, said("It is done."));
    expect((await passes()).sort()).toEqual(each("It is done."));
    expect(await passes()).toEqual([]);
  });

  test("read by two passes at once is one post", async () => {
    const at = await work();
    await turn(at, 1, "completed");
    await passes();
    await sayAfter(at, 1, said("done"));
    // Each pass reads the answer owed before the other wrote its row.
    const owed = await store().afterTurnReplies(10);
    expect(owed).toHaveLength(1);
    const stale = { ...store(), afterTurnReplies: async () => owed };
    expect([...(await passes(stale)), ...(await passes(stale))]).toEqual(
      inThread(at, "done"),
    );
  });

  test("is one post for each of several pieces of work, none for a tool's output or a step on the way", async () => {
    const at = await work();
    await turn(at, 1, "completed");
    await passes();
    await sayAfter(at, 1, said("Looking at the first."), toolCall);
    await sayAfter(at, 1, [
      "assistant",
      { text: "a helper's words", parent_tool_use_id: "call-1" },
    ]);
    await sayAfter(
      at,
      1,
      said("Reading the log."),
      toolCall,
      said("first done"),
    );
    await sayAfter(at, 1, said("  "));
    await sayAfter(at, 1, said("second done"));
    expect(await passes()).toEqual(inThread(at, "first done", "second done"));
  });
});

describe("beside the completion reply of a progress or notify_only thread", () => {
  const both = async () => [await work("progress"), await work("notify_only")];
  /** What was posted in the thread of `at`, in order. */
  const there = (at: Work, posted: string[]) =>
    posted.filter((line) => line.startsWith(`${at.place}:${at.thread} `));

  test("held for a later turn that is then cancelled, each goes once, the reply first", async () => {
    const threads = await both();
    for (const at of threads) {
      await turn(at, 1, "completed", "started");
      await turn(at, 2, "queued");
      await sayAfter(at, 1, said("done"));
    }
    expect(await passes()).toEqual([]);
    for (const at of threads) await end(at, 2, "cancelled");
    const posted = await passes();
    for (const at of threads) {
      expect(there(at, posted)).toEqual(inThread(at, "started", "done"));
    }
    expect(await passes()).toEqual([]);
  });

  test("of a turn the work went on past, the answer still goes once", async () => {
    const threads = await both();
    for (const at of threads) {
      await turn(at, 1, "completed", "started");
      await turn(at, 2, "completed", "second answer");
      await sayAfter(at, 1, said("done"));
    }
    const posted = (await passes()).sort();
    for (const at of threads) {
      expect(there(at, posted)).toEqual(inThread(at, "done", "second answer"));
    }
    expect(await passes()).toEqual([]);
  });
});

test("a per_step turn whose own reply is not in yet holds its answer, whatever ended after it", async () => {
  const at = await work("per_step");
  await turn(at, 1, "completed");
  await turn(at, 2, "completed");
  await sayAfter(at, 1, said("done"));
  expect(await store().afterTurnReplies(10)).toEqual([]);
});

test("an answer from before progress and notify_only threads took them is not posted, in an open thread or one closed since; the next one is", async () => {
  const open = [await work("progress"), await work("notify_only")];
  const closed = [await work("progress"), await work("notify_only")];
  for (const at of [...open, ...closed]) await turn(at, 1, "completed");
  await passes();
  for (const at of [...open, ...closed]) {
    await sayAfter(at, 1, said("long past"));
  }
  // As the upgrade leaves the links and events that were there.
  await exec("UPDATE events SET created_at = now() - interval '10 minutes'");
  for (const { link } of closed) {
    await query(
      `UPDATE session_links SET closed_at = now(), closed_reason = 'completed'
       WHERE id = $1`,
      [link],
    );
  }
  expect(await passes()).toEqual([]);
  for (const at of open) await sayAfter(at, 1, said("new"));
  expect((await passes()).sort()).toEqual(
    open.flatMap((at) => inThread(at, "new")).sort(),
  );
});

test("a per_step thread still takes what it was owed before the upgrade", async () => {
  const at = await work("per_step");
  await turn(at, 1, "completed");
  await passes();
  await sayAfter(at, 1, said("owed"));
  await exec("UPDATE events SET created_at = now() - interval '10 minutes'");
  expect(await passes()).toEqual(inThread(at, "owed"));
});

describe("an answer is not posted", () => {
  /** What each leaves unposted in the one thread it befalls. */
  const befalls: Record<string, (at: Work) => Promise<unknown>> = {
    "its session is shown to fewer people": (at) =>
      query(
        `INSERT INTO session_shares (session_id, owner_id, workspace_id, scope)
         VALUES ($1, $2::uuid, $2::uuid, 'private')`,
        [at.session, WORKSPACE],
      ),
    "its thread was let go": (at) =>
      query("UPDATE session_links SET revoked_at = now() WHERE id = $1", [
        at.link,
      ]),
    "its thread is muted": (at) =>
      query("UPDATE session_links SET muted = true WHERE id = $1", [at.link]),
    "its thread hears of no turns": (at) =>
      query("UPDATE session_links SET report_mode = 'none' WHERE id = $1", [
        at.link,
      ]),
    "the message that asked is deleted": (at) =>
      createPostgresSlackSourceMarkStore(db()).markDeleted({
        workspaceId: WORKSPACE,
        teamId: "T0AFTER",
        channelId: at.place,
        ts: at.thread,
        at: new Date(),
      }),
    "its session was deleted": (at) =>
      query(
        `INSERT INTO session_cleanups (session_id, state, notice_id, period_days,
           last_used_at, notified_at, slack_notice, deleted_at, purge_after)
         VALUES ($1, 'deleted', $2, 30, now(), now(), 'sent', now(),
           now() + interval '1 day')`,
        [at.session, crypto.randomUUID()],
      ),
  };

  test("once its session or thread is not to say it, while the channel's others are", async () => {
    const other = await work();
    const threads: [string, Work][] = [["nothing", other]];
    for (const what of Object.keys(befalls)) threads.push([what, await work()]);
    for (const [, at] of threads) await turn(at, 1, "completed");
    await passes();
    // Each answer names what befell its thread, so one posted says which.
    for (const [what, at] of threads) await sayAfter(at, 1, said(what));
    for (const [what, at] of threads) await befalls[what]?.(at);
    expect(await passes()).toEqual(inThread(other, "nothing"));
  });

  test("while its agent is stopped in its channel in an emergency; a direct message's still is", async () => {
    const at = await work();
    const other = await work(null, "D0PERSON");
    for (const each of [at, other]) await turn(each, 1, "completed");
    await passes();
    for (const each of [at, other]) await sayAfter(each, 1, said("done"));
    await query(
      `UPDATE surface_bindings SET mode = 'off', emergency_stopped_at = now(),
         emergency_stop_reason = 'stopped', emergency_stop_prior_mode = 'on'
       WHERE id = $1`,
      [BINDINGS[at.place]],
    );
    expect(await passes()).toEqual(inThread(other, "done"));
  });

  test("while its agent is paused, nor once it is turned on again", async () => {
    const at = await work();
    await turn(at, 1, "completed");
    await passes();
    await sayAfter(at, 1, said("done"));
    const set = (status: string) =>
      query("UPDATE agents SET status = $2 WHERE id = $1", [AGENT, status]);
    await set("paused");
    expect(await passes()).toEqual([]);
    await set("active");
    expect(await passes()).toEqual([]);
    await sayAfter(at, 1, said("later"));
    expect(await passes()).toEqual(inThread(at, "later"));
  });

  test("[보안] after a turn whose answer an emergency stop held back, once the stop is over", async () => {
    const at = await work();
    const stopped = (on: boolean) =>
      query(
        `UPDATE surface_bindings SET mode = $2,
           emergency_stopped_at = CASE WHEN $3 THEN now() END,
           emergency_stop_reason = CASE WHEN $3 THEN 'a drill' END
         WHERE id = $1`,
        [BINDINGS[at.place], on ? "off" : "on", on],
      );
    await stopped(true);
    await turn(at, 1, "completed", "I will write once it is done.");
    expect(await passes()).toEqual([]);
    await stopped(false);
    await sayAfter(at, 1, said("done"));
    expect(await passes()).toEqual([]);
  });

  test.each([
    ["channel", true],
    ["channel", false],
    ["agent", true],
    ["agent", false],
    ["workspace", true],
    ["workspace", false],
  ] as const)(
    "[보안] given before an emergency stop of its %s was over, a pass in between (%p) or not, while the next one is",
    async (reach, passed) => {
      const principal = await person(db(), WORKSPACE, "owner");
      const by = { principal, workspaceId: WORKSPACE, reason: "a drill" };
      const ofAgent = { ...by, agentId: AGENT };
      const ofChannel = { ...ofAgent, bindingId: BINDINGS.C0WORK };
      const ofWorkspace = { ...by, actorUserId: idOf(principal) };
      const channels = createPostgresSurfaceBindingStore(db());
      const agents = createPostgresAgentEmergencyStopStore(db());
      const workspaces = createPostgresWorkspaceEmergencyStopStore(db());
      const { stop, turnOn } = {
        channel: {
          stop: () => channels.emergencyStop(ofChannel),
          turnOn: () => channels.endEmergencyStop(ofChannel),
        },
        agent: {
          stop: () => agents.stop(ofAgent),
          turnOn: () => agents.reenable(ofAgent),
        },
        workspace: {
          stop: () => workspaces.stop(ofWorkspace),
          turnOn: () => workspaces.reenable(ofWorkspace),
        },
      }[reach];
      const at = await work();
      await turn(at, 1, "completed");
      await passes();
      await sayAfter(at, 1, said("before"));
      expect((await stop()).outcome).toBe("stopped");
      await sayAfter(at, 1, said("during"));
      if (passed) expect(await passes()).toEqual([]);
      expect(["ended", "reenabled"]).toContain((await turnOn()).outcome);
      expect(await passes()).toEqual([]);
      await sayAfter(at, 1, said("later"));
      expect(await passes()).toEqual(inThread(at, "later"));
    },
  );

  test("[보안] of the stopped channel alone: a direct message still gets its answers from before the stop", async () => {
    const principal = await person(db(), WORKSPACE, "owner");
    const channel = {
      principal,
      workspaceId: WORKSPACE,
      agentId: AGENT,
      bindingId: BINDINGS.C0WORK,
      reason: "a drill",
    };
    const channels = createPostgresSurfaceBindingStore(db());
    const there = await work("per_step", "D0PERSON");
    const after = await work("per_step", "D0PERSON");
    await turn(after, 1, "completed");
    await passes();
    await turn(there, 1, "completed", "The answer.");
    await sayAfter(after, 1, said("done"));
    expect((await channels.emergencyStop(channel)).outcome).toBe("stopped");
    expect((await channels.endEmergencyStop(channel)).outcome).toBe("ended");
    expect((await passes()).sort()).toEqual(
      [...inThread(there, "The answer."), ...inThread(after, "done")].sort(),
    );
  });
});
