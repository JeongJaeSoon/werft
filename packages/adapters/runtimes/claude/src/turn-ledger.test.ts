import { describe, expect, test } from "bun:test";

import { TurnLedger } from "./turn-ledger.ts";

const ready = {
  status: "ready" as const,
  checkpoint: { engine: "claude", resume: "s1", sdkVersion: "0.3.358" },
};
const running = {
  status: "rejected" as const,
  reason: "turn_in_flight" as const,
  detail: "A turn is still running",
};

describe("turn ledger", () => {
  test("keeps rejecting until a result has consumed every queued uuid", () => {
    const ledger = new TurnLedger();
    expect(ledger.prepareCheckpoint()).toEqual({
      status: "rejected",
      reason: "no_engine_session",
      detail: "No SDK session has started",
    });
    ledger.queued("a");
    ledger.queued("b");
    ledger.observe({ type: "system", subtype: "init", session_id: "s1" });
    ledger.observe({
      type: "result",
      session_id: "s1",
      user_message_uuid: "a",
    });
    expect(ledger.prepareCheckpoint()).toEqual(running);
    ledger.observe({ type: "assistant" });
    expect(ledger.prepareCheckpoint()).toEqual(running);
    ledger.observe({
      type: "result",
      session_id: "s1",
      user_message_uuid: "b",
    });
    expect(ledger.prepareCheckpoint()).toEqual(ready);
  });

  test("one result can settle several sends folded into a single turn", () => {
    const ledger = new TurnLedger("s1");
    ledger.queued("a");
    ledger.queued("b");
    ledger.observe({
      type: "result",
      session_id: "s1",
      user_message_uuid: "b",
      user_message_uuids: ["a", "b"],
    });
    expect(ledger.prepareCheckpoint()).toEqual(ready);
  });

  test("settles every input queued before the batch's last uuid, past the 64-entry cap", () => {
    const ledger = new TurnLedger("s1");
    const uuids = Array.from({ length: 70 }, (_, i) => `u${i}`);
    for (const uuid of uuids) ledger.queued(uuid);
    ledger.observe({
      type: "result",
      session_id: "s1",
      user_message_uuid: "u64",
      user_message_uuids: uuids.slice(1, 65),
    });
    expect(ledger.prepareCheckpoint()).toEqual(running);
    ledger.observe({
      type: "result",
      session_id: "s1",
      user_message_uuid: "u69",
      user_message_uuids: uuids.slice(65),
    });
    expect(ledger.prepareCheckpoint()).toEqual(ready);
  });

  test("release() drops an input that never reached the engine", () => {
    const ledger = new TurnLedger("s1");
    ledger.queued("a");
    ledger.release("a");
    expect(ledger.prepareCheckpoint()).toEqual(ready);
  });

  test("a result without uuid attribution settles nothing", () => {
    const ledger = new TurnLedger("s1");
    ledger.queued("a");
    ledger.observe({
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      queued_turn_count: 1,
      session_id: "s1",
    });
    expect(ledger.prepareCheckpoint()).toEqual(running);
    ledger.observe({
      type: "result",
      session_id: "s1",
      user_message_uuid: "a",
    });
    expect(ledger.prepareCheckpoint()).toEqual(ready);
  });

  test("refuses to queue a uuid that is already pending", () => {
    const ledger = new TurnLedger("s1");
    ledger.queued("a");
    expect(() => ledger.queued("a")).toThrow("Input uuid is already queued: a");
    ledger.observe({
      type: "result",
      session_id: "s1",
      user_message_uuid: "a",
    });
    ledger.queued("a");
    expect(ledger.prepareCheckpoint()).toEqual(running);
  });

  test("informational frames after a result do not reopen an idle turn", () => {
    const ledger = new TurnLedger("s1");
    ledger.queued("a");
    ledger.observe({
      type: "result",
      session_id: "s1",
      user_message_uuid: "a",
    });
    ledger.observe({ type: "tool_use_summary" });
    expect(ledger.prepareCheckpoint()).toEqual(ready);
  });

  test("a resumed run is checkpointable until new input is queued", () => {
    const ledger = new TurnLedger("s1");
    expect(ledger.prepareCheckpoint()).toEqual(ready);
    ledger.queued("a");
    expect(ledger.prepareCheckpoint()).toEqual(running);
  });

  test("refuses to checkpoint a run whose mirror dropped a batch, however the turn ended", () => {
    const ledger = new TurnLedger("s1");
    ledger.queued("a");
    ledger.observe({
      type: "system",
      subtype: "mirror_error",
      session_id: "s1",
      error: "append rejected",
      key: { projectKey: "-workspace", sessionId: "s1" },
    });
    // The SDK keeps going and the turn comes back successful; the transcript in
    // the store is still short the entries that batch carried.
    ledger.observe({
      type: "result",
      session_id: "s1",
      user_message_uuid: "a",
    });

    expect(ledger.prepareCheckpoint()).toEqual({
      status: "rejected",
      reason: "mirror_error",
      detail: "Transcript mirror dropped a root batch: append rejected",
    });
  });

  test("names the subagent whose mirror failed and keeps the first failure", () => {
    const ledger = new TurnLedger("s1");
    ledger.observe({
      type: "system",
      subtype: "mirror_error",
      session_id: "s1",
      error: "timed out",
      key: { projectKey: "-workspace", sessionId: "s1", subpath: "agents/rev" },
    });
    ledger.observe({
      type: "system",
      subtype: "mirror_error",
      session_id: "s1",
      error: "second failure",
      key: { projectKey: "-workspace", sessionId: "s1" },
    });

    expect(ledger.prepareCheckpoint()).toEqual({
      status: "rejected",
      reason: "mirror_error",
      detail:
        "Transcript mirror dropped a subagent agents/rev batch: timed out",
    });
  });

  test("allows exactly one event consumer", () => {
    const ledger = new TurnLedger();
    ledger.claimConsumer();
    expect(() => ledger.claimConsumer()).toThrow(
      "AgentRun events can only be consumed once",
    );
  });
});

