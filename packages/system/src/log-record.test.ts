import { describe, expect, test } from "bun:test";
import { fakeSecrets } from "@werft-ai/testkit/secret-shapes";

import {
  type LogRecord,
  logError,
  logFormatFromEnv,
  logRecord,
  renderLogRecord,
  resolveLogFormat,
  withheldParams,
} from "./log-record.ts";
import { conversationTurnTraceId, turnTraceId } from "./trace-id.ts";

const AT = new Date("2026-12-26T00:12:07.000Z");

/** A failure as the error table names one, under two others. */
function twoCauses(): Error {
  const socket = Object.assign(new Error("connect ECONNREFUSED"), {
    code: "ECONNREFUSED",
  });
  const fetched = new TypeError("fetch failed", { cause: socket });
  return Object.assign(new Error("GitHub did not answer", { cause: fetched }), {
    category: "outside",
    code: "GITHUB_UNAVAILABLE",
    name: "GithubUnavailableError",
    retryable: true,
    source: "github",
    sourceCode: "HTTP 502",
    type: "service_no_answer",
  });
}

const record = (given: Partial<Parameters<typeof logRecord>[0]> = {}) =>
  logRecord({
    at: AT,
    level: "warn",
    service: "werft-api",
    version: "v0.7.0",
    message: "GitHub call failed",
    withStack: false,
    ...given,
  });

describe("an error in a log line", () => {
  test("says Werft's code, the outside name beside it, and every error under it, in this order", () => {
    const error = logError(twoCauses(), false);

    expect(JSON.stringify(error)).toBe(
      JSON.stringify({
        code: "GITHUB_UNAVAILABLE",
        type: "service_no_answer",
        category: "outside",
        retryable: true,
        kind: "GithubUnavailableError",
        message: "GitHub did not answer",
        source: "github",
        source_code: "HTTP 502",
        causes: [
          { kind: "TypeError", message: "fetch failed" },
          {
            kind: "Error",
            message: "connect ECONNREFUSED",
            source_code: "ECONNREFUSED",
          },
        ],
      }),
    );
  });

  test("a code the error table does not name is never `code`", () => {
    const error = Object.assign(new Error("boom"), { code: "ECONNRESET" });

    expect(logError(error, false)).toEqual({
      kind: "Error",
      message: "boom",
      source_code: "ECONNRESET",
    });
  });

  test("carries its stack only when asked, and a group's errors as its causes", () => {
    const group = new AggregateError([new Error("a"), new Error("b")], "both");

    expect(logError(group, false)).toEqual({
      kind: "AggregateError",
      message: "both",
      causes: [
        { kind: "Error", message: "a" },
        { kind: "Error", message: "b" },
      ],
    });
    expect(logError(group, true).stack).toContain("both");
  });

  test("causes that point at each other end, and a long chain is cut at five", () => {
    const one = new Error("one");
    const two = new Error("two", { cause: one });
    one.cause = two;
    expect(logError(one, false).causes?.map(({ message }) => message)).toEqual([
      "two",
    ]);

    let chain = new Error("0");
    for (let at = 1; at <= 9; at += 1) {
      chain = new Error(`${at}`, { cause: chain });
    }
    expect(
      logError(chain, false).causes?.map(({ message }) => message),
    ).toEqual(["8", "7", "6", "5", "4"]);
  });

  test("a failed query shows its SQLSTATE and neither its values nor the database's own text", () => {
    const value = crypto.randomUUID();
    const refused = Object.assign(
      new Error(`Key (token_hash)=(${value}) already exists.`),
      { code: "23505", severity: "ERROR" },
    );
    class DrizzleQueryError extends Error {
      readonly query = "insert into t values ($1)";
      readonly params = [value];
    }
    const failed = new DrizzleQueryError(
      `Failed query: insert into t values ($1)\nparams: ${value}`,
      { cause: refused },
    );

    const error = logError(failed, true);
    expect(error).toMatchObject({
      kind: "DrizzleQueryError",
      source_code: "23505",
      causes: [{ kind: "Error", source_code: "23505" }],
    });
    expect(error.causes?.[0]).not.toHaveProperty("message");
    expect(JSON.stringify(error)).not.toContain(value);
    expect(withheldParams(failed.message)).toEndWith("[params withheld]");
    // Held in another field, alone, in a list or by its text, it is shown the
    // same.
    const fields = { first: failed, all: [failed], text: failed.message };
    expect(JSON.stringify(record({ fields }))).not.toContain(value);
  });

  test("a secret in a cause is masked as one in the message is", () => {
    for (const { shape, value } of fakeSecrets()) {
      const error = new Error(`outer ${value}`, {
        cause: new Error(`inner ${value}`),
      });
      const line = renderLogRecord(record({ fields: { error } }), "json");
      const read = renderLogRecord(record({ fields: { error } }), "text");
      expect([shape, line.includes(value), read.includes(value)]).toEqual([
        shape,
        false,
        false,
      ]);
    }
  });
});

