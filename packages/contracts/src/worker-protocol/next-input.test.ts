import { describe, expect, test } from "bun:test";
import {
  memoryFilesRequestSchema,
  memoryFilesResponseSchema,
  nextInputResponseSchema,
  WORKER_PROTOCOL_ROUTES,
  workerCapabilitiesSchema,
} from "./index.ts";

const input = {
  turn_id: "1",
  input_id: "7",
  message: "go",
  delivery_started_at: "2026-11-10T00:00:00.000Z",
};
const response = (extra: Record<string, unknown> = {}) => ({
  input: { ...input, ...extra },
  lease_expires_at: "2026-11-10T00:00:30.000Z",
});

describe("nextInputResponseSchema trace_context", () => {
  test("an answer without the field still parses, as older control hosts send it", () => {
    const parsed = nextInputResponseSchema.parse(response());
    expect(parsed.input?.trace_context).toBeUndefined();
  });

  test("carries a version 00 traceparent through", () => {
    const traceparent =
      "00-49195af5635b4ac7af24c52c73de7491-b7ad6b7169203331-01";
    expect(
      nextInputResponseSchema.parse(response({ trace_context: traceparent }))
        .input?.trace_context,
    ).toBe(traceparent);
  });

  test("refuses text that is not a traceparent", () => {
    for (const bad of ["", "not-a-traceparent", "00-ABC-def-01"]) {
      expect(() =>
        nextInputResponseSchema.parse(response({ trace_context: bad })),
      ).toThrow();
    }
  });
});

describe("nextInputResponseSchema memory_access", () => {
  test("an answer without the field still parses, as older control hosts send it", () => {
    expect(
      nextInputResponseSchema.parse(response()).input?.memory_access,
    ).toBeUndefined();
  });

  test("carries each of the three levels through, and no other word", () => {
    for (const access of ["off", "read_only", "read_write"]) {
      expect(
        nextInputResponseSchema.parse(response({ memory_access: access })).input
          ?.memory_access,
      ).toBe(access as "off");
    }
    expect(() =>
      nextInputResponseSchema.parse(response({ memory_access: "write" })),
    ).toThrow();
  });
});

describe("the memory folder on the wire", () => {
  const scope = {
    session_id: "11111111-1111-4111-8111-111111111111",
    turn_id: null,
    attempt_id: "att_1",
    lease_epoch: 1,
    execution_generation: 1,
    auth_revision: 0,
  };
  const file = {
    path: "notes/a.md",
    revision: 1,
    body_sha256: "0".repeat(64),
    body: "a\n",
  };

  test("the request is the attempt's scope and nothing else", () => {
    expect(memoryFilesRequestSchema.parse(scope)).toEqual(scope);
    expect(() =>
      memoryFilesRequestSchema.parse({ ...scope, agent_id: "another" }),
    ).toThrow();
  });

  test("a file's path stays inside the folder, whoever sends it", () => {
    expect(memoryFilesResponseSchema.parse({ files: [file] }).files).toEqual([
      file,
    ]);
    for (const path of ["../a.md", "/etc/a.md", "a/b/c/d.md", "a.txt", ""]) {
      expect(() =>
        memoryFilesResponseSchema.parse({ files: [{ ...file, path }] }),
      ).toThrow();
    }
  });

  test("a worker announces it and a claim names it only as true", () => {
    expect(workerCapabilitiesSchema.parse({ agent_memory: true })).toEqual({
      agent_memory: true,
    });
    expect(() =>
      workerCapabilitiesSchema.parse({ agent_memory: false }),
    ).toThrow();
    expect(WORKER_PROTOCOL_ROUTES["/memory-files"].request).toBe(
      memoryFilesRequestSchema,
    );
  });
});
