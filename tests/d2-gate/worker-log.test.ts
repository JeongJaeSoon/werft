import { describe, expect, test } from "bun:test";
import { WORKER_EXIT_LEASE_LOST } from "@werft-ai/contracts";

import { createProxyLogger } from "../../apps/egress-proxy/src/logger.ts";
import {
  createConsoleLogger,
  WORKER_SERVICE,
} from "../../apps/worker/src/console-logger.ts";
import { proxyStopCuts, workerEvents } from "./harness.ts";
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

  test("the service and version on top read beside the line's fields", () => {
    const lines: string[] = [];
    createConsoleLogger({
      service: WORKER_SERVICE,
      version: "v0.6.13",
      write: (line) => lines.push(line),
    }).info("worker.probe", { revision: 1, status: "kept" });

    expect(workerEvents(`${lines.join("\n")}\n`)).toEqual([
      expect.objectContaining({
        event: "worker.probe",
        service: "werft-worker",
        version: "v0.6.13",
        revision: 1,
        status: "kept",
      }),
    ]);
  });
});

describe("the gate reads the proxy's log as the proxy writes it", () => {
  function cut(sessionId: string, purpose: string): string {
    let line = "";
    createProxyLogger("info", (written) => {
      line = written;
    }).info("Credential exchange cut: its turn was stopped", {
      purpose,
      session_id: sessionId,
      attempt_id: "att_1",
      status: 409,
    });
    return line;
  }

  test("S5 counts a provider cut of its own session's stopped turn", () => {
    const sessionId = crypto.randomUUID();
    const mine = cut(sessionId, "provider");
    const log = [
      mine,
      cut(crypto.randomUUID(), "provider"),
      cut(sessionId, "repository"),
      "not json",
    ].join("\n");

    expect(JSON.parse(mine)).toMatchObject({ session_id: sessionId });
    expect(proxyStopCuts(log, sessionId)).toEqual([mine]);
  });
});