describe("the trace of a line", () => {
  test("is the active span's, and outside a span its turn's own", () => {
    const span = { trace_id: "a".repeat(32), span_id: "b".repeat(16) };
    const fields = { session_id: "ses_1", turn_id: 3 };

    expect(record({ fields, trace: span })).toMatchObject(span);
    const own = record({ fields });
    expect(own.trace_id).toBe(turnTraceId("ses_1", 3));
    expect(own).not.toHaveProperty("span_id");
    expect(record({ fields: { conversation_turn_id: "t_1" } }).trace_id).toBe(
      conversationTurnTraceId("t_1"),
    );
    // The session is what the logger works for, the turn the call's.
    expect(
      record({ ids: { session_id: "ses_1" }, fields: { turn_id: 3 } }).trace_id,
    ).toBe(turnTraceId("ses_1", 3));
  });

  test("is absent where no turn is named", () => {
    expect(record({ fields: { session_id: "ses_1" } })).not.toHaveProperty(
      "trace_id",
    );
    expect(record({ fields: { turn_id: 3 } })).not.toHaveProperty("trace_id");
  });
});

describe("LOG_FORMAT", () => {
  const full = () =>
    record({
      fields: {
        event: "github_call_failed",
        error: twoCauses(),
        exchange_id: "ex_1",
        session_id: "ses_1",
        turn_id: 3,
        path: "/repos/a b",
        nested: { count: 2 },
        waited_ms: 812,
      },
    });

  /** Every value under `value`, whatever holds it. */
  const leaves = (value: unknown): unknown[] =>
    value !== null && typeof value === "object"
      ? Object.values(value).flatMap(leaves)
      : [value];

  test("the text shape holds every value of the JSON line, for a person to read", () => {
    const line = JSON.parse(renderLogRecord(full(), "json")) as LogRecord;
    const { version: _version, ...rest } = line;
    const text = renderLogRecord(full(), "text");

    for (const value of leaves({ ...rest, level: "WARN" })) {
      expect(text).toContain(String(value));
    }
    expect(text).toContain("version=v0.7.0");
    expect(text.split("\n")).toEqual([
      "2026-12-26T00:12:07.000Z WARN  werft-api github_call_failed",
      "  GitHub call failed",
      expect.stringContaining("  error.code=GITHUB_UNAVAILABLE"),
    ]);
  });

  test("a value cannot start a line of its own or move the terminal's cursor", () => {
    const text = renderLogRecord(
      record({
        message: "first\nsecond\u001b[2J",
        fields: { said: "a\n2026-12-26 ERROR forged\u001b[31m" },
      }),
      "text",
    );

    expect(text).not.toContain("\u001b");
    expect(
      text
        .split("\n")
        .slice(1)
        .every((line) => /^ {2}/.test(line)),
    ).toBe(true);
    expect(text.split("\n")).toHaveLength(4);
  });

  test("unset it is text on a terminal and JSON anywhere else, and a wrong value stops the start", () => {
    for (const unset of [undefined, "", " "]) {
      expect(logFormatFromEnv(unset, true)).toBe("text");
      expect(logFormatFromEnv(unset, false)).toBe("json");
    }
    expect(logFormatFromEnv(" JSON ", true)).toBe("json");
    expect(logFormatFromEnv("text", false)).toBe("text");
    expect(() => logFormatFromEnv("pretty", false)).toThrow(
      'LOG_FORMAT must be one of json|text, got "pretty"',
    );
    expect(resolveLogFormat("pretty", false)).toBe("json");
  });
});
