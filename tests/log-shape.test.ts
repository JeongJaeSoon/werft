import { describe, expect, test } from "bun:test";
import { createLogger, MemoryLogSink } from "@werft-ai/observability";

import { createProxyLogger } from "../apps/egress-proxy/src/logger.ts";
import {
  createConsoleLogger,
  imageVersion,
} from "../apps/worker/src/console-logger.ts";

/** One warn line from each of the three loggers, from the same facts. */
function threeLines(identity: { service?: string; version?: string } = {}) {
  const sink = new MemoryLogSink();
  createLogger({ sinks: [sink] }).warn("Checkpoint capture failed", {
    event: "worker.checkpoint.failed",
    stage: "finalize",
    duration_ms: 812,
  });
  const platform = JSON.parse(JSON.stringify(sink.records[0]));

  let worker: Record<string, unknown> = {};
  createConsoleLogger({
    ...identity,
    write: (line) => {
      worker = JSON.parse(line);
    },
  }).warn("worker.checkpoint.failed", {
    message: "Checkpoint capture failed",
    stage: "finalize",
    duration_ms: 812,
  });

  let proxy: Record<string, unknown> = {};
  createProxyLogger(
    "info",
    (line) => {
      proxy = JSON.parse(line);
    },
    identity,
  ).warn("Checkpoint capture failed", {
    event: "worker.checkpoint.failed",
    stage: "finalize",
    duration_ms: 812,
  });
  return { platform, worker, proxy };
}

describe("one log record shape for every process", () => {
  test("the worker and the proxy write the platform logger's keys, in its order", () => {
    const { platform, worker, proxy } = threeLines();
    const without = ({ timestamp: _, ...rest }: Record<string, unknown>) =>
      rest;

    expect(Object.keys(platform)).toEqual([
      "timestamp",
      "level",
      "event",
      "message",
      "fields",
    ]);
    expect(without(worker)).toEqual(without(platform));
    expect(without(proxy)).toEqual(without(platform));
    expect(Object.keys(worker)).toEqual(Object.keys(platform));
    expect(Object.keys(proxy)).toEqual(Object.keys(platform));
  });

  test("service and version follow the level when a process names them", () => {
    const { worker, proxy } = threeLines({
      service: "werft-test",
      version: "v9.9.9",
    });

    for (const line of [worker, proxy]) {
      expect(Object.keys(line)).toEqual([
        "timestamp",
        "level",
        "service",
        "version",
        "event",
        "message",
        "fields",
      ]);
      expect(line).toMatchObject({ service: "werft-test", version: "v9.9.9" });
    }
  });

  test("an Error becomes the same error key between the identity keys and fields", () => {
    const failure = () => Object.assign(new Error("boom"), { code: "E_BOOM" });
    let worker: Record<string, unknown> = {};
    createConsoleLogger({
      write: (line) => {
        worker = JSON.parse(line);
      },
    }).error("worker.failed", { error: failure(), session_id: "ses_1", n: 1 });
    let proxy: Record<string, unknown> = {};
    createProxyLogger("info", (line) => {
      proxy = JSON.parse(line);
    }).error("worker.failed", { error: failure(), n: 1 });

    const expected = { kind: "Error", message: "boom", code: "E_BOOM" };
    expect(worker.error).toEqual(expected);
    expect(proxy.error).toEqual(expected);
    expect(Object.keys(worker)).toEqual([
      "timestamp",
      "level",
      "event",
      "message",
      "session_id",
      "error",
      "fields",
    ]);
    expect(Object.keys(proxy)).toEqual([
      "timestamp",
      "level",
      "message",
      "error",
      "fields",
    ]);
  });

  test("the image's version, and a local build's", () => {
    expect(imageVersion({ WERFT_VERSION: " v0.9.0 " })).toBe("v0.9.0");
    expect(imageVersion({ WERFT_VERSION: "" })).toBe("0.0.0-unknown");
    expect(imageVersion({})).toBe("0.0.0-unknown");
  });
});

describe("the worker's line", () => {
  function written() {
    const lines: Array<Record<string, unknown>> = [];
    const logger = createConsoleLogger({
      level: "debug",
      write: (line) => lines.push(JSON.parse(line)),
    });
    return { lines, logger };
  }

  test("keeps the identity keys on top, the turn as text, and the rest under fields", () => {
    const { lines, logger } = written();

    logger.info("turn.started", {
      session_id: "ses_1",
      turn_id: 3,
      attempt_id: "att_1",
      input_id: "inp_1",
    });

    expect(lines[0]).toMatchObject({
      event: "turn.started",
      message: "turn.started",
      session_id: "ses_1",
      turn_id: "3",
      attempt_id: "att_1",
      fields: { input_id: "inp_1" },
    });
    expect(Object.keys(lines[0] ?? {})).toEqual([
      "timestamp",
      "level",
      "event",
      "message",
      "session_id",
      "turn_id",
      "attempt_id",
      "fields",
    ]);
  });

  test("a field named like a record key stays under fields and cannot replace it", () => {
    const { lines, logger } = written();

    logger.warn("worker.probe", {
      level: "debug",
      timestamp: "never",
      status: "completed",
      host: "fake-git",
    });

    expect(lines[0]).toMatchObject({
      level: "warn",
      event: "worker.probe",
      fields: {
        level: "debug",
        timestamp: "never",
        status: "completed",
        host: "fake-git",
      },
    });
    expect(lines[0]?.status).toBeUndefined();
    expect(lines[0]?.host).toBeUndefined();
  });

  test("a message that is not text stays under fields", () => {
    const { lines, logger } = written();

    logger.info("worker.probe", { message: { parts: 2 } });

    expect(lines[0]).toMatchObject({
      message: "worker.probe",
      fields: { message: { parts: 2 } },
    });
  });

  test("writes debug lines when LOG_LEVEL asks for them", () => {
    const { lines, logger } = written();

    logger.debug("worker.detail");

    expect(lines).toEqual([
      expect.objectContaining({ level: "debug", event: "worker.detail" }),
    ]);
    expect(lines[0]?.fields).toBeUndefined();
  });
});
