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
  test.each([
    ["per_step", "C0WORK"],
    ["progress", "C0WORK"],
    ["notify_only", "C0WORK"],
    [null, "C0WORK"],
    [null, "D0PERSON"],
  ] as const)(
    "goes once to the thread that asked, under report mode %s in %s",
    async (mode, place) => {
      const at = await work(mode, place);
      await turn(at, 1, "completed", "I will write once it is done.");
      expect(await passes()).toEqual(
        inThread(at, "I will write once it is done."),
      );
      await sayAfter(at, 1, said("It is done."));
      expect(await passes()).toEqual(inThread(at, "It is done."));
      expect(await passes()).toEqual([]);
    },
  );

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

describe.each(["progress", "notify_only"])(
  "beside the completion reply of a %s thread",
  (mode) => {
    test("held for a later turn that is then cancelled, each goes once, the reply first", async () => {
      const at = await work(mode);
      await turn(at, 1, "completed", "started");
      await turn(at, 2, "queued");
      await sayAfter(at, 1, said("done"));
      expect(await passes()).toEqual([]);
      await end(at, 2, "cancelled");
      expect(await passes()).toEqual(inThread(at, "started", "done"));
      expect(await passes()).toEqual([]);
    });

    test("of a turn the work went on past, the answer still goes once", async () => {
      const at = await work(mode);
      await turn(at, 1, "completed", "started");
      await turn(at, 2, "completed", "second answer");
      await sayAfter(at, 1, said("done"));
      expect((await passes()).sort()).toEqual(
        inThread(at, "done", "second answer"),
      );
      expect(await passes()).toEqual([]);
    });
  },
);

test("a per_step turn whose own reply is not in yet holds its answer, whatever ended after it", async () => {
  const at = await work("per_step");
  await turn(at, 1, "completed");
  await turn(at, 2, "completed");
  await sayAfter(at, 1, said("done"));
  expect(await store().afterTurnReplies(10)).toEqual([]);
});

describe.each(["progress", "notify_only"])(
  "an answer from before threads of report mode %s took them",
  (mode) => {
    test("is not posted, in an open thread or one closed since; the next one is", async () => {
      const open = await work(mode);
      const closed = await work(mode);
      for (const at of [open, closed]) {
        await turn(at, 1, "completed");
        await passes();
        await sayAfter(at, 1, said("long past"));
      }
      // As the upgrade leaves the links and events that were there.
      await exec(
        "UPDATE events SET created_at = now() - interval '10 minutes'",
      );
      await query(
        `UPDATE session_links SET closed_at = now(), closed_reason = 'completed'
         WHERE id = $1`,
        [closed.link],
      );
      expect(await passes()).toEqual([]);
      await sayAfter(open, 1, said("new"));
      expect(await passes()).toEqual(inThread(open, "new"));
    });
  },
);

test("a per_step thread still takes what it was owed before the upgrade", async () => {
  const at = await work("per_step");
  await turn(at, 1, "completed");
  await passes();
  await sayAfter(at, 1, said("owed"));
  await exec("UPDATE events SET created_at = now() - interval '10 minutes'");
  expect(await passes()).toEqual(inThread(at, "owed"));
});

describe("an answer is not posted", () => {
  const share = (at: Work, scope: string) =>
    query(
      `INSERT INTO session_shares (session_id, owner_id, workspace_id, scope)
       VALUES ($1, $2::uuid, $2::uuid, $3)`,
      [at.session, WORKSPACE, scope],
    );
  test.each<[string, (at: Work) => Promise<unknown>]>([
    ["once its session is shown to fewer people", (at) => share(at, "private")],
    [
      "once its thread was let go",
      (at) =>
        query("UPDATE session_links SET revoked_at = now() WHERE id = $1", [
          at.link,
        ]),
    ],
    [
      "while its thread is muted",
      (at) =>
        query("UPDATE session_links SET muted = true WHERE id = $1", [at.link]),
    ],
    [
      "in a thread that hears of no turns",
      (at) =>
        query("UPDATE session_links SET report_mode = 'none' WHERE id = $1", [
          at.link,
        ]),
    ],
    [
      "while its agent is stopped in an emergency",
      (at) =>
        query(
          `UPDATE surface_bindings SET mode = 'off', emergency_stopped_at = now(),
             emergency_stop_reason = 'stopped', emergency_stop_prior_mode = 'on'
           WHERE id = $1`,
          [BINDINGS[at.place]],
        ),
    ],
    [
      "once the message that asked is deleted",
      (at) =>
        createPostgresSlackSourceMarkStore(db()).markDeleted({
          workspaceId: WORKSPACE,
          teamId: "T0AFTER",
          channelId: at.place,
          ts: at.thread,
          at: new Date(),
        }),
    ],
  ])("%s", async (_name, change) => {
    const at = await work();
    const other = await work(null, "D0PERSON");
    for (const each of [at, other]) await turn(each, 1, "completed");
    await passes();
    for (const each of [at, other]) await sayAfter(each, 1, said("done"));
    await change(at);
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
      const principal = await person(db(), WORKSPACE, "admin");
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
    const principal = await person(db(), WORKSPACE, "admin");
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

  test("of a session that was deleted", async () => {
    const at = await work();
    await turn(at, 1, "completed");
    await passes();
    await sayAfter(at, 1, said("done"));
    await query(
      `INSERT INTO session_cleanups (session_id, state, notice_id, period_days,
         last_used_at, notified_at, slack_notice, deleted_at, purge_after)
       VALUES ($1, 'deleted', $2, 30, now(), now(), 'sent', now(),
         now() + interval '1 day')`,
      [at.session, crypto.randomUUID()],
    );
    expect(await passes()).toEqual([]);
  });
});