describe("checkpoint quiescence", () => {
  test("a tool the gate admitted blocks a checkpoint until a hook settles it", () => {
    const ledger = new TurnLedger("s1");
    expect(ledger.toolStarting("toolu_1")).toEqual({ allowed: true });
    expect(ledger.prepareCheckpoint()).toEqual({
      status: "rejected",
      reason: "tool_in_flight",
      detail: "1 tool call(s) still running",
    });
    ledger.toolSettled("toolu_1");
    expect(ledger.prepareCheckpoint()).toEqual(ready);
  });

  test("a tool_result settles a tool no hook reported the end of", () => {
    const ledger = new TurnLedger("s1");
    ledger.toolStarting("toolu_1");
    ledger.toolStarting("toolu_2");
    ledger.observe({
      type: "user",
      parent_tool_use_id: "toolu_task",
      message: {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "toolu_1", is_error: true },
        ],
      },
    });
    expect(ledger.prepareCheckpoint()).toMatchObject({
      reason: "tool_in_flight",
    });
    ledger.observe({
      type: "user",
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "toolu_2" }],
      },
    });
    expect(ledger.prepareCheckpoint()).toEqual(ready);
  });

  test("a background subagent is background work in the middle of a call too; a shell beside a call is not", () => {
    const ledger = new TurnLedger("s1");
    const tasks = (...types: string[]) =>
      ledger.observe({
        type: "system",
        subtype: "background_tasks_changed",
        tasks: types.map((type) => ({ task_id: type, task_type: type })),
      });
    const reason = () => {
      const verdict = ledger.prepareCheckpoint();
      return verdict.status === "rejected" ? verdict.reason : verdict.status;
    };
    ledger.queued("a");
    ledger.toolStarting("toolu_sub");
    tasks("local_agent", "local_bash");
    expect(reason()).toBe("turn_in_flight");
    ledger.observe({
      type: "result",
      session_id: "s1",
      user_message_uuid: "a",
    });
    expect(reason()).toBe("background_writer");
    // Waiting on a person, it is not to be stopped for a seat.
    ledger.permissionStarting("toolu_ask");
    expect(reason()).toBe("tool_in_flight");
    ledger.permissionSettled("toolu_ask");
    tasks("local_bash");
    expect(reason()).toBe("tool_in_flight");
  });

  test("an open permission callback is a tool about to run", () => {
    const ledger = new TurnLedger("s1");
    expect(ledger.permissionStarting("toolu_1")).toEqual({ allowed: true });
    expect(ledger.prepareCheckpoint()).toMatchObject({
      reason: "tool_in_flight",
    });
    ledger.permissionSettled("toolu_1");
    expect(ledger.prepareCheckpoint()).toEqual(ready);
  });

  test("parkable while every admitted tool waits on its permission callback", () => {
    const ledger = new TurnLedger("s1");
    expect(ledger.parkable()).toEqual({ ok: true, resume: "s1" });
    ledger.toolStarting("toolu_ask");
    ledger.permissionStarting("toolu_ask");
    expect(ledger.parkable()).toEqual({ ok: true, resume: "s1" });
    // An auto-allowed sibling is executing: a park would cut it mid-write.
    ledger.toolStarting("toolu_run");
    expect(ledger.parkable()).toEqual({ ok: false, reason: "tool_executing" });
    ledger.toolSettled("toolu_run");
    expect(ledger.parkable()).toEqual({ ok: true, resume: "s1" });
    // An allowed callback hands its tool over to run.
    ledger.permissionSettled("toolu_ask");
    expect(ledger.parkable()).toEqual({ ok: false, reason: "tool_executing" });
  });

  test("a turn whose mirror dropped a batch cannot park on a checkpoint", () => {
    const ledger = new TurnLedger("s1");
    ledger.observe({
      type: "system",
      subtype: "mirror_error",
      error: "bucket unreachable",
    });
    expect(ledger.parkable()).toEqual({
      ok: false,
      reason: "checkpoint_unavailable",
      detail: "Transcript mirror dropped a root batch: bucket unreachable",
    });
    expect(new TurnLedger().parkable()).toMatchObject({
      reason: "checkpoint_unavailable",
    });
  });

  test("a background task keeps a turn from parking", () => {
    const ledger = new TurnLedger("s1");
    ledger.observe({
      type: "system",
      subtype: "background_tasks_changed",
      tasks: [{ task_id: "bash_1" }],
    });
    // Marked: waiting for the next tool call would not end it.
    expect(ledger.parkable()).toEqual({
      ok: false,
      reason: "tool_executing",
      background: true,
    });
    // A tool call that runs passes on its own, whatever is in the background.
    ledger.toolStarting("toolu_run");
    expect(ledger.parkable()).toEqual({ ok: false, reason: "tool_executing" });
    ledger.toolSettled("toolu_run");
    expect(ledger.parkable()).toMatchObject({ background: true });
  });

  test("a Monitor watch counts as background work, whichever task the engine runs it as, ambient included", () => {
    // As the pinned engine reports them: a command watch is a local_bash
    // task of shell_kind monitor, the others are monitor tasks of their own.
    const watches = [
      { task_type: "local_bash", shell_kind: "monitor" },
      { task_type: "monitor_mcp" },
      { task_type: "monitor_ws", ambient: true },
    ];
    for (const watch of watches) {
      const ledger = new TurnLedger("s1");
      ledger.observe({
        type: "system",
        subtype: "background_tasks_changed",
        tasks: [{ task_id: "m1", description: "watch the build", ...watch }],
      });
      expect(ledger.parkable()).toEqual({
        ok: false,
        reason: "tool_executing",
        background: true,
      });
    }
  });

  test("a background task keeps writing after the turn's result", () => {
    const ledger = new TurnLedger("s1");
    ledger.queued("a");
    ledger.observe({
      type: "system",
      subtype: "background_tasks_changed",
      tasks: [{ task_id: "bash_1", task_type: "local_bash", description: "" }],
    });
    ledger.observe({
      type: "result",
      session_id: "s1",
      user_message_uuid: "a",
    });
    expect(ledger.prepareCheckpoint()).toEqual({
      status: "rejected",
      reason: "background_writer",
      detail: "Background task(s) still running: bash_1",
    });
    // Replace semantics: the next level names every task still alive.
    ledger.observe({
      type: "system",
      subtype: "background_tasks_changed",
      tasks: [],
    });
    expect(ledger.prepareCheckpoint()).toEqual(ready);
  });

  test("an answer the engine gives with no input pending is in flight until its result", () => {
    const ledger = new TurnLedger("s1");
    ledger.queued("a");
    ledger.observe({
      type: "result",
      session_id: "s1",
      user_message_uuid: "a",
    });
    expect(ledger.prepareCheckpoint()).toEqual(ready);
    // A background task ended and the engine says so on its own.
    ledger.observe({
      type: "assistant",
      session_id: "s1",
      parent_tool_use_id: null,
      message: { role: "assistant", content: [{ type: "text", text: "done" }] },
    });
    expect(ledger.prepareCheckpoint()).toMatchObject({
      reason: "turn_in_flight",
    });
    ledger.observe({ type: "result", session_id: "s1" });
    expect(ledger.prepareCheckpoint()).toEqual(ready);
  });

  test("a background task's notification with no input pending opens the engine's answer to it before a word of it", () => {
    const ledger = new TurnLedger("s1");
    ledger.observe({
      type: "system",
      subtype: "task_notification",
      session_id: "s1",
    });
    // The transcript holds the notification and not yet the answer.
    expect(ledger.prepareCheckpoint()).toMatchObject({
      reason: "turn_in_flight",
    });
    ledger.observe({ type: "result", session_id: "s1" });
    expect(ledger.prepareCheckpoint()).toEqual(ready);
  });

  test("a task the engine was asked to stop opens no answer, as the engine gives none", () => {
    const ledger = new TurnLedger("s1");
    ledger.observe({
      type: "system",
      subtype: "task_notification",
      status: "stopped",
      session_id: "s1",
    });
    expect(ledger.prepareCheckpoint()).toEqual(ready);
  });

  test("the live background tasks are offered to be stopped by kind", () => {
    const ledger = new TurnLedger("s1");
    ledger.observe({
      type: "system",
      subtype: "background_tasks_changed",
      session_id: "s1",
      tasks: [
        { task_id: "sh", task_type: "local_bash", description: "serve" },
        { task_id: "sub", task_type: "local_agent", description: "look" },
      ],
    });
    expect(ledger.backgroundShellTaskIds()).toEqual(["sh"]);
    expect(ledger.backgroundSubagentIds()).toEqual(["sub"]);
  });

  test("a background shell is known by the command of the call that started it", () => {
    const ledger = new TurnLedger("s1");
    const call = (id: string, command: string) => ({
      type: "tool_use",
      id,
      name: "Bash",
      input: { command, run_in_background: true },
    });
    ledger.observe({
      type: "assistant",
      session_id: "s1",
      message: { content: [call("t1", "bun dev"), call("t2", "bun test")] },
    });
    for (const [task_id, tool_use_id] of [
      ["a", "t1"],
      ["b", "t2"],
    ]) {
      ledger.observe({
        type: "system",
        subtype: "task_started",
        session_id: "s1",
        task_id,
        tool_use_id,
      });
    }
    ledger.observe({
      type: "system",
      subtype: "background_tasks_changed",
      session_id: "s1",
      tasks: [
        { task_id: "a", task_type: "local_bash" },
        { task_id: "b", task_type: "local_bash" },
        { task_id: "c", task_type: "local_bash" },
        { task_id: "d", task_type: "local_agent" },
      ],
    });

    expect(ledger.liveBackgroundTasks()).toEqual([
      { id: "a", command: "bun dev" },
      { id: "b", command: "bun test" },
      { id: "c", command: null },
      { id: "d", command: null },
    ]);
    expect(ledger.backgroundShellTaskIds((c) => c === "bun dev")).toEqual([
      "a",
    ]);
  });

  test("an init with no input pending opens the engine's answer before a word of it", () => {
    const ledger = new TurnLedger("s1");
    // A wakeup's answer: no notification comes ahead of it.
    ledger.observe({ type: "system", subtype: "init", session_id: "s1" });
    expect(ledger.prepareCheckpoint()).toEqual({
      status: "rejected",
      reason: "turn_in_flight",
      detail: "A turn is still running",
    });
    ledger.observe({ type: "result", session_id: "s1" });
    expect(ledger.prepareCheckpoint()).toEqual(ready);
    expect(ledger.endedUnprompted()).toBe(true);
  });

  test("an init with no input pending under a lease refuses that lease's capture until it is given back", () => {
    const ledger = new TurnLedger("s1");
    const grant = ledger.leaseCheckpoint();
    ledger.observe({ type: "system", subtype: "init", session_id: "s1" });
    ledger.observe({ type: "result", session_id: "s1" });
    expect(ledger.prepareCheckpoint()).toEqual({
      status: "rejected",
      reason: "turn_in_flight",
      detail: "A turn is still running",
    });
    grant.lease?.release();
    expect(ledger.prepareCheckpoint()).toEqual(ready);
  });

  test("the init of a turn whose input is pending marks no answer of the engine's own", () => {
    const ledger = new TurnLedger("s1");
    ledger.queued("a");
    ledger.observe({ type: "system", subtype: "init", session_id: "s1" });
    ledger.observe({
      type: "result",
      session_id: "s1",
      user_message_uuid: "a",
    });
    expect(ledger.endedUnprompted()).toBe(false);
    expect(ledger.prepareCheckpoint()).toEqual(ready);
  });

  test("a subagent's init or reply with no input pending opens no answer", () => {
    const ledger = new TurnLedger("s1");
    ledger.observe({
      type: "system",
      subtype: "init",
      session_id: "s1",
      parent_tool_use_id: "toolu_task",
    });
    ledger.observe({
      type: "assistant",
      session_id: "s1",
      parent_tool_use_id: "toolu_task",
      message: { role: "assistant", content: [{ type: "text", text: "sub" }] },
    });
    expect(ledger.prepareCheckpoint()).toEqual(ready);
  });

  test("the result of an answer the engine began on its own is marked so, though an input was queued while it ran", () => {
    const ledger = new TurnLedger("s1");
    ledger.observe({
      type: "system",
      subtype: "task_notification",
      session_id: "s1",
    });
    ledger.observe({ type: "system", subtype: "init", session_id: "s1" });
    ledger.queued("b");
    ledger.observe({ type: "result", session_id: "s1" });
    expect(ledger.endedUnprompted()).toBe(true);
    expect(ledger.pendingUuids()).toEqual(["b"]);
    ledger.observe({
      type: "result",
      session_id: "s1",
      user_message_uuid: "b",
    });
    expect(ledger.endedUnprompted()).toBe(false);
  });

  test("the notification of an ambient task, or of one kept out of the transcript, opens no answer", () => {
    const ledger = new TurnLedger("s1");
    ledger.observe({
      type: "system",
      subtype: "task_notification",
      session_id: "s1",
      ambient: true,
    });
    ledger.observe({
      type: "system",
      subtype: "task_notification",
      session_id: "s1",
      skip_transcript: true,
    });
    expect(ledger.prepareCheckpoint()).toEqual(ready);
  });

  test("an answer that begins while a checkpoint holds the lease shows through the lease", () => {
    const ledger = new TurnLedger("s1");
    const grant = ledger.leaseCheckpoint();
    expect(ledger.prepareCheckpoint()).toMatchObject({
      reason: "checkpoint_lease_held",
    });
    // The task left the run's list before its notification came.
    ledger.observe({
      type: "system",
      subtype: "task_notification",
      session_id: "s1",
    });
    expect(ledger.prepareCheckpoint()).toMatchObject({
      reason: "turn_in_flight",
    });
    // However soon that answer ends: the capture under this lease may hold
    // the notification without it.
    ledger.observe({ type: "result", session_id: "s1" });
    expect(ledger.prepareCheckpoint()).toMatchObject({
      reason: "turn_in_flight",
    });
    grant.lease?.release();
    expect(ledger.prepareCheckpoint()).toEqual(ready);
  });

  test("a subagent's output with no input pending opens no answer of the run's own", () => {
    const ledger = new TurnLedger("s1");
    ledger.observe({
      type: "assistant",
      session_id: "s1",
      parent_tool_use_id: "toolu_task",
      message: { role: "assistant", content: [] },
    });
    expect(ledger.prepareCheckpoint()).toEqual(ready);
  });

  test("a lost stream proves nothing about the tools and tasks it left", () => {
    const ledger = new TurnLedger("s1");
    ledger.toolStarting("toolu_1");
    ledger.streamEnded();
    expect(ledger.prepareCheckpoint()).toMatchObject({
      reason: "tool_in_flight",
    });
    ledger.toolSettled("toolu_1");
    ledger.observe({
      type: "system",
      subtype: "background_tasks_changed",
      tasks: [{ task_id: "agent_1", task_type: "local_agent", ambient: true }],
    });
    ledger.streamEnded();
    // Ambient only means "not activity"; it says nothing about writing.
    expect(ledger.prepareCheckpoint()).toMatchObject({
      reason: "background_writer",
    });
  });

  test("a backgrounded tool's placeholder result settles the call, not its task", () => {
    const ledger = new TurnLedger("s1");
    ledger.toolStarting("toolu_bg");
    ledger.observe({
      type: "system",
      subtype: "background_tasks_changed",
      tasks: [{ task_id: "bash_1", task_type: "local_bash" }],
    });
    ledger.observe({
      type: "user",
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "toolu_bg" }],
      },
    });
    expect(ledger.prepareCheckpoint()).toMatchObject({
      reason: "background_writer",
    });
  });
});

