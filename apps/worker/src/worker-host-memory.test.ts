import { describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  MemoryAccess,
  MemoryDropped,
  MemoryFilesRequest,
} from "@werft-ai/contracts";
import {
  type AgentInput,
  type RuntimeEvent,
  WorkerGatewayRequestError,
} from "@werft-ai/runtime-core";
import type { WorkerTimeouts } from "./config.ts";
import {
  deferredInputLine,
  droppedInputLine,
  indexInputLine,
  openMemoryFolder,
  sessionMemoryFolder,
} from "./memory-folder.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { noWorkspace } from "./testing/no-workspace.ts";
import { ScriptedRun } from "./testing/scripted-run.ts";
import { WorkerHost, type WorkerHostOptions } from "./worker-host.ts";

const timeouts: WorkerTimeouts = {
  answerPollIntervalMs: 2,
  claimTimeoutMs: 200,
  drainTimeoutMs: 50,
  heartbeatIntervalMs: 10_000,
  idleTimeoutMs: 60,
  maxTurnMs: 60_000,
  nextInputRetryTimeoutMs: 60_000,
  nextInputWaitMs: 15,
  questionTimeoutMs: 2_000,
  requestTimeoutMs: 1_000,
  startupTimeoutMs: 60_000,
};

const FOLDER = "/home/agent/.memory";

/** A host whose memory port and launcher write what they are asked into `seen`. */
function setup(
  options: {
    agentMemory?: true;
    mount?: () => Promise<string>;
    harvest?: () => Promise<unknown>;
    turnEnded?: () => void;
    port?: false;
    /** How the engine ends each turn, by its input. */
    ends?: (message: string) => "done" | "error";
    memoryHarvestMs?: number;
    /** What each harvest leaves for the next turn to be told. */
    notice?: (turnId: string) => string | undefined;
    heartbeatIntervalMs?: number;
    /** Run as the folder is opened or closed for a turn. */
    turnStarts?: () => void;
    /** What each putting back answers the turn changed. */
    dropped?: readonly string[];
    /** What the mount answers of the session's earlier attempts. */
    earlier?: MemoryDropped;
    maxTurnMs?: number;
    /** The folder line each turn's start is handed. */
    folderNotice?: () => string | undefined;
    /** What the engine answers to whether it already holds an input. */
    holds?: () => Promise<boolean>;
    /** A real memory port in place of the recording one. */
    memory?: WorkerHostOptions["memory"];
    /** What the engine does with each input before it ends the turn. */
    onInput?: (message: string) => void;
    turnFiles?: WorkerHostOptions["turnFiles"];
  } = {},
) {
  const gateway = new FakeWorkerGateway(
    options.agentMemory === true ? { agentMemory: true } : {},
  );
  const run = new ScriptedRun();
  const seen: string[] = [];
  const scopes: MemoryFilesRequest[] = [];
  const harvests: unknown[] = [];
  const warned: string[] = [];
  const memory: WorkerHostOptions["memory"] = {
    mount: async (scope) => {
      scopes.push(scope);
      seen.push("mount");
      return (options.mount ?? (async () => FOLDER))();
    },
    earlierDropped: () => options.earlier,
    turnStarts: (access) => {
      seen.push(`turn starts ${access}`);
      options.turnStarts?.();
    },
    harvest: async (scope) => {
      // Asked only once the turn's finalize was taken.
      const finalized = gateway.finalized.some(
        (taken) => taken.turn_id === scope.turn_id,
      );
      seen.push(`harvest ${scope.turn_id} finalized=${finalized}`);
      harvests.push(scope);
      await options.harvest?.();
      const notice = options.notice?.(scope.turn_id);
      return {
        changed: 1,
        taken: 1,
        unread: 0,
        ...(notice === undefined ? {} : { notice }),
      };
    },
    turnEnded: () => {
      seen.push("turn ended");
      options.turnEnded?.();
      return options.dropped ?? [];
    },
    folderNotice: () => options.folderNotice?.(),
    noticeSent: () => {},
  };
  if (options.holds !== undefined) run.holdsInput = options.holds;
  run.interrupt = async () => ({ stillQueued: [] });
  run.onSend = (sent: AgentInput) => {
    seen.push(
      [`input ${sent.message}`, ...(sent.notices ?? [])].join("\nnotice: "),
    );
    options.onInput?.(sent.message);
    run.push({
      type: "turn.ended",
      turn: {
        isError: options.ends?.(sent.message) === "error",
        abortedByStop: false,
        budgetExceeded: false,
        engineResult: { outcome: "done" },
        cost: { countRestarted: false, unknown: true },
        inputs: [sent.uuid],
      },
    } satisfies RuntimeEvent);
  };
  const worker = new WorkerHost({
    ...(options.turnFiles && { turnFiles: options.turnFiles }),
    checkpoints: { restorePlan: async () => ({ mode: "new" }) } as never,
    execution: { bootstrapNonce: "wln_test", generation: 1, id: "exec-1" },
    gateway,
    logger: {
      info() {},
      warn: (event) => {
        warned.push(event);
      },
      error() {},
    },
    runtimes: {
      launcherFor: () => ({
        start: (launch) => {
          seen.push(`engine at ${launch.memoryDirectory}`);
          return run;
        },
      }),
    },
    timeouts: {
      ...timeouts,
      ...(options.memoryHarvestMs === undefined
        ? {}
        : { memoryHarvestMs: options.memoryHarvestMs }),
      ...(options.heartbeatIntervalMs === undefined
        ? {}
        : { heartbeatIntervalMs: options.heartbeatIntervalMs }),
      ...(options.maxTurnMs === undefined
        ? {}
        : { maxTurnMs: options.maxTurnMs }),
    },
    workspace: noWorkspace,
    ...(options.port === false ? {} : { memory: options.memory ?? memory }),
  });
  return { gateway, worker, run, seen, scopes, harvests, warned };
}

