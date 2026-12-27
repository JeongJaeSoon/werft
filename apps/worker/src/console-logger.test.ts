import { describe, expect, test } from "bun:test";

import { createConsoleLogger } from "./console-logger.ts";
import { SecretScrubber, scrubbingLogger } from "./secret-scrubber.ts";

const NOW = new Date("2026-09-25T00:00:00.000Z");

function recorded() {
  const lines: Array<Record<string, unknown>> = [];
  const logger = createConsoleLogger({
    now: () => NOW,
    write: (line) => {
      lines.push(JSON.parse(line));
    },
  });
  return { lines, logger };
}

describe("the worker's console log", () => {
  test("masks sensitive keys, bearer values and the login in a URL", () => {
    const { lines, logger } = recorded();

    logger.warn("worker.probe", {
      reason: "fetch https://agent:tok123@fake-git:3000/a.git failed",
      authorization: "Bearer abc123",
      nested: { detail: "sent Bearer abc123" },
    });

    const text = JSON.stringify(lines);
    expect(text).not.toContain("abc123");
    expect(text).not.toContain("tok123");
    expect(lines[0]).toMatchObject({
      fields: {
        reason: "fetch https://[REDACTED]@fake-git:3000/a.git failed",
        authorization: "[REDACTED]",
        nested: { detail: "sent Bearer [REDACTED]" },
      },
    });
  });

  test("masks the message a caller gives and the identity keys it lifts", () => {
    const { lines, logger } = recorded();

    logger.warn("worker.probe", {
      message: "pushed with Bearer abc123",
      session_id: "https://agent:tok123@fake-git:3000/a.git",
      turn_id: 7,
    });

    expect(lines[0]).toMatchObject({
      message: "pushed with Bearer [REDACTED]",
      session_id: "https://[REDACTED]@fake-git:3000/a.git",
      turn_id: "7",
    });
    const text = JSON.stringify(lines);
    expect(text).not.toContain("abc123");
    expect(text).not.toContain("tok123");
  });

  test("scrubs the values the process holds: egress token, nonce, catalog key", () => {
    const { lines, logger } = recorded();
    const held = ["wep_egress-token-one", "wln_nonce-one", "catalog-key-one"];
    const scrubbed = scrubbingLogger(logger, () => new SecretScrubber(held));

    scrubbed.error("worker.failed", {
      reason: `refused ${held[0]} for ${held[1]} with ${held[2]}`,
    });

    const text = JSON.stringify(lines);
    for (const value of held) expect(text).not.toContain(value);
    expect(lines[0]).toMatchObject({
      fields: { reason: "refused [REDACTED] for [REDACTED] with [REDACTED]" },
    });
  });

  test("stamps every line with the time, and keeps what is not secret", () => {
    const { lines, logger } = recorded();

    logger.info("worker.turn.started", { turn_id: "t-1", input_id: "i-1" });

    expect(lines).toEqual([
      {
        timestamp: NOW.toISOString(),
        level: "info",
        event: "worker.turn.started",
        message: "worker.turn.started",
        turn_id: "t-1",
        fields: { input_id: "i-1" },
      },
    ]);
  });

  test("a field cannot replace the record's own keys", () => {
    const { lines, logger } = recorded();

    logger.warn("worker.probe", {
      level: "debug",
      event: "other",
      timestamp: "never",
      kind: "kept",
    });

    expect(lines[0]).toEqual({
      timestamp: NOW.toISOString(),
      level: "warn",
      event: "worker.probe",
      message: "worker.probe",
      fields: { level: "debug", timestamp: "never", kind: "kept" },
    });
  });

  describe("an Error given as the error field", () => {
    const failure = () =>
      Object.assign(new TypeError("push refused with Bearer abc123"), {
        code: "EPUSH",
      });

    test("becomes the record's error, masked, with no stack below debug", () => {
      const { lines, logger } = recorded();

      logger.error("worker.failed", { error: failure(), stage: "push" });

      expect(lines[0]).toMatchObject({
        error: {
          kind: "TypeError",
          message: "push refused with Bearer [REDACTED]",
          source_code: "EPUSH",
        },
        fields: { stage: "push" },
      });
      expect(lines[0]?.error).not.toHaveProperty("stack");
      expect(lines[0]?.fields).not.toHaveProperty("error");
      expect(JSON.stringify(lines)).not.toContain("abc123");
    });

    test("carries a masked stack at debug", () => {
      const lines: Array<Record<string, unknown>> = [];
      const logger = createConsoleLogger({
        level: "debug",
        write: (line) => lines.push(JSON.parse(line)),
      });
      const error = failure();
      error.stack =
        "TypeError: boom\n    at push (https://agent:tok123@host/a)";

      logger.error("worker.failed", { error });

      const { stack } = lines[0]?.error as { stack: string };
      expect(stack).toContain("at push (https://[REDACTED]@host/a)");
      expect(JSON.stringify(lines)).not.toContain("tok123");
    });

    test("survives the scrubbing wrapper the worker logs through, held values masked", () => {
      const { lines, logger } = recorded();
      const scrubbed = scrubbingLogger(
        logger,
        () => new SecretScrubber(["wep_egress-token-one"]),
      );

      scrubbed.error("worker.failed", {
        error: new Error("refused wep_egress-token-one"),
      });

      expect(lines[0]).toMatchObject({
        error: { kind: "Error", message: "refused [REDACTED]" },
      });
      expect(JSON.stringify(lines)).not.toContain("wep_egress-token-one");
    });

    test("keeps its code and the errors under it through the scrubbing wrapper, held values masked", () => {
      const { lines, logger } = recorded();
      const held = "wep_egress-token-one";
      const scrubbed = scrubbingLogger(
        logger,
        () => new SecretScrubber([held]),
      );
      const first = Object.assign(new Error(`socket closed for ${held}`), {
        code: "ECONNRESET",
      });
      const second = new TypeError(`fetch failed with ${held}`, {
        cause: first,
      });
      first.cause = second;

      scrubbed.error("worker.failed", {
        error: Object.assign(new Error("claim refused", { cause: second }), {
          code: "BACKEND_UNAVAILABLE",
          category: "unavailable",
          retryable: true,
        }),
      });

      expect(lines[0]?.error).toEqual({
        code: "BACKEND_UNAVAILABLE",
        category: "unavailable",
        retryable: true,
        kind: "Error",
        message: "claim refused",
        causes: [
          { kind: "TypeError", message: "fetch failed with [REDACTED]" },
          {
            kind: "Error",
            message: "socket closed for [REDACTED]",
            source_code: "ECONNRESET",
          },
        ],
      });
      expect(JSON.stringify(lines)).not.toContain(held);
    });

    test("the errors a group of them holds are masked through the scrubbing wrapper", () => {
      const { lines, logger } = recorded();
      const held = "wep_egress-token-one";
      const scrubbed = scrubbingLogger(
        logger,
        () => new SecretScrubber([held]),
      );

      scrubbed.error("worker.failed", {
        error: new AggregateError(
          [new Error(`first for ${held}`), new TypeError(`second for ${held}`)],
          "every address failed",
        ),
      });

      expect(lines[0]?.error).toMatchObject({
        message: "every address failed",
        causes: [
          { kind: "Error", message: "first for [REDACTED]" },
          { kind: "TypeError", message: "second for [REDACTED]" },
        ],
      });
      expect(JSON.stringify(lines)).not.toContain(held);
    });

    test("one whose name and message are no text still leaves its line", () => {
      const { lines, logger } = recorded();
      const scrubbed = scrubbingLogger(logger, () => new SecretScrubber([]));

      scrubbed.error("worker.failed", {
        error: Object.assign(new Error("replaced"), { name: 7, message: null }),
      });

      expect(lines[0]).toMatchObject({
        event: "worker.failed",
        error: { kind: "7", message: "null" },
      });
    });

    describe("through the scrubbing wrapper at debug", () => {
      const held = ["wep_egress-token-one", "wln_nonce-one"];
      function wrapped() {
        const lines: Array<Record<string, unknown>> = [];
        const logger = createConsoleLogger({
          level: "debug",
          write: (line) => lines.push(JSON.parse(line)),
        });
        return {
          lines,
          scrubbed: scrubbingLogger(logger, () => new SecretScrubber(held)),
        };
      }

      test("the stack carries no held value: it starts with the message", () => {
        const { lines, scrubbed } = wrapped();

        scrubbed.error("worker.failed", {
          error: new Error(`refused ${held[0]} for ${held[1]}`),
        });

        const { stack } = lines[0]?.error as { stack: string };
        expect(stack).toStartWith("Error: refused [REDACTED] for [REDACTED]");
        const text = JSON.stringify(lines);
        for (const value of held) expect(text).not.toContain(value);
      });

      test("the code and kind carry no held value, and both are masked by the log rules", () => {
        const { lines, scrubbed } = wrapped();

        scrubbed.error("worker.failed", {
          error: Object.assign(new Error("push refused"), {
            name: `PushError ${held[1]} Bearer abc123`,
            code: `E_${held[0]} Bearer abc123`,
          }),
        });

        expect(lines[0]?.error).toMatchObject({
          kind: "PushError [REDACTED] Bearer [REDACTED]",
          source_code: "E_[REDACTED] Bearer [REDACTED]",
        });
        const text = JSON.stringify(lines);
        expect(text).not.toContain(held[0] as string);
        expect(text).not.toContain(held[1] as string);
        expect(text).not.toContain("abc123");
      });
    });

    test("a string error stays under fields", () => {
      const { lines, logger } = recorded();

      logger.error("worker.failed", { error: "upstream said: Bearer abc123" });

      expect(lines[0]).toMatchObject({
        fields: { error: "upstream said: Bearer [REDACTED]" },
      });
      expect(lines[0]).not.toHaveProperty("error");
    });
  });

  test("LOG_LEVEL=warn leaves info out", () => {
    const before = process.env.LOG_LEVEL;
    process.env.LOG_LEVEL = "warn";
    let built: ReturnType<typeof recorded>;
    try {
      built = recorded();
    } finally {
      if (before === undefined) delete process.env.LOG_LEVEL;
      else process.env.LOG_LEVEL = before;
    }
    const { lines, logger } = built;

    logger.info("worker.claimed");
    logger.warn("worker.stopping");
    logger.error("worker.failed");

    expect(lines.map((line) => line.event)).toEqual([
      "worker.stopping",
      "worker.failed",
    ]);
  });
});