describe("checkpoint lease", () => {
  test("refuses every new tool, permission and input while it is held", () => {
    const ledger = new TurnLedger("s1");
    const grant = ledger.leaseCheckpoint();
    expect(grant.preparation).toEqual(ready);
    const refused = {
      allowed: false,
      message: expect.stringContaining("The session is being saved"),
    };
    expect(ledger.toolStarting("toolu_1")).toEqual(refused);
    expect(ledger.permissionStarting("toolu_2")).toEqual(refused);
    expect(() => ledger.queued("next")).toThrow(
      "A checkpoint is being captured; input next waits",
    );
    grant.lease?.release();
    expect(ledger.toolStarting("toolu_1")).toEqual({ allowed: true });
  });

  test("is not granted while the run is not quiescent", () => {
    const ledger = new TurnLedger("s1");
    ledger.toolStarting("toolu_1");
    expect(ledger.leaseCheckpoint()).toEqual({
      lease: null,
      preparation: {
        status: "rejected",
        reason: "tool_in_flight",
        detail: "1 tool call(s) still running",
      },
    });
    // A refused lease leaves nothing held: the tool that is running can end
    // and another can start.
    ledger.toolSettled("toolu_1");
    expect(ledger.toolStarting("toolu_2")).toEqual({ allowed: true });
  });

  test("a second checkpoint is blocked while the first holds the lease", () => {
    const ledger = new TurnLedger("s1");
    const first = ledger.leaseCheckpoint();
    const held = {
      status: "rejected" as const,
      reason: "checkpoint_lease_held" as const,
      detail: "Another checkpoint holds the lease",
    };
    expect(ledger.leaseCheckpoint()).toEqual({
      lease: null,
      preparation: held,
    });
    expect(ledger.prepareCheckpoint()).toEqual(held);
    first.lease?.release();
    expect(ledger.prepareCheckpoint()).toEqual(ready);
  });

  test("a stale grant's release does not release a later lease", () => {
    const ledger = new TurnLedger("s1");
    const first = ledger.leaseCheckpoint();
    first.lease?.release();
    const second = ledger.leaseCheckpoint();
    first.lease?.release();
    expect(ledger.prepareCheckpoint()).toMatchObject({
      reason: "checkpoint_lease_held",
    });
    second.lease?.release();
    expect(ledger.prepareCheckpoint()).toEqual(ready);
  });
});

