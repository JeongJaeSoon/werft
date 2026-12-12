import { describe, expect, test } from "bun:test";
import { WORKER_EXIT_LEASE_LOST } from "@werft-ai/contracts";

import { createConsoleLogger } from "../../apps/worker/src/console-logger.ts";
import { workerEvents } from "./harness.ts";
import { leaseLossPassed } from "./lease-loss.ts";

/** Lines the worker's own logger writes, read back the way the gate reads a container's log. */
function read(log: (logger: ReturnType<typeof createConsoleLogger>) => void) {
  const lines: string[] = [];
  log(createConsoleLogger({ write: (line) => lines.push(line) }));
  return workerEvents(`${lines.join("\n")}\n`);
}

describe("the gate reads the worker's log as the worker writes it", () => {
  test("gate D sees a worker that stopped as lost", () => {
    const log = read((logger) =>
      logger.info("worker.stopping", {
        kind: "lost",
        reason:
          "lease given up 10000ms before it runs out: no beat renewed it in time",
      }),
    );

    expect(
      leaseLossPassed({
        attempts: [{ state: "lost" }],
        lateStatuses: [],
        log,
        exitCode: WORKER_EXIT_LEASE_LOST,
      }),
    ).toBe(true);
  });

  test("a line's fields and identity keys read side by side", () => {
    const [restored, started] = read((logger) => {
      logger.info("worker.checkpoint.restored", {
        revision: 1,
        git_commit: "abc",
      });
      logger.info("worker.turn.started", { turn_id: 2, input_id: "i-1" });
    });

    expect(restored).toMatchObject({
      event: "worker.checkpoint.restored",
      revision: 1,
      git_commit: "abc",
    });
    expect(started).toMatchObject({
      event: "worker.turn.started",
      turn_id: "2",
      input_id: "i-1",
    });
  });
});
