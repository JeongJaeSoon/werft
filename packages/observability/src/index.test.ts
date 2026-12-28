import { describe, expect, test } from "bun:test";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { fakeSecret, fakeSecrets } from "@werft-ai/testkit/secret-shapes";
import {
  createLogger,
  logLevelFromEnv,
  MemoryLogSink,
  resolveLogLevel,
} from "./index.ts";

const REDACTED = "[REDACTED]";

function logged(includeMessageBodies = false) {
  const sink = new MemoryLogSink();
  return {
    sink,
    logger: createLogger({ sinks: [sink], includeMessageBodies }),
  };
}

describe("structured logging", () => {
  test("keeps a stable event separate from the human-readable message", () => {
    const sink = new MemoryLogSink();
    const logger = createLogger({ sinks: [sink] });

    logger.info("API request completed", {
      event: "api.request.completed",
      operation: "api_request",
    });

    expect(sink.records[0]).toMatchObject({
      event: "api.request.completed",
      message: "API request completed",
      fields: { operation: "api_request" },
    });
    expect(sink.records[0]?.fields).not.toHaveProperty("event");
  });

  test("redacts credentials, omits message bodies, and tolerates broken sinks", () => {
    const sink = new MemoryLogSink();
    const logger = createLogger({
      sinks: [sink, { write: () => Promise.reject(new Error("unavailable")) }],
    });
    const held = crypto.randomUUID();

    logger.info("turn.received", {
      authorization: `Bearer ${held}`,
      GIT_TOKEN: held,
      ANTHROPIC_API_KEY: held,
      AWS_SECRET_ACCESS_KEY: held,
      nested: { access_token: held },
      message: "also omitted",
      request_body: { message: "do not retain this" },
      content: "also omitted",
      requestBody: "also omitted",
      safe: "visible",
    });
    logger.info(`sent Bearer ${held}`);

    expect(sink.records).toHaveLength(2);
    expect(sink.records[0]?.fields).toEqual({
      authorization: REDACTED,
      GIT_TOKEN: REDACTED,
      ANTHROPIC_API_KEY: REDACTED,
      AWS_SECRET_ACCESS_KEY: REDACTED,
      nested: { access_token: REDACTED },
      safe: "visible",
    });
    expect(sink.records[1]?.message).toBe(`sent Bearer ${REDACTED}`);
  });

  test("drops the login from a URL and keeps the rest of it", () => {
    const sink = new MemoryLogSink();
    const logger = createLogger({ sinks: [sink] });

    logger.warn("fetch https://agent:tok123@fake-git:3000/a.git failed", {
      remote: "https://tok123@github.com/o/r.git",
      at: "https://user:p@ss@host.test/r?by=a@b",
      mail: "someone@example.test",
    });

    expect(sink.records[0]?.message).toBe(
      "fetch https://[REDACTED]@fake-git:3000/a.git failed",
    );
    expect(sink.records[0]?.fields).toEqual({
      remote: "https://[REDACTED]@github.com/o/r.git",
      at: "https://[REDACTED]@host.test/r?by=a@b",
      mail: "someone@example.test",
    });
  });

  test("each credential shape goes from a message and a field, and the words around it and its near misses stay", () => {
    for (const fake of fakeSecrets()) {
      const { sink, logger } = logged();
      logger.warn(`call failed: ${fake.value} (retrying)`, {
        error: `upstream said ${fake.value} twice`,
        near: fake.nearMisses.join(" "),
      });

      // A private key block with no end runs to the end of the text.
      const after = fake.shape === "private_key" ? "" : " (retrying)";
      const afterField = fake.shape === "private_key" ? "" : " twice";
      const kept = JSON.stringify(sink.records);
      expect([
        fake.shape,
        kept.includes(JSON.stringify(fake.value).slice(1, -1)),
      ]).toEqual([fake.shape, false]);
      expect([fake.shape, sink.records[0]?.message]).toEqual([
        fake.shape,
        `call failed: ${REDACTED}${after}`,
      ]);
      expect([fake.shape, sink.records[0]?.fields]).toEqual([
        fake.shape,
        {
          error: `upstream said ${REDACTED}${afterField}`,
          near: fake.nearMisses.join(" "),
        },
      ]);
    }
  });

  test("a count in a field named for tokens stays a count", () => {
    const { sink, logger } = logged();
    const fields = {
      charged_tokens: 1200,
      held_tokens: 0,
      input_tokens: 345,
      output_tokens: 67,
      token_count_known: true,
      token: null,
    };
    logger.warn("budget unknown", fields);
    logger.warn("budget unknown", { held_tokens: "1200" });

    expect(sink.records[0]?.fields).toEqual(fields);
    expect(sink.records[1]?.fields).toEqual({ held_tokens: REDACTED });
  });

  test("a sensitive name hides what follows it, a plain word such as output: hides nothing", () => {
    const { sink, logger } = logged();
    const value = crypto.randomUUID();
    const slack = fakeSecret("slack-bot-token");

    for (const message of [
      "Worker output: none",
      "Skipped input=3 rows",
      "message: queued, body: empty, prompt: kept",
      `Worker output: ${slack}`,
      `login failed, password: ${value} (twice)`,
      `retry with token=${value} next`,
      `retry with token=${value}"quoted" next`,
      `config\npassword:\n  ${value}\nafter`,
    ]) {
      logger.warn(message);
    }
    logger.warn("claimed", {
      input_id: "inp_1",
      error_message: "Worker output: none",
      message: "omitted",
      output: "omitted",
    });

    const kept = JSON.stringify(sink.records);
    expect([kept.includes(slack), kept.includes(value)]).toEqual([
      false,
      false,
    ]);
    expect(sink.records.slice(0, -1).map((record) => record.message)).toEqual([
      "Worker output: none",
      "Skipped input=3 rows",
      "message: queued, body: empty, prompt: kept",
      `Worker output: ${REDACTED}`,
      `login failed, password: ${REDACTED}`,
      `retry with token=${REDACTED} next`,
      `retry with token=${REDACTED}`,
      `config\npassword:${REDACTED}`,
    ]);
    expect(sink.records.at(-1)?.fields).toEqual({
      input_id: "inp_1",
      error_message: "Worker output: none",
    });
  });

  test("a crash's lines stay, each losing only what the rules point at", () => {
    const { sink, logger } = logged();
    const value = crypto.randomUUID();
    const slack = fakeSecret("slack-bot-token");

    logger.warn("Execution resource failed; log tail kept", {
      log_tail: [
        '{"level":"info","event":"worker.claimed"}',
        "WorkerGatewayRequestError: POST /bootstrap-claim answered a body this worker cannot read: [",
        '    "message": "Invalid input: expected string, received undefined"',
        `    sent ${slack} upstream`,
        "      at post (/app/apps/worker/src/gateway-client.ts:269:13)",
        `    password: ${value}`,
        "      at processTicksAndRejections (native:7:39)",
      ].join("\n"),
    });

    const kept = JSON.stringify(sink.records);
    expect([kept.includes(slack), kept.includes(value)]).toEqual([
      false,
      false,
    ]);
    expect(sink.records[0]?.fields).toEqual({
      log_tail: [
        '{"level":"info","event":"worker.claimed"}',
        "WorkerGatewayRequestError: POST /bootstrap-claim answered a body this worker cannot read: [",
        '    "message": "Invalid input: expected string, received undefined"',
        `    sent ${REDACTED} upstream`,
        "      at post (/app/apps/worker/src/gateway-client.ts:269:13)",
        `    password: ${REDACTED}`,
      ].join("\n"),
    });
  });

  test("a message made of plain words, URLs, credential shapes and named values shows exactly the words", () => {
    const canaryOf = (n: number) => `canary${n}x`;
    const shaped = fakeSecrets().filter((each) => each.shape !== "private_key");
    type Piece = { raw: string; shown: string };
    const piece = fc.oneof(
      fc
        .constantFrom(
          "operation",
          "failed:",
          "output:",
          "input=3",
          "checkpoint.completed",
          "/srv/a.ts",
        )
        .map((text): Piece => ({ raw: text, shown: text })),
      fc.nat().map(
        (n): Piece => ({
          raw: `https://agent:${canaryOf(n)}@host.test/r.git`,
          shown: `https://${REDACTED}@host.test/r.git`,
        }),
      ),
      fc.tuple(fc.constantFrom("?token=", "?by=a&api_key="), fc.nat()).map(
        ([query, n]): Piece => ({
          raw: `https://host.test/r.git${query}${canaryOf(n)}`,
          shown: `https://host.test/r.git${query}${REDACTED}`,
        }),
      ),
      fc
        // Named here and filled in below: a failing case prints its pieces.
        .constantFrom(...shaped.map((fake) => fake.shape))
        .map((shape): Piece => ({ raw: `<${shape}>`, shown: REDACTED })),
      fc.nat().map(
        (n): Piece => ({
          raw: `Bearer ${canaryOf(n)}`,
          shown: `Bearer ${REDACTED}`,
        }),
      ),
      fc
        .tuple(
          fc.constantFrom("password", "api_key", "token", "secret"),
          fc.nat(),
        )
        .map(
          ([name, n]): Piece => ({
            raw: `${name}=${canaryOf(n)}`,
            shown: `${name}=${REDACTED}`,
          }),
        ),
    );
    assertProperty(
      fc.property(
        fc.array(piece, { minLength: 1, maxLength: 6 }),
        fc.boolean(),
        (pieces, bodies) => {
          const { sink, logger } = logged(bodies);
          const named = pieces.map((each) => each.raw).join(" ");
          const message = shaped.reduce(
            (text, fake) => text.replaceAll(`<${fake.shape}>`, fake.value),
            named,
          );
          logger.error(message);
          const written = JSON.stringify(sink.records);
          expect(
            shaped
              .filter((fake) => written.includes(fake.value))
              .map((fake) => fake.shape),
          ).toEqual([]);
          expect(sink.records[0]?.message).toBe(
            pieces.map((each) => each.shown).join(" "),
          );
          for (const planted of message.match(/canary\d+x/g) ?? []) {
            expect(written).not.toContain(planted);
          }
        },
      ),
    );
  });

  test("lifts the identity keys out of fields, masked, the turn as text, in the record's order", () => {
    const { sink, logger } = logged();

    logger.withContext({ request_id: "req_1" }, () =>
      logger.warn("Exchange refused", {
        event: "egress.refused",
        stage: "open",
        workspace_id: "ws_1",
        attempt_id: "Bearer abc123",
        turn_id: 7,
        session_id: "https://agent:tok123@fake-git:3000/a.git",
      }),
    );

    const record = sink.records[0];
    expect(JSON.stringify(record)).not.toMatch(/abc123|tok123/);
    expect(record).toMatchObject({
      request_id: "req_1",
      session_id: `https://${REDACTED}@fake-git:3000/a.git`,
      turn_id: "7",
      attempt_id: `Bearer ${REDACTED}`,
      workspace_id: "ws_1",
      fields: { stage: "open" },
    });
    expect(Object.keys(record ?? {})).toEqual([
      "timestamp",
      "level",
      "event",
      "message",
      "request_id",
      "session_id",
      "turn_id",
      "attempt_id",
      "workspace_id",
      "trace_id",
      "fields",
    ]);
  });

  test("a runtime token's id from the context goes at the top, after the workspace", () => {
    const { sink, logger } = logged();

    logger.withContext({ runtime_token_id: "rt_1" }, () =>
      logger.info("probe", { workspace_id: "ws_1" }),
    );

    const record = sink.records[0];
    expect(record?.runtime_token_id).toBe("rt_1");
    expect(Object.keys(record ?? {})).toEqual([
      "timestamp",
      "level",
      "message",
      "workspace_id",
      "runtime_token_id",
    ]);
  });

  test("an identity key a call gives wins over the context's, and an empty one is left out", () => {
    const { sink, logger } = logged();

    logger.withContext({ session_id: "ses_context" }, () =>
      logger.info("probe", { session_id: "ses_call", turn_id: null }),
    );

    expect(sink.records[0]?.session_id).toBe("ses_call");
    expect(sink.records[0]).not.toHaveProperty("turn_id");
    expect(sink.records[0]).not.toHaveProperty("fields");
  });

  test("an Error given as the error field becomes the record's masked error, its stack only at debug", () => {
    const failure = () =>
      Object.assign(new TypeError("push refused with Bearer abc123"), {
        code: "E_PUSH Bearer abc123",
      });
    const at = (level: "info" | "debug") => {
      const sink = new MemoryLogSink();
      createLogger({ level, sinks: [sink] }).error("Push failed", {
        error: failure(),
        remote: "origin",
      });
      return sink.records[0];
    };

    const info = at("info");
    expect(JSON.stringify(info)).not.toContain("abc123");
    expect(info?.error).toEqual({
      kind: "TypeError",
      message: `push refused with Bearer ${REDACTED}`,
      source_code: `E_PUSH Bearer ${REDACTED}`,
    });
    expect(info?.fields).toEqual({ remote: "origin" });
    expect(Object.keys(info ?? {}).slice(-2)).toEqual(["error", "fields"]);

    const debug = at("debug");
    expect(JSON.stringify(debug)).not.toContain("abc123");
    expect(debug?.error?.stack).toStartWith(
      `TypeError: push refused with Bearer ${REDACTED}`,
    );
  });

  test("does not propagate logging preparation failures", () => {
    const logger = createLogger({
      sinks: [new MemoryLogSink()],
      now: () => {
        throw new Error("clock unavailable");
      },
    });

    expect(() => logger.info("ignored")).not.toThrow();
  });

  test("uses LOG_LEVEL compatible values and filters lower records", () => {
    const sink = new MemoryLogSink();
    const logger = createLogger({ level: "warn", sinks: [sink] });
    logger.info("not-emitted");
    logger.warn("emitted");

    expect(resolveLogLevel("DEBUG")).toBe("debug");
    expect(resolveLogLevel("not-a-level")).toBe("info");
    expect(logLevelFromEnv(undefined)).toBe("info");
    expect(logLevelFromEnv("")).toBe("info");
    expect(logLevelFromEnv("WARN")).toBe("warn");
    expect(resolveLogLevel(" warn ")).toBe(logLevelFromEnv(" warn "));
    expect(() => logLevelFromEnv("inf0")).toThrow(
      'LOG_LEVEL must be one of debug|info|warn|error, got "inf0"',
    );
    expect(sink.records.map((record) => record.message)).toEqual(["emitted"]);
  });

  // The API builds its logger without a level, so this default is what makes
  // LOG_LEVEL reach it.
  test("a logger made without a level follows LOG_LEVEL", () => {
    const before = process.env.LOG_LEVEL;
    const levelsEmitted = (value: string | undefined): string[] => {
      if (value === undefined) {
        delete process.env.LOG_LEVEL;
      } else {
        process.env.LOG_LEVEL = value;
      }
      const sink = new MemoryLogSink();
      const logger = createLogger({ sinks: [sink] });
      logger.debug("d");
      logger.info("i");
      logger.warn("w");
      logger.error("e");
      return sink.records.map((record) => record.level);
    };
    try {
      expect(levelsEmitted(undefined)).toEqual(["info", "warn", "error"]);
      expect(levelsEmitted("warn")).toEqual(["warn", "error"]);
      expect(levelsEmitted("loud")).toEqual(["info", "warn", "error"]);
    } finally {
      if (before === undefined) {
        delete process.env.LOG_LEVEL;
      } else {
        process.env.LOG_LEVEL = before;
      }
    }
  });
});

describe("M0 async flow simulation", () => {
  test("propagates API context through claim, turn, and checkpoint", async () => {
    const sink = new MemoryLogSink();
    const logger = createLogger({ sinks: [sink] });

    await logger.withContext({ session_id: "session-1" }, async () => {
      logger.info("api.accepted", { route: "/sessions" });
      await Promise.resolve();
      logger.info("worker.claimed");
      await logger.withContext({ turn_id: 7 }, async () => {
        logger.info("turn.started", { body: "private prompt" });
        await Promise.resolve();
        logger.info("checkpoint.stored");
      });
    });

    expect(sink.records.map((record) => record.message)).toEqual([
      "api.accepted",
      "worker.claimed",
      "turn.started",
      "checkpoint.stored",
    ]);
    expect(sink.records.map((record) => record.session_id)).toEqual([
      "session-1",
      "session-1",
      "session-1",
      "session-1",
    ]);
    expect(sink.records.slice(2).map((record) => record.turn_id)).toEqual([
      "7",
      "7",
    ]);
    expect(sink.records[2]?.fields).toBeUndefined();
  });
});