describe("approval-wait checkpoint", () => {
  test("is ready mid-turn once every admitted call has settled or waits on a person", () => {
    const ledger = new TurnLedger("s1");
    ledger.queued("a");
    expect(ledger.prepareCheckpoint("approval_wait")).toMatchObject({
      reason: "turn_in_flight",
      detail: "No permission callback is waiting",
    });
    ledger.toolStarting("toolu_ask");
    ledger.permissionStarting("toolu_ask");
    ledger.toolStarting("toolu_run");
    expect(ledger.prepareCheckpoint("approval_wait")).toMatchObject({
      reason: "tool_in_flight",
    });
    ledger.toolSettled("toolu_run");
    expect(ledger.prepareCheckpoint("approval_wait")).toEqual(ready);
    // The turn itself is still running: a turn-end checkpoint is not.
    expect(ledger.prepareCheckpoint().status).toBe("rejected");
    expect(ledger.awaitingIds()).toEqual(["toolu_ask"]);

    const grant = ledger.leaseCheckpoint("approval_wait");
    expect(grant.preparation).toEqual(ready);
    expect(ledger.toolStarting("toolu_next").allowed).toBe(false);
    expect(ledger.prepareCheckpoint("approval_wait")).toMatchObject({
      reason: "checkpoint_lease_held",
    });
    grant.lease?.release();
    expect(ledger.toolStarting("toolu_next").allowed).toBe(true);
  });

  test("a refused call put to a person waits as a permission callback does: checkpointable and parkable, and owed no result until its hook returns", () => {
    const ledger = new TurnLedger("s1");
    ledger.queued("a");
    ledger.toolStarting("toolu_refused");
    expect(ledger.parkable()).toEqual({ ok: false, reason: "tool_executing" });

    ledger.refusalWaiting("toolu_refused");
    expect(ledger.prepareCheckpoint("approval_wait")).toEqual(ready);
    expect(ledger.parkable()).toEqual({ ok: true, resume: "s1" });
    expect(ledger.awaitingIds()).toEqual(["toolu_refused"]);
    // The engine writes its result only after the hook: none is owed yet.
    expect(ledger.unmirroredResults(new Set())).toEqual([]);

    ledger.permissionSettled("toolu_refused");
    ledger.toolSettled("toolu_refused");
    expect(ledger.awaitingIds()).toEqual([]);
    expect(ledger.unmirroredResults(new Set())).toEqual(["toolu_refused"]);
  });

  test("a refused call inside a subagent never parks, so its allow is never carried to the main thread: the call that runs the subagent is still executing", () => {
    const ledger = new TurnLedger("s1");
    ledger.queued("a");
    ledger.toolStarting("toolu_agent");
    ledger.toolStarting("toolu_inner");
    ledger.refusalWaiting("toolu_inner");
    expect(ledger.parkable()).toEqual({ ok: false, reason: "tool_executing" });
  });

  test.each(["refusalWaiting", "permissionStarting"] as const)(
    "a subagent's call that waits (%s) neither parks nor is checkpointed though the engine lists no task, until it is answered",
    (waits) => {
      const ledger = new TurnLedger("s1");
      ledger.queued("a");
      ledger.toolStarting("toolu_main");
      ledger[waits]("toolu_main");
      expect(ledger.parkable()).toEqual({ ok: true, resume: "s1" });
      ledger.toolStarting("toolu_inner");
      ledger[waits]("toolu_inner", "agent_1");
      expect(ledger.parkable()).toEqual({
        ok: false,
        reason: "tool_executing",
        background: true,
      });
      expect(ledger.prepareCheckpoint("approval_wait")).toMatchObject({
        status: "rejected",
        reason: "background_writer",
      });
      ledger.permissionSettled("toolu_inner");
      ledger.toolSettled("toolu_inner");
      expect(ledger.parkable()).toEqual({ ok: true, resume: "s1" });
      expect(ledger.prepareCheckpoint("approval_wait").status).toBe("ready");
    },
  );

  test("a subagent's call asked about twice at once does not park until both are answered", () => {
    const ledger = new TurnLedger("s1");
    ledger.queued("a");
    ledger.toolStarting("toolu_inner");
    ledger.permissionStarting("toolu_inner", "agent_1");
    ledger.permissionStarting("toolu_inner", "agent_1");
    ledger.permissionSettled("toolu_inner");
    expect(ledger.parkable()).toMatchObject({ ok: false, background: true });
    ledger.permissionSettled("toolu_inner");
    ledger.toolSettled("toolu_inner");
    expect(ledger.parkable()).toEqual({ ok: true, resume: "s1" });
  });

  test("names the settled calls whose results the mirror does not hold, until it does", () => {
    const ledger = new TurnLedger("s1");
    ledger.toolStarting("toolu_1");
    ledger.toolSettled("toolu_1");
    ledger.observe({
      type: "user",
      message: {
        content: [{ type: "tool_result", tool_use_id: "toolu_2" }],
      },
    });
    expect(ledger.unmirroredResults(new Set())).toEqual(["toolu_1", "toolu_2"]);
    expect(ledger.unmirroredResults(new Set(["toolu_1"]))).toEqual(["toolu_2"]);
    // Forgotten once mirrored, whatever a later caller passes.
    expect(ledger.unmirroredResults(new Set())).toEqual(["toolu_2"]);
  });

  test("tells of each answer the engine begins on its own once, at its first frame", () => {
    const ledger = new TurnLedger("s1");
    let began = 0;
    ledger.onUnpromptedStart(() => {
      began += 1;
    });

    ledger.observe({ type: "system", subtype: "init", session_id: "s1" });
    expect(began).toBe(1);
    ledger.observe({
      type: "assistant",
      session_id: "s1",
      parent_tool_use_id: null,
    });
    expect(began).toBe(1);
    ledger.observe({ type: "result", session_id: "s1" });
    ledger.observe({
      type: "system",
      subtype: "task_notification",
      session_id: "s1",
    });
    expect(began).toBe(2);
  });

  test("tells of no answer a pending input or a subagent begins", () => {
    const ledger = new TurnLedger("s1");
    let began = 0;
    ledger.onUnpromptedStart(() => {
      began += 1;
    });

    ledger.queued("a");
    ledger.observe({ type: "system", subtype: "init", session_id: "s1" });
    ledger.observe({
      type: "result",
      session_id: "s1",
      user_message_uuid: "a",
    });
    ledger.observe({
      type: "system",
      subtype: "init",
      session_id: "s1",
      parent_tool_use_id: "toolu_task",
    });
    expect(began).toBe(0);
  });

  test("keeps what each live background task says it is doing", () => {
    const ledger = new TurnLedger("s1");
    expect(ledger.backgroundTaskDescriptions()).toEqual([]);

    ledger.observe({
      type: "system",
      subtype: "background_tasks_changed",
      tasks: [
        {
          task_id: "m1",
          task_type: "local_bash",
          description: "watch the build",
        },
        { task_id: "b1", task_type: "local_bash", description: 7 },
      ],
    });
    expect(ledger.backgroundTaskDescriptions()).toEqual([
      "watch the build",
      "",
    ]);

    ledger.observe({
      type: "system",
      subtype: "background_tasks_changed",
      tasks: [],
    });
    expect(ledger.backgroundTaskDescriptions()).toEqual([]);
  });
});

