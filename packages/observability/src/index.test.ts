import { describe, expect, test } from "bun:test";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import {
  createLogger,
  logLevelFromEnv,
  MemoryLogSink,
  resolveLogLevel,
} from "./index.ts";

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

    logger.info("turn.received", {
      authorization: "Bearer secret-value",
      GIT_TOKEN: "ghp_secret",
      ANTHROPIC_API_KEY: "sk-secret",
      AWS_SECRET_ACCESS_KEY: "secret",
      nested: { access_token: "secret" },
      message: "also omitted",
      request_body: { message: "do not retain this" },
      content: "also omitted",
      safe: "visible",
    });
    logger.info("Bearer token-value");

    expect(sink.records).toHaveLength(2);
    expect(sink.records[0]?.fields).toEqual({
      authorization: "[REDACTED]",
      GIT_TOKEN: "[REDACTED]",
      ANTHROPIC_API_KEY: "[REDACTED]",
      AWS_SECRET_ACCESS_KEY: "[REDACTED]",
      nested: { access_token: "[REDACTED]" },
      safe: "visible",
    });
    expect(sink.records[1]?.message).toBe("[REDACTED]");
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

  test("keeps a crash's lines up to its first named value", () => {
    const sink = new MemoryLogSink();
    const logger = createLogger({ sinks: [sink] });
    const canary = "canary-continued-1552";

    logger.warn("Execution resource failed; log tail kept", {
      log_tail: [
        '{"level":"info","event":"worker.claimed"}',
        "WorkerGatewayRequestError: POST /bootstrap-claim answered a body this worker cannot read: [",
        '    "path": ["runtime", "profile_id"],',
        '    "message": "Invalid input: expected string, received undefined"',
        `    ${canary}`,
        "      at post (/app/apps/worker/src/gateway-client.ts:269:13)",
        `  ${canary}`,
        "      at processTicksAndRejections (native:7:39)",
        "",
      ].join("\n"),
      single: "Invalid input: expected string",
    });

    expect(sink.records[0]?.fields).toEqual({
      log_tail: [
        '{"level":"info","event":"worker.claimed"}',
        "WorkerGatewayRequestError: POST /bootstrap-claim answered a body this worker cannot read: [",
        '    "path": ["runtime", "profile_id"],',
        "[REDACTED]",
      ].join("\n"),
      single: "[REDACTED]",
    });
    expect(JSON.stringify(sink.records).includes(canary)).toBe(false);
  });

  // Every value the generator plants is named canary..., so a leak is a
  // canary in the written record.
  const REDACTED = "[REDACTED]";
  const canaryOf = (n: number) => `canary${n}x`;

  test("a multi-line value loses the lines a secret spans and everything from a named value on, and keeps the rest", () => {
    type Line = { raw: string; shown: string; hidden: boolean; named: boolean };
    const line = (raw: string, hidden: boolean, named = false): Line => ({
      raw,
      shown: raw,
      hidden,
      named,
    });
    // Lines no rule points at.
    const plain = fc
      .constantFrom(
        "start",
        "end",
        "worker.claimed",
        "    at f (/srv/app.ts:1:2)",
        "{",
        "}",
        "path /srv/a.ts",
        "",
        "  ",
      )
      .map((text) => [line(text, false)]);
    // The login goes; the host, path and query say which call failed.
    const url = fc.oneof(
      fc
        .tuple(fc.nat(), fc.constantFrom("", "?by=a@b"))
        .map(([n, query]): Line[] => [
          {
            raw: `clone https://agent:${canaryOf(n)}@host.test/r.git${query}`,
            shown: `clone https://${REDACTED}@host.test/r.git${query}`,
            hidden: false,
            named: false,
          },
        ]),
      // A name in the query says a value follows, as it does anywhere else.
      fc
        .tuple(fc.nat(), fc.constantFrom("?token=", "?by=a&api_key="))
        .map(([n, query]) => [
          line(
            `fetch https://host.test/r.git${query}${canaryOf(n)}`,
            true,
            true,
          ),
        ]),
    );
    const shaped = fc
      .tuple(fc.constantFrom("sk-", "ghp_", "Bearer ", "AKIA"), fc.nat())
      .map(([prefix, n]) => [
        line(
          `key ${prefix}${prefix === "AKIA" ? String(n).padStart(16, "0") : canaryOf(n)}`,
          true,
        ),
      ]);
    const across = fc
      .nat()
      .map((n) => [line("Bearer", true), line(canaryOf(n), true)]);
    const named = fc.oneof(
      fc
        .tuple(
          fc.constantFrom(
            "password: ",
            "token=",
            "prompt: ",
            "api_key=",
            "authorization: ",
          ),
          fc.nat(),
        )
        .map(([name, n]) => [line(`${name}${canaryOf(n)}`, true, true)]),
      fc
        .nat()
        .map((n) => [
          line("password:", true, true),
          line(`  ${canaryOf(n)}`, true, true),
        ]),
    );
    type Case = { value: string; expected: string; planted: string[] };
    const cases: fc.Arbitrary<Case> = fc
      .tuple(
        fc.array(fc.oneof(plain, plain, url, shaped, across, named), {
          minLength: 1,
          maxLength: 8,
        }),
        fc.constantFrom("\n", "\r\n", "\r"),
      )
      .map(([groups, eol]) => {
        const lines = groups.flat();
        const from = lines.findIndex((each) => each.named);
        let expected = "";
        let hiding = false;
        for (const [index, each] of lines.entries()) {
          const hide = each.hidden || (from !== -1 && index >= from);
          if (!(hide && hiding)) {
            expected +=
              (index === 0 ? "" : eol) + (hide ? REDACTED : each.shown);
          }
          hiding = hide;
        }
        return {
          value: lines.map((each) => each.raw).join(eol),
          expected,
          planted: [
            ...lines.flatMap((each) => each.raw.match(/canary\d+x/g) ?? []),
            ...lines.flatMap((each) => each.raw.match(/AKIA\d{16}/g) ?? []),
          ],
        };
      });
    const named1552 = "canary-named-1552";
    const shaped1552 = "canary1552shaped";
    const example = (value: string, expected: string, planted: string[]) => [
      { value, expected, planted },
    ];
    assertProperty(
      fc.property(cases, ({ value, expected, planted }) => {
        const sink = new MemoryLogSink();
        createLogger({ sinks: [sink] }).warn("cases", { log_tail: value });
        expect(sink.records[0]?.fields).toEqual({ log_tail: expected });
        const written = JSON.stringify(sink.records);
        for (const secret of planted) expect(written).not.toContain(secret);
      }),
      {
        examples: [
          example(
            `start\nfetch https://host.test/r.git?token=${named1552}\nafter`,
            `start\n${REDACTED}`,
            [named1552],
          ),
          example(
            `config\npassword:\n  ${named1552}\nafter`,
            `config\n${REDACTED}`,
            [named1552],
          ),
          example(
            `start\nprompt: first line\n${named1552}`,
            `start\n${REDACTED}`,
            [named1552],
          ),
          example(`start\npassword\n=${named1552}`, `start\n${REDACTED}`, [
            named1552,
          ]),
          example(`start\rtoken=${named1552}\rafter`, `start\r${REDACTED}`, [
            named1552,
          ]),
          example(`input: x\n    at ${named1552} (/srv/app.ts:1:2)`, REDACTED, [
            named1552,
          ]),
          example(
            `Error\n    at f (/srv/password:${named1552}:1:2)\nnext`,
            `Error\n${REDACTED}`,
            [named1552],
          ),
          example("start\npassword:\n\t\t \n\n", `start\n${REDACTED}`, []),
          example(
            `start\nkey sk-${shaped1552}\nend`,
            `start\n${REDACTED}\nend`,
            [shaped1552],
          ),
          example(
            `start\nBearer\n${shaped1552}\nend`,
            `start\n${REDACTED}\nend`,
            [shaped1552],
          ),
          example(
            "clone https://agent:pw@host.test/r.git\nnext",
            `clone https://${REDACTED}@host.test/r.git\nnext`,
            [],
          ),
        ],
      },
    );
  });

  test("a message naming a sensitive value, or carrying a secret-shaped one, is hidden whole, with message bodies or without", () => {
    const KEYS = [
      "password",
      "api_key",
      "access-key",
      "authorization",
      "token",
      "credential",
      "request_body",
      "prompt",
    ];
    type Piece = { raw: string; shown: string; hides: boolean };
    const piece = fc.oneof(
      fc
        .constantFrom(
          "operation",
          "failed:",
          "checkpoint.completed",
          "at",
          "/srv/a.ts",
        )
        .map((text): Piece => ({ raw: text, shown: text, hides: false })),
      fc.nat().map(
        (n): Piece => ({
          raw: `https://agent:${canaryOf(n)}@host.test/r.git`,
          shown: `https://${REDACTED}@host.test/r.git`,
          hides: false,
        }),
      ),
      fc.tuple(fc.constantFrom("?token=", "?by=a&api_key="), fc.nat()).map(
        ([query, n]): Piece => ({
          raw: `https://host.test/r.git${query}${canaryOf(n)}`,
          shown: "",
          hides: true,
        }),
      ),
      fc.tuple(fc.constantFrom("sk-", "ghp_", "Bearer "), fc.nat()).map(
        ([prefix, n]): Piece => ({
          raw: `${prefix}${canaryOf(n)}`,
          shown: "",
          hides: true,
        }),
      ),
      fc
        .tuple(fc.constantFrom(...KEYS), fc.constantFrom("=", ": "), fc.nat())
        .map(
          ([name, mark, n]): Piece => ({
            raw: `${name}${mark}${canaryOf(n)}`,
            shown: "",
            hides: true,
          }),
        ),
    );
    type Case = { message: string; expected: string; bodies: boolean };
    const cases: fc.Arbitrary<Case> = fc
      .tuple(fc.array(piece, { minLength: 1, maxLength: 6 }), fc.boolean())
      .map(([pieces, bodies]) => ({
        message: pieces.map((each) => each.raw).join(" "),
        expected: pieces.some((each) => each.hides)
          ? REDACTED
          : pieces.map((each) => each.shown).join(" "),
        bodies,
      }));
    const canary = "SYNTHETIC_LOG_CANARY";
    const examples = [false, true].flatMap((bodies) =>
      KEYS.flatMap((name) =>
        [`${name}=${canary}`, `${name}: ${canary}`].map((said) => [
          { message: `operation failed: ${said}`, expected: REDACTED, bodies },
        ]),
      ),
    );
    assertProperty(
      fc.property(cases, ({ message, expected, bodies }) => {
        const sink = new MemoryLogSink();
        const logger = createLogger({
          sinks: [sink],
          includeMessageBodies: bodies,
        });
        logger.error(message);
        expect(sink.records[0]?.message).toBe(expected);
        const written = JSON.stringify(sink.records);
        for (const planted of message.match(
          /canary\d+x|SYNTHETIC_LOG_CANARY/g,
        ) ?? []) {
          expect(written).not.toContain(planted);
        }
      }),
      {
        examples: [
          ...examples,
          [
            {
              message: `fetch https://host.test/r.git?token=${canary} failed`,
              expected: REDACTED,
              bodies: false,
            },
          ],
        ],
      },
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

    await logger.withContext(
      { session_id: "session-1", pod_id: "worker-1" },
      async () => {
        logger.info("api.accepted", { route: "/sessions" });
        await Promise.resolve();
        logger.info("worker.claimed");
        await logger.withContext({ turn_id: 7 }, async () => {
          logger.info("turn.started", { body: "private prompt" });
          await Promise.resolve();
          logger.info("checkpoint.stored");
        });
      },
    );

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
      7, 7,
    ]);
    expect(sink.records[2]?.fields).toBeUndefined();
  });
});
