import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { createProxyLogger } from "./logger.ts";

describe("the proxy's log", () => {
  test("runs the platform's masking rules, copied byte for byte", () => {
    const copy = readFileSync(join(import.meta.dir, "redaction.ts"), "utf8");
    const platform = readFileSync(
      join(import.meta.dir, "../../../packages/system/src/redaction.ts"),
      "utf8",
    );
    expect(copy).toBe(platform);
  });

  test("masks sensitive keys, bearer values and the login in a URL", () => {
    const lines: string[] = [];
    const logger = createProxyLogger("info", (line) => lines.push(line));

    logger.warn("proxy.probe", {
      authorization: "Bearer abc123",
      url: "https://agent:tok123@fake-git:3000/a.git",
      error: "upstream said: Bearer abc123",
      host: "fake-git",
    });

    const text = lines.join("\n");
    expect(text).not.toContain("abc123");
    expect(text).not.toContain("tok123");
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
      level: "warn",
      message: "proxy.probe",
      fields: {
        authorization: "[REDACTED]",
        url: "https://[REDACTED]@fake-git:3000/a.git",
        error: "upstream said: Bearer [REDACTED]",
        host: "fake-git",
      },
    });
  });

  test("lifts the identity keys to the top, masked, the turn as text", () => {
    const lines: string[] = [];
    createProxyLogger("info", (line) => lines.push(line)).warn("proxy.probe", {
      session_id: "https://agent:tok123@fake-git:3000/a.git",
      attempt_id: "Bearer abc123",
      turn_id: 7,
      purpose: "provider",
    });

    const text = lines.join("\n");
    expect(text).not.toContain("abc123");
    expect(text).not.toContain("tok123");
    const record = JSON.parse(lines[0] ?? "{}");
    expect(record).toMatchObject({
      session_id: "https://[REDACTED]@fake-git:3000/a.git",
      attempt_id: "Bearer [REDACTED]",
      turn_id: "7",
      fields: { purpose: "provider" },
    });
    expect(Object.keys(record)).toEqual([
      "timestamp",
      "level",
      "message",
      "session_id",
      "turn_id",
      "attempt_id",
      "fields",
    ]);
  });

  test("writes an Error given as the error field as the record's masked error", () => {
    const failure = () =>
      Object.assign(new TypeError("connect refused for Bearer abc123"), {
        code: "ECONNREFUSED",
      });
    const lineAt = (level: "info" | "debug") => {
      const lines: string[] = [];
      createProxyLogger(level, (line) => lines.push(line)).error(
        "proxy.probe",
        { error: failure(), host: "fake-git" },
      );
      return lines;
    };

    const info = lineAt("info");
    const record = JSON.parse(info[0] ?? "{}");
    expect(record.error).toEqual({
      kind: "TypeError",
      message: "connect refused for Bearer [REDACTED]",
      code: "ECONNREFUSED",
    });
    expect(record.fields).toEqual({ host: "fake-git" });
    expect(info.join("\n")).not.toContain("abc123");

    const debug = JSON.parse(lineAt("debug")[0] ?? "{}");
    expect(debug.error.stack).toContain("TypeError");
    expect(JSON.stringify(debug)).not.toContain("abc123");
  });

  test("masks an Error's kind and code by the log rules", () => {
    const lines: string[] = [];
    createProxyLogger("info", (line) => lines.push(line)).error("proxy.probe", {
      error: Object.assign(new Error("refused"), {
        name: "UpstreamError Bearer abc123",
        code: "E_UPSTREAM Bearer abc123",
      }),
    });

    expect(JSON.parse(lines[0] ?? "{}").error).toMatchObject({
      kind: "UpstreamError Bearer [REDACTED]",
      code: "E_UPSTREAM Bearer [REDACTED]",
    });
    expect(lines.join("\n")).not.toContain("abc123");
  });

  test("a string error stays under fields", () => {
    const lines: string[] = [];
    createProxyLogger("info", (line) => lines.push(line)).warn("proxy.probe", {
      error: "refused",
    });

    const record = JSON.parse(lines[0] ?? "{}");
    expect(record.fields).toEqual({ error: "refused" });
    expect(record).not.toHaveProperty("error");
  });

  test("still leaves out what is below its level", () => {
    const lines: string[] = [];
    const logger = createProxyLogger("warn", (line) => lines.push(line));

    logger.info("Egress allowed", { host: "example.test" });

    expect(lines).toEqual([]);
  });
});