describe("calls that never ran", () => {
  const results = (...ids: string[]) => ({
    type: "user",
    message: {
      content: ids.map((id) => ({ type: "tool_result", tool_use_id: id })),
    },
  });
  const held = () => {
    let refuse = (_: Error) => {};
    const guard = () =>
      new Promise<void>((_, reject) => {
        refuse = reject;
      });
    return { guard, refuse: () => refuse(new Error("stopped")) };
  };

  test("the engine stopped under a held call: that call and the ones the gate never saw did not run, the one it admitted did", async () => {
    const ledger = new TurnLedger("s1");
    // One answer asked for three tools. The first ran and failed.
    ledger.toolStarting("toolu_ran");
    ledger.observe(results("toolu_ran"));
    expect(ledger.notRun("toolu_ran")).toBe(false);
    // The second waits at the guard when the engine is interrupted, and the
    // engine then writes results for it and for the third, never asked.
    const gate = held();
    const waiting = ledger.throughGuard("toolu_held", gate.guard);
    ledger.observe(results("toolu_held", "toolu_never_asked"));
    expect([
      ledger.notRun("toolu_ran"),
      ledger.notRun("toolu_held"),
      ledger.notRun("toolu_never_asked"),
    ]).toEqual([false, true, true]);
    gate.refuse();
    await expect(waiting).rejects.toThrow("stopped");
  });

  test("a call the guard refused did not run; one it lets through after did", async () => {
    const ledger = new TurnLedger("s1");
    await expect(
      ledger.throughGuard("toolu_refused", async () => {
        throw new Error("refused");
      }),
    ).rejects.toThrow("refused");
    ledger.observe(results("toolu_refused"));
    await ledger.throughGuard("toolu_passed", async () => {});
    ledger.toolStarting("toolu_passed");
    ledger.observe(results("toolu_passed"));
    // No held call was ended, so a call the gate never saw is not marked.
    ledger.observe(results("toolu_other"));
    expect([
      ledger.notRun("toolu_refused"),
      ledger.notRun("toolu_passed"),
      ledger.notRun("toolu_other"),
    ]).toEqual([true, false, false]);
  });

  test("a call refused the permission it needed did not run, though PreToolUse let it through; one allowed did", () => {
    const ledger = new TurnLedger("s1");
    for (const id of ["toolu_denied", "toolu_allowed"]) {
      ledger.toolStarting(id);
      ledger.permissionStarting(id);
      ledger.permissionSettled(id);
    }
    ledger.toolRefused("toolu_denied");
    ledger.observe(results("toolu_denied", "toolu_allowed"));
    expect([
      ledger.notRun("toolu_denied"),
      ledger.notRun("toolu_allowed"),
    ]).toEqual([true, false]);
    // Settled as any other call: a checkpoint waits for its result alone.
    expect(ledger.unmirroredResults(new Set())).toContain("toolu_denied");
  });

  const RESULT = { type: "result", session_id: "s1" };
  const ofSubagent = (id: string) => ({
    ...results(id),
    parent_tool_use_id: "toolu_agent",
  });

  test.each([
    ["the turn that began it", RESULT],
    ["an answer the engine gave on its own", { ...RESULT, unprompted: true }],
  ])(
    "a background subagent's call keeps its mark past the result of %s, whatever a later turn's stop cancels",
    async (_what, { unprompted, ...result }: Record<string, unknown>) => {
      const ledger = new TurnLedger("s1");
      if (unprompted) ledger.observe({ type: "assistant" });
      for (const id of ["toolu_ran", "toolu_denied", "toolu_asking"]) {
        ledger.toolStarting(id);
      }
      ledger.toolRefused("toolu_denied");
      ledger.permissionStarting("toolu_asking", "agent_1");
      const gate = held();
      const waiting = ledger.throughGuard("toolu_held", gate.guard);
      ledger.observe(result as typeof RESULT);

      ledger.queued("b");
      ledger.interrupting();
      const ids = ["toolu_ran", "toolu_denied", "toolu_asking", "toolu_held"];
      for (const id of ids) ledger.observe(ofSubagent(id));
      ledger.observe(results("toolu_waiting"));
      expect([...ids, "toolu_waiting"].map((id) => ledger.notRun(id))).toEqual([
        false,
        true,
        true,
        true,
        true,
      ]);
      gate.refuse();
      await expect(waiting).rejects.toThrow("stopped");
    },
  );

  test("a stop marks the calls of the turn it stopped, not of the next: one between turns marks none, nor does a subagent's cut at the guard", async () => {
    const ledger = new TurnLedger("s1");
    ledger.interrupting();
    ledger.queued("a");
    ledger.observe(results("toolu_a"));
    expect(ledger.notRun("toolu_a")).toBe(false);
    ledger.interrupting();
    expect(ledger.notRun("toolu_a")).toBe(true);
    ledger.observe({ ...RESULT, user_message_uuid: "a" });

    const gate = held();
    const waiting = ledger.throughGuard("toolu_held", gate.guard);
    ledger.observe(ofSubagent("toolu_held"));
    ledger.queued("b");
    ledger.observe(results("toolu_b"));
    expect([ledger.notRun("toolu_held"), ledger.notRun("toolu_b")]).toEqual([
      true,
      false,
    ]);
    gate.refuse();
    await expect(waiting).rejects.toThrow("stopped");

    // The engine's own answer is stopped as a turn is.
    ledger.observe({ ...RESULT, user_message_uuid: "b" });
    ledger.observe({ type: "assistant" });
    ledger.interrupting();
    ledger.observe(results("toolu_c"));
    expect(ledger.notRun("toolu_c")).toBe(true);
  });

  test("a turn's result ends its marks, and a guard that answers after it marks nothing", async () => {
    const ledger = new TurnLedger("s1");
    const gate = held();
    const waiting = ledger.throughGuard("toolu_held", gate.guard);
    ledger.observe(results("toolu_held"));
    expect(ledger.notRun("toolu_never_asked")).toBe(true);
    ledger.observe({ type: "result", session_id: "s1" });
    gate.refuse();
    await expect(waiting).rejects.toThrow("stopped");
    expect([
      ledger.notRun("toolu_held"),
      ledger.notRun("toolu_never_asked"),
    ]).toEqual([false, false]);
  });
});