describe("the agent's memory folder through the worker host", () => {
  test("a claim that names it: laid out before the engine starts, the engine given its place, each turn told its access before its input and settled after", async () => {
    const { gateway, worker, seen, scopes } = setup({ agentMemory: true });
    gateway.enqueue("one", { memoryAccess: "read_write" });
    gateway.enqueue("two", { memoryAccess: "read_only" });
    // An input from a control host that says nothing of it.
    gateway.enqueue("three");
    const summary = await worker.runLoop();

    expect(summary.turns.map((turn) => turn.status)).toEqual([
      "completed",
      "completed",
      "completed",
    ]);
    expect(seen).toEqual([
      "mount",
      `engine at ${FOLDER}`,
      "turn starts read_write",
      "input one",
      "harvest 1 finalized=true",
      "turn starts read_only",
      "input two",
      "turn ended",
      "turn starts undefined",
      "input three",
      "turn ended",
    ]);
    // Asked for with the attempt's own scope, outside any turn.
    expect(scopes).toEqual([
      {
        session_id: "11111111-1111-4111-8111-111111111111",
        turn_id: null,
        attempt_id: "att_fake",
        lease_epoch: 1,
        execution_generation: 1,
        auth_revision: 0,
      },
    ]);
  });

  test("a claim that names none, or a worker with no way to lay one out, starts the engine with its memory off and tells no turn anything", async () => {
    for (const options of [{}, { agentMemory: true, port: false }] as const) {
      const { gateway, worker, seen } = setup(options);
      gateway.enqueue("one", { memoryAccess: "read_write" });
      await worker.runLoop();
      expect(seen).toEqual(["engine at undefined", "input one"]);
    }
  });

  test("a folder that cannot be laid out is left out: the engine starts with its memory off, and the turn runs", async () => {
    const { gateway, worker, seen, warned } = setup({
      agentMemory: true,
      mount: async () => {
        throw new Error("the gateway answered 503");
      },
    });
    gateway.enqueue("one", { memoryAccess: "read_write" });
    const summary = await worker.runLoop();

    expect(seen).toEqual(["mount", "engine at undefined", "input one"]);
    expect(summary.turns.map((turn) => turn.status)).toEqual(["completed"]);
    expect(warned).toContain("worker.memory.not_mounted");
  });

  test("a folder that cannot be put back after a turn fails nothing: the turn keeps its outcome and the next one runs", async () => {
    const { gateway, worker, warned } = setup({
      agentMemory: true,
      turnEnded: () => {
        throw new Error("EACCES");
      },
    });
    gateway.enqueue("one", { memoryAccess: "read_only" });
    gateway.enqueue("two", { memoryAccess: "read_only" });
    const summary = await worker.runLoop();

    expect(summary.turns.map((turn) => turn.status)).toEqual([
      "completed",
      "completed",
    ]);
    expect(gateway.finalized.map((f) => f.terminal.status)).toEqual([
      "completed",
      "completed",
    ]);
    expect(
      warned.filter((event) => event === "worker.memory.not_restored"),
    ).toHaveLength(2);
  });

  test("a read-write turn that reached its end hands its changes in after its finalize, with the attempt's scope and the turn's id; the folder is not put back over what was taken", async () => {
    const { gateway, worker, seen, harvests } = setup({ agentMemory: true });
    gateway.enqueue("one", { memoryAccess: "read_write" });
    await worker.runLoop();

    expect(seen).toEqual([
      "mount",
      `engine at ${FOLDER}`,
      "turn starts read_write",
      "input one",
      "harvest 1 finalized=true",
    ]);
    expect(harvests).toEqual([
      {
        session_id: "11111111-1111-4111-8111-111111111111",
        turn_id: "1",
        attempt_id: "att_fake",
        lease_epoch: 1,
        execution_generation: 1,
        auth_revision: 0,
      },
    ]);
  });

  test("a harvest that fails changes nothing of the turn: its result is reported as it was, the folder is put back, and the next turn runs and is harvested", async () => {
    let failing = true;
    const { gateway, worker, seen, warned } = setup({
      agentMemory: true,
      harvest: async () => {
        if (!failing) return;
        failing = false;
        throw new Error("The harvest was refused: turn_not_read_write");
      },
    });
    gateway.enqueue("one", { memoryAccess: "read_write" });
    gateway.enqueue("two", { memoryAccess: "read_write" });
    const summary = await worker.runLoop();

    expect(summary.turns.map((turn) => turn.status)).toEqual([
      "completed",
      "completed",
    ]);
    expect(gateway.finalized.map((taken) => taken.terminal.status)).toEqual([
      "completed",
      "completed",
    ]);
    expect(seen.slice(2)).toEqual([
      "turn starts read_write",
      "input one",
      "harvest 1 finalized=true",
      "turn ended",
      "turn starts read_write",
      "input two",
      "harvest 2 finalized=true",
    ]);
    expect(
      warned.filter((event) => event === "worker.memory.not_harvested"),
    ).toHaveLength(1);
  });

  test("a harvest that is not answered within its budget is waited for no longer: the folder is put back and the next turn runs", async () => {
    const { gateway, worker, seen, warned } = setup({
      agentMemory: true,
      memoryHarvestMs: 30,
      harvest: () => new Promise(() => {}),
    });
    gateway.enqueue("one", { memoryAccess: "read_write" });
    gateway.enqueue("two", { memoryAccess: "read_only" });
    const summary = await worker.runLoop();

    expect(summary.turns.map((turn) => turn.status)).toEqual([
      "completed",
      "completed",
    ]);
    expect(seen.slice(2)).toEqual([
      "turn starts read_write",
      "input one",
      "harvest 1 finalized=true",
      "turn ended",
      "turn starts read_only",
      "input two",
      "turn ended",
    ]);
    expect(warned).toContain("worker.memory.not_harvested");
  });

  test("a turn whose finalize was not taken hands nothing in: what it left is put back", async () => {
    const { gateway, worker, seen, harvests } = setup({
      agentMemory: true,
      // From the second turn on, no finalize is taken.
      harvest: async () => {
        gateway.finalizeFailure = new WorkerGatewayRequestError(
          409,
          "REVISION_CONFLICT",
          "the stream moved",
          false,
        );
      },
    });
    gateway.enqueue("one", { memoryAccess: "read_write" });
    gateway.enqueue("two", { memoryAccess: "read_write" });
    await worker.runLoop().catch(() => {});

    expect(gateway.finalized.map((taken) => taken.turn_id)).toEqual(["1"]);
    expect(
      harvests.map((scope) => (scope as { turn_id: string }).turn_id),
    ).toEqual(["1"]);
    expect(seen.slice(2)).toEqual([
      "turn starts read_write",
      "input one",
      "harvest 1 finalized=true",
      "turn starts read_write",
      "input two",
      "turn ended",
    ]);
  });

  test("an attempt that lost its session while its turn's finalize was out hands nothing in, though the finalize was taken", async () => {
    const { gateway, worker, seen, harvests } = setup({
      agentMemory: true,
      heartbeatIntervalMs: 5,
    });
    const finalize = gateway.finalize.bind(gateway);
    gateway.finalize = async (request) => {
      const taken = await finalize(request);
      // The lease goes while the answer is on its way back.
      gateway.heartbeatFailure = "STALE_EPOCH";
      await new Promise((done) => setTimeout(done, 80));
      return taken;
    };
    gateway.enqueue("one", { memoryAccess: "read_write" });
    await worker.runLoop().catch(() => {});

    expect(gateway.finalized.map((taken) => taken.turn_id)).toEqual(["1"]);
    expect(harvests).toEqual([]);
    expect(seen.slice(2)).toEqual([
      "turn starts read_write",
      "input one",
      "turn ended",
    ]);
  });

  test("a folder that cannot be opened or closed for a turn fails nothing: the turn runs, and so does the next", async () => {
    let failing = true;
    const { gateway, worker, seen, warned } = setup({
      agentMemory: true,
      turnStarts: () => {
        if (!failing) return;
        failing = false;
        throw new Error("ENAMETOOLONG: name too long");
      },
    });
    gateway.enqueue("one", { memoryAccess: "read_only" });
    gateway.enqueue("two", { memoryAccess: "read_only" });
    const summary = await worker.runLoop();

    expect(summary.turns.map((turn) => turn.status)).toEqual([
      "completed",
      "completed",
    ]);
    expect(seen.slice(2)).toEqual([
      "turn starts read_only",
      "input one",
      "turn ended",
      "turn starts read_only",
      "input two",
      "turn ended",
    ]);
    expect(
      warned.filter((event) => event === "worker.memory.not_opened"),
    ).toHaveLength(1);
  });

  test("an off turn has no folder after a read-write turn whose hand-in was refused, on the same worker", async () => {
    const home = realpathSync(
      mkdtempSync(join(tmpdir(), "worker-host-memory-")),
    );
    try {
      const folder = join(home, ".memory");
      const had: boolean[] = [];
      const { gateway, worker } = setup({
        agentMemory: true,
        memory: sessionMemoryFolder(home, {
          memoryFiles: async () => ({
            files: [
              {
                path: "notes.md",
                body: "favorite color: teal\n",
                revision: 1,
                body_sha256: "0".repeat(64),
              },
            ],
          }),
          memoryHarvest: async () => ({ refused: "turn_not_read_write" }),
        }),
        onInput: (message) => {
          had.push(existsSync(folder));
          if (message === "one") writeFileSync(join(folder, "new.md"), "x\n");
        },
      });
      gateway.enqueue("one", { memoryAccess: "read_write" });
      gateway.enqueue("two", { memoryAccess: "off" });
      const summary = await worker.runLoop();

      expect(summary.turns.map((turn) => turn.status)).toEqual([
        "completed",
        "completed",
      ]);
      expect(had).toEqual([true, false]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("an off turn is told none of the memory lines; the next turn that may read is told each, once", async () => {
    const { gateway, worker, seen } = setup({
      agentMemory: true,
      earlier: { paths: ["earlier.md"], more: 2 },
      ends: (message) => (message.endsWith("two") ? "error" : "done"),
      dropped: ["a.md"],
    });
    gateway.enqueue("one", { memoryAccess: "off" });
    gateway.enqueue("two", { memoryAccess: "read_write" });
    gateway.enqueue("three", { memoryAccess: "off" });
    gateway.enqueue("four", { memoryAccess: "off" });
    gateway.enqueue("five", { memoryAccess: "read_only" });
    gateway.enqueue("six", { memoryAccess: "read_only" });
    await worker.runLoop();

    expect(seen.filter((line) => line.startsWith("input "))).toEqual([
      "input one",
      `input two\nnotice: ${droppedInputLine(["earlier.md"], 2)}`,
      "input three",
      "input four",
      `input five\nnotice: ${droppedInputLine(["a.md"])}`,
      "input six",
    ]);
    expect(gateway.releases[0]?.memory_dropped).toBeUndefined();
  });

  test("lines a harvest left wait past an off turn for the next one that may read", async () => {
    const { gateway, worker, seen } = setup({
      agentMemory: true,
      notice: (turnId) =>
        turnId === "1" ? "b.md: both versions were kept." : undefined,
    });
    gateway.enqueue("one", { memoryAccess: "read_write" });
    gateway.enqueue("two", { memoryAccess: "off" });
    gateway.enqueue("three", { memoryAccess: "read_only" });
    gateway.enqueue("four", { memoryAccess: "read_only" });
    await worker.runLoop();

    expect(seen.filter((line) => line.startsWith("input "))).toEqual([
      "input one",
      "input two",
      "input three\nnotice: b.md: both versions were kept.",
      "input four",
    ]);
  });

  test("files no turn that may read was told of go back in the release, for the session's next attempt", async () => {
    const handed = setup({
      agentMemory: true,
      earlier: { paths: ["earlier.md"], more: 2 },
    });
    handed.gateway.enqueue("one", { memoryAccess: "off" });
    await handed.worker.runLoop();
    expect(handed.seen.at(-2)).toBe("input one");
    expect(handed.gateway.releases[0]?.memory_dropped).toEqual({
      paths: ["earlier.md"],
      more: 2,
    });

    const own = setup({
      agentMemory: true,
      ends: (message) => (message === "one" ? "error" : "done"),
      dropped: ["a.md"],
    });
    own.gateway.enqueue("one", { memoryAccess: "read_write" });
    own.gateway.enqueue("two", { memoryAccess: "off" });
    await own.worker.runLoop();
    expect(own.seen.at(-2)).toBe("input two");
    expect(own.gateway.releases[0]?.memory_dropped).toEqual({
      paths: ["a.md"],
      more: 0,
    });
  });

  test("a worker handed no file reads none as deleted: a later turn of it hands nothing in and says nothing", async () => {
    const home = realpathSync(
      mkdtempSync(join(tmpdir(), "worker-host-memory-")),
    );
    let asked = 0;
    try {
      const { gateway, worker, seen } = setup({
        agentMemory: true,
        memory: sessionMemoryFolder(home, {
          memoryFiles: async () => ({ files: [] }),
          memoryHarvest: async () => {
            asked += 1;
            return { files: [] };
          },
        }),
      });
      gateway.enqueue("one", { memoryAccess: "off" });
      gateway.enqueue("two", { memoryAccess: "read_only" });
      gateway.enqueue("three", { memoryAccess: "read_write" });
      await worker.runLoop();

      expect(asked).toBe(0);
      expect(seen.filter((line) => line.startsWith("input "))).toEqual([
        "input one",
        "input two",
        "input three",
      ]);
      expect(gateway.releases[0]?.memory_dropped).toBeUndefined();
    } finally {
      openMemoryFolder(home);
      rmSync(home, { recursive: true, force: true });
    }
  });

  // The disk is full from the first turn's end until the engine has the
  // second's input: the folder is not laid out whole for the second.
  test.each(
    [
      { after: "a turn that changed nothing", access: "read_write" },
      { after: "a hand-in taken", access: "read_write", answer: "taken" },
      { after: "a hand-in refused", access: "read_write", answer: "refused" },
      { after: "a turn that failed", access: "read_write", ends: "error" },
      { after: "a read-only turn", access: "read_only" },
      { after: "an off turn", access: "off" },
    ].flatMap((scene) =>
      // The first file fails, or the second, with the first one laid out.
      ["a.md", "b.md"].map((fails) => ({ ...scene, fails })),
    ) as {
      after: string;
      access: MemoryAccess;
      answer?: "taken" | "refused";
      ends?: "error";
      fails: string;
    }[],
  )(
    "a folder not laid out whole after $after ($fails fails) hands nothing in until it is, and then does",
    async ({ access, answer, ends, fails }) => {
      const home = realpathSync(
        mkdtempSync(join(tmpdir(), "worker-host-memory-")),
      );
      const folder = join(home, ".memory");
      const write = fs.writeFileSync;
      let full = false;
      const spy = spyOn(fs, "writeFileSync").mockImplementation(((
        ...args: Parameters<typeof write>
      ) => {
        if (full && String(args[0]) === join(folder, fails)) {
          throw new Error("ENOSPC: no space left on device");
        }
        return write(...args);
      }) as typeof write);
      const asked: [string, string | null][] = [];
      const files = ["a.md", "b.md"];
      try {
        const { gateway, worker, warned } = setup({
          agentMemory: true,
          memory: sessionMemoryFolder(home, {
            memoryFiles: async () => ({
              files: files.map((path) => ({
                path,
                body: `${path}\n`,
                revision: 1,
                body_sha256: "0".repeat(64),
              })),
            }),
            memoryHarvest: async (request) => {
              asked.push(
                ...request.files.map((file): [string, string | null] => [
                  file.path,
                  file.body,
                ]),
              );
              return answer === "refused" && request.turn_id === "1"
                ? { refused: "turn_not_read_write" }
                : {
                    files: request.files.map(({ path }) => ({
                      path,
                      outcome: "accepted" as const,
                      revision: 2,
                      body: null,
                    })),
                  };
            },
          }),
          ends: (message) =>
            message.endsWith("one") ? (ends ?? "done") : "done",
          onInput: (message) => {
            if (message.endsWith("one")) {
              if (answer !== undefined) write(join(folder, "one.md"), "one\n");
              full = true;
            } else if (message.endsWith("two")) {
              expect(existsSync(join(folder, fails))).toBe(false);
              full = false;
            } else {
              expect(fs.readdirSync(folder)).toEqual(
                expect.arrayContaining(files),
              );
              write(join(folder, "three.md"), "three\n");
            }
          },
        });
        gateway.enqueue("one", { memoryAccess: access });
        gateway.enqueue("two", { memoryAccess: "read_write" });
        gateway.enqueue("three", { memoryAccess: "read_write" });
        const summary = await worker.runLoop();

        expect(summary.turns).toHaveLength(3);
        expect(warned).toContain("worker.memory.not_opened");
        expect(asked).toEqual([
          ...(answer === undefined
            ? []
            : [["one.md", "one\n"] as [string, string]]),
          ["three.md", "three\n"],
        ]);
      } finally {
        spy.mockRestore();
        openMemoryFolder(home);
        rmSync(home, { recursive: true, force: true });
      }
    },
  );

  test("an off turn whose folder cannot be taken out is not started: the engine never gets its input, and the attempt stops", async () => {
    const home = realpathSync(
      mkdtempSync(join(tmpdir(), "worker-host-memory-")),
    );
    try {
      const { gateway, worker, seen, warned } = setup({
        agentMemory: true,
        memory: sessionMemoryFolder(home, {
          memoryFiles: async () => ({
            files: [
              {
                path: "notes.md",
                body: "favorite color: teal\n",
                revision: 1,
                body_sha256: "0".repeat(64),
              },
            ],
          }),
          memoryHarvest: async () => {
            throw new Error("a read-only turn hands nothing in");
          },
        }),
        // The engine locks its home in a turn that may only read.
        onInput: (message) => {
          if (message === "one") chmodSync(home, 0o555);
        },
      });
      gateway.enqueue("one", { memoryAccess: "read_only" });
      gateway.enqueue("two", { memoryAccess: "off" });
      const summary = await worker.runLoop();

      expect(seen.filter((line) => line.startsWith("input "))).toEqual([
        "input one",
      ]);
      expect(summary.turns.map((turn) => turn.status)).toEqual(["completed"]);
      expect(summary.outcome).toBe("failed");
      expect(warned).toContain("worker.memory.not_cleared");
      // The folder could not be taken out, and no turn without memory ran beside it.
      expect(readFileSync(join(home, ".memory", "notes.md"), "utf8")).toBe(
        "favorite color: teal\n",
      );
    } finally {
      chmodSync(home, 0o700);
      chmodSync(join(home, ".memory"), 0o700);
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a turn that failed hands nothing in, though it might write: what it left is put back", async () => {
    const { gateway, worker, seen, harvests } = setup({
      agentMemory: true,
      ends: (message) => (message === "one" ? "error" : "done"),
    });
    gateway.enqueue("one", { memoryAccess: "read_write" });
    gateway.enqueue("two", { memoryAccess: "read_write" });
    const summary = await worker.runLoop();

    expect(summary.turns.map((turn) => turn.status)).toEqual([
      "failed",
      "completed",
    ]);
    expect(seen.slice(2)).toEqual([
      "turn starts read_write",
      "input one",
      "turn ended",
      "turn starts read_write",
      "input two",
      "harvest 2 finalized=true",
    ]);
    expect(harvests).toHaveLength(1);
  });

  test("a read-write turn that failed names the files it changed to the next turn's input, once; a read-only turn's dropped changes are not told", async () => {
    const { gateway, worker, seen } = setup({
      agentMemory: true,
      ends: (message) => (message === "one" ? "error" : "done"),
      dropped: ["MEMORY.md", "notes.md"],
    });
    gateway.enqueue("one", { memoryAccess: "read_write" });
    gateway.enqueue("two", { memoryAccess: "read_only" });
    gateway.enqueue("three", { memoryAccess: "read_only" });
    const summary = await worker.runLoop();

    expect(summary.turns.map((turn) => turn.status)).toEqual([
      "failed",
      "completed",
      "completed",
    ]);
    expect(seen.filter((line) => line.startsWith("input "))).toEqual([
      "input one",
      "input two\nnotice: Your changes to these memory files in your last turn were not saved: the turn did not finish, or its changes could not be handed in, so your folder is back as it was before that turn, with any file you deleted in it again. Make them again if they still matter:\n- MEMORY.md\n- notes.md",
      "input three",
    ]);
  });

  test("a read-write turn whose harvest failed names the files it changed to the next turn's input; one with nothing changed is told nothing", async () => {
    let puttings = 0;
    const { gateway, worker, seen } = setup({
      agentMemory: true,
      harvest: async () => {
        throw new Error("The harvest was refused: turn_not_read_write");
      },
      // Only the first turn changed a file.
      get dropped() {
        puttings += 1;
        return puttings === 1 ? ["notes.md"] : [];
      },
    });
    gateway.enqueue("one", { memoryAccess: "read_write" });
    gateway.enqueue("two", { memoryAccess: "read_write" });
    gateway.enqueue("three", { memoryAccess: "read_only" });
    await worker.runLoop();

    expect(seen.filter((line) => line.startsWith("input "))).toEqual([
      "input one",
      "input two\nnotice: Your changes to these memory files in your last turn were not saved: the turn did not finish, or its changes could not be handed in, so your folder is back as it was before that turn, with any file you deleted in it again. Make them again if they still matter:\n- notes.md",
      "input three",
    ]);
  });

  test("a read-write turn that failed as its attempt's last names the files it changed in the release, for the session's next attempt", async () => {
    const { gateway, worker } = setup({
      agentMemory: true,
      ends: () => "error",
      dropped: ["MEMORY.md", "notes.md"],
    });
    gateway.enqueue("one", { memoryAccess: "read_write" });
    const summary = await worker.runLoop();

    expect(summary.turns.map((turn) => turn.status)).toEqual(["failed"]);
    expect(gateway.releases).toHaveLength(1);
    expect(gateway.releases[0]?.memory_dropped).toEqual({
      paths: ["MEMORY.md", "notes.md"],
      more: 0,
    });
  });

  test("files a later turn of the attempt was told are not named in its release, nor a read-only turn's", async () => {
    const told = setup({
      agentMemory: true,
      ends: (message) => (message === "one" ? "error" : "done"),
      dropped: ["notes.md"],
    });
    told.gateway.enqueue("one", { memoryAccess: "read_write" });
    told.gateway.enqueue("two", { memoryAccess: "read_only" });
    await told.worker.runLoop();
    expect(told.gateway.releases).toHaveLength(1);
    expect(told.gateway.releases[0]?.memory_dropped).toBeUndefined();

    const readOnly = setup({
      agentMemory: true,
      ends: () => "error",
      dropped: ["notes.md"],
    });
    readOnly.gateway.enqueue("one", { memoryAccess: "read_only" });
    await readOnly.worker.runLoop();
    expect(readOnly.gateway.releases[0]?.memory_dropped).toBeUndefined();
  });

  test("a release refused with BAD_REQUEST for the paths, as a gateway older than them does, is sent once more without them; one refused or failed otherwise is not", async () => {
    const older = setup({
      agentMemory: true,
      ends: () => "error",
      dropped: ["notes.md"],
    });
    older.gateway.refusesMemoryDropped = true;
    older.gateway.enqueue("one", { memoryAccess: "read_write" });
    await older.worker.runLoop();
    expect(
      // `?? null`: toEqual reads a trailing undefined as no item at all.
      older.gateway.releases.map((release) => release.memory_dropped ?? null),
    ).toEqual([{ paths: ["notes.md"], more: 0 }, null]);

    for (const failure of [
      new WorkerGatewayRequestError(
        500,
        "INTERNAL_ERROR",
        "POST /release failed",
        true,
      ),
      new WorkerGatewayRequestError(
        503,
        "BACKEND_UNAVAILABLE",
        "POST /release failed",
        true,
      ),
      new WorkerGatewayRequestError(
        0,
        "REQUEST_TIMEOUT",
        "POST /release timed out",
        true,
      ),
      new WorkerGatewayRequestError(
        409,
        "LEASE_EXPIRED",
        "POST /release failed",
        false,
      ),
    ]) {
      const failing = setup({
        agentMemory: true,
        ends: () => "error",
        dropped: ["notes.md"],
      });
      failing.gateway.releaseFailure = failure;
      failing.gateway.enqueue("one", { memoryAccess: "read_write" });
      await failing.worker.runLoop();
      expect(
        failing.gateway.releases.map(
          (release) => release.memory_dropped ?? null,
        ),
      ).toEqual([{ paths: ["notes.md"], more: 0 }]);
    }
  });

  test("what the mount answers of the session's earlier attempts starts the first turn's input, once, with the count past the paths named", async () => {
    const { gateway, worker, seen } = setup({
      agentMemory: true,
      earlier: { paths: ["MEMORY.md", "notes.md"], more: 3 },
    });
    gateway.enqueue("one", { memoryAccess: "read_only" });
    gateway.enqueue("two", { memoryAccess: "read_write" });
    await worker.runLoop();

    expect(seen.filter((line) => line.startsWith("input "))).toEqual([
      "input one\nnotice: Your changes to these memory files in your last turn were not saved: the turn did not finish, or its changes could not be handed in, so your folder is back as it was before that turn, with any file you deleted in it again. Make them again if they still matter:\n- MEMORY.md\n- notes.md\n- and 3 more",
      "input two",
    ]);
    // Already the server's: the release does not hand them back.
    expect(gateway.releases[0]?.memory_dropped).toBeUndefined();
  });

  test("a first turn that ran out of time before its input was sent gave the engine none of what the mount answered: the release hands the paths and their count back, for the attempt after it", async () => {
    const { gateway, worker, seen } = setup({
      agentMemory: true,
      earlier: { paths: ["MEMORY.md", "notes.md"], more: 3 },
      maxTurnMs: 40,
      // Still checking when the time is up.
      holds: () =>
        new Promise((resolve) => setTimeout(() => resolve(false), 300)),
    });
    gateway.enqueue("one", { memoryAccess: "read_write" });
    const summary = await worker.runLoop();

    expect(seen.filter((line) => line.startsWith("input "))).toEqual([]);
    expect(summary.turns).toHaveLength(1);
    expect(summary.turns[0]?.status).not.toBe("completed");
    // The finalize of that turn drops the server's copy of them.
    expect(gateway.finalized).toHaveLength(1);
    expect(gateway.releases).toHaveLength(1);
    expect(gateway.releases[0]?.memory_dropped).toEqual({
      paths: ["MEMORY.md", "notes.md"],
      more: 3,
    });
  });

  test("a release after a sent first turn does not hand back what the mount answered, and a pause release hands back what the last turn changed", async () => {
    const pause = {
      control_id: "0b6f7d1e-6a55-4c1e-9d59-2f7ad3a4c001",
      kind: "pause" as const,
      target_turn_id: null,
      issued_at: "2026-09-23T00:00:00.000Z",
    };
    const holder: { gateway?: FakeWorkerGateway } = {};
    const { gateway, worker } = setup({
      agentMemory: true,
      earlier: { paths: ["MEMORY.md"], more: 1 },
      ends: () => "error",
      dropped: ["notes.md"],
      heartbeatIntervalMs: 5,
      turnEnded: () => {
        if (holder.gateway !== undefined) holder.gateway.control = pause;
      },
    });
    holder.gateway = gateway;
    gateway.enqueue("one", { memoryAccess: "read_write" });
    const summary = await worker.runLoop();

    expect(summary.outcome).toBe("paused");
    expect(gateway.releases).toHaveLength(1);
    expect(gateway.releases[0]?.pause_control_id).toBe(pause.control_id);
    expect(gateway.releases[0]?.memory_dropped).toEqual({
      paths: ["notes.md"],
      more: 0,
    });
  });

  test("the index line starts each turn's input it is handed, after the other lines, and a turn it is not handed to is told nothing", async () => {
    const { gateway, worker, seen } = setup({
      agentMemory: true,
      // The input ends with the turn's own message, after the lines.
      ends: (message) => (message.endsWith("one") ? "error" : "done"),
      dropped: ["notes.md"],
      folderNotice: () =>
        seen.filter((line) => line.startsWith("input ")).length < 2
          ? "The index is long."
          : undefined,
    });
    gateway.enqueue("one", { memoryAccess: "read_write" });
    gateway.enqueue("two", { memoryAccess: "read_only" });
    gateway.enqueue("three", { memoryAccess: "read_only" });
    await worker.runLoop();

    expect(seen.filter((line) => line.startsWith("input "))).toEqual([
      "input one\nnotice: The index is long.",
      "input two\nnotice: Your changes to these memory files in your last turn were not saved: the turn did not finish, or its changes could not be handed in, so your folder is back as it was before that turn, with any file you deleted in it again. Make them again if they still matter:\n- notes.md\nnotice: The index is long.",
      "input three",
    ]);
  });

  test("a worker whose claim carries no folder hands no turn the index line", async () => {
    const { gateway, worker, seen } = setup({
      folderNotice: () => "The index is long.",
    });
    gateway.enqueue("one", { memoryAccess: "read_write" });
    await worker.runLoop();

    expect(seen.filter((line) => line.startsWith("input "))).toEqual([
      "input one",
    ]);
  });

  test("what a harvest could not merge starts the next turn's input, once; the turn after it is told nothing", async () => {
    const { gateway, worker, seen } = setup({
      agentMemory: true,
      notice: (turnId) =>
        turnId === "1" ? "Both versions were kept." : undefined,
    });
    gateway.enqueue("one", { memoryAccess: "read_write" });
    gateway.enqueue("two", { memoryAccess: "read_only" });
    gateway.enqueue("three", { memoryAccess: "read_only" });
    await worker.runLoop();

    expect(seen.filter((line) => line.startsWith("input "))).toEqual([
      "input one",
      "input two\nnotice: Both versions were kept.",
      "input three",
    ]);
  });

  test("a turn whose input was never sent does not use up the deferred files' line, and a turn after one that was sent is not told the lines again", async () => {
    const home = realpathSync(
      mkdtempSync(join(tmpdir(), "worker-host-memory-")),
    );
    const long = "- a\n".repeat(201);
    try {
      const port = sessionMemoryFolder(home, {
        memoryFiles: async () => ({
          files: [
            {
              path: "g.md",
              body: "g\n",
              revision: 1,
              body_sha256: "0".repeat(64),
            },
            {
              path: "MEMORY.md",
              body: long,
              revision: 1,
              body_sha256: "0".repeat(64),
            },
          ],
        }),
        memoryHarvest: async (request) => ({
          files: request.files.map((file) => ({
            path: file.path,
            outcome: "refused" as const,
            reason: "folder_size" as const,
          })),
        }),
      });
      let folder = "";
      let checks = 0;
      const holder: { gateway?: FakeWorkerGateway } = {};
      const { gateway, worker, seen } = setup({
        agentMemory: true,
        memory: {
          ...port,
          mount: async (scope) => {
            folder = await port.mount(scope);
            return folder;
          },
        },
        // The second turn is interrupted before its input goes to the engine.
        holds: () => {
          checks += 1;
          if (checks !== 2) return Promise.resolve(false);
          holder.gateway?.interrupt("2");
          return new Promise((resolve) =>
            setTimeout(() => resolve(false), 100),
          );
        },
        onInput: (message) => {
          if (message === "one")
            writeFileSync(join(folder, "g.md"), "g\ngrown\n");
        },
      });
      holder.gateway = gateway;
      gateway.enqueue("one", { memoryAccess: "read_write" });
      gateway.enqueue("two", { memoryAccess: "read_write" });
      gateway.enqueue("three", { memoryAccess: "read_write" });
      gateway.enqueue("four", { memoryAccess: "read_write" });
      const summary = await worker.runLoop();

      expect(summary.turns.map((turn) => turn.status)).toEqual([
        "completed",
        "interrupted",
        "completed",
        "completed",
      ]);
      // The index line went with the first input and the deferred line with
      // the third: neither comes again.
      expect(seen.filter((line) => line.startsWith("input "))).toEqual([
        `input one\nnotice: ${indexInputLine(long)}`,
        `input three\nnotice: ${deferredInputLine(["g.md"])}`,
        "input four",
      ]);
    } finally {
      chmodSync(join(home, ".memory"), 0o700);
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("a turn's clock note", () => {
  test("goes apart from the turn's words, each turn its own, and none where the server sent none", async () => {
    const { gateway, worker, run, seen } = setup({ agentMemory: true });
    gateway.enqueue("/lint:fix now", { clockNote: "It is now Saturday." });
    gateway.enqueue("two", { clockNote: "It is now Sunday." });
    gateway.enqueue("three");
    await worker.runLoop();

    expect(run.inputs.map(({ note }) => note)).toEqual([
      "It is now Saturday.",
      "It is now Sunday.",
      undefined,
    ]);
    // Never joined to them: a skill's name stays at the head.
    expect(seen.filter((line) => line.startsWith("input "))).toEqual([
      "input /lint:fix now",
      "input two",
      "input three",
    ]);
  });
});

test("[보안] files of a thread deleted since are out of the workspace before the engine is sent the turn", async () => {
  const done: string[] = [];
  const { gateway, worker } = setup({
    turnFiles: {
      ofInput: async (_scope, { erased_files }) => {
        await Bun.sleep(5);
        done.push(`erased ${erased_files?.join() ?? "none"}`);
        return undefined;
      },
      take: async () => undefined,
    },
    onInput: (message) => void done.push(message),
  });
  const digest = "a".repeat(64);
  gateway.enqueue("one", { erasedFiles: [digest] });
  gateway.enqueue("two");
  await worker.runLoop();
  expect(done).toEqual([`erased ${digest}`, "one", "erased none", "two"]);
});

describe("a turn's preface", () => {
  test("the agent's changed instructions go ahead of the turn's own input, after the other lines, and only for that turn", async () => {
    const { gateway, worker, seen } = setup({
      agentMemory: true,
      folderNotice: () => "The index is long.",
    });
    gateway.enqueue("one", { preface: { agents_md: "Be thorough." } });
    gateway.enqueue("two", { preface: { agents_md: null } });
    gateway.enqueue("three");
    await worker.runLoop();

    expect(seen.filter((line) => line.startsWith("input "))).toEqual([
      "input Your instructions as this agent changed. These replace the ones you were given before:\n\nBe thorough.\n\none\nnotice: The index is long.",
      "input Your instructions as this agent were removed. Disregard the ones you were given before.\n\ntwo\nnotice: The index is long.",
      "input three\nnotice: The index is long.",
    ]);
  });

  test("a turn that ended before its input was sent leaves its lines to the next one, which carries the instructions ahead of its input and the files not merged, the changes not saved and the folder line apart from it, once each, in that order", async () => {
    let checks = 0;
    const holder: { gateway?: FakeWorkerGateway } = {};
    const { gateway, worker, seen } = setup({
      agentMemory: true,
      notice: (turnId) => (turnId === "1" ? "b.md was not merged." : undefined),
      dropped: ["a.md"],
      folderNotice: () => "The index is long.",
      holds: () => {
        checks += 1;
        if (checks !== 2) return Promise.resolve(false);
        holder.gateway?.interrupt("2");
        return new Promise((resolve) => setTimeout(() => resolve(false), 100));
      },
    });
    holder.gateway = gateway;
    // The server hands the instructions again: no turn that ran carried them.
    const preface = { agents_md: "Be thorough." };
    gateway.enqueue("one", { memoryAccess: "read_write" });
    gateway.enqueue("two", { memoryAccess: "read_write", preface });
    gateway.enqueue("three", { memoryAccess: "read_write", preface });
    const summary = await worker.runLoop();

    expect(summary.turns.map((turn) => turn.status)).toEqual([
      "completed",
      "interrupted",
      "completed",
    ]);
    expect(seen.filter((line) => line.startsWith("input "))).toEqual([
      "input one\nnotice: The index is long.",
      [
        "input Your instructions as this agent changed. These replace the ones you were given before:\n\nBe thorough.\n\nthree",
        "b.md was not merged.",
        droppedInputLine(["a.md"]),
        "The index is long.",
      ].join("\nnotice: "),
    ]);
  });
});
