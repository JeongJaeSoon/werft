import { describe, expect, test } from "bun:test";
import {
  MEMORY_FOLDER_MAX_FILES,
  MEMORY_HARVEST_TURN_REFUSAL_VALUES,
} from "../domain/memory.ts";
import {
  MEMORY_HARVEST_PATH_MAX_LENGTH,
  type MemoryHarvestRequest,
  type MemoryHarvestResponse,
  memoryFilesRequestSchema,
  memoryFilesResponseSchema,
  memoryHarvestRequestSchema,
  memoryHarvestResponseSchema,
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

describe("nextInputResponseSchema stop_background_for", () => {
  const stop = (extra: Record<string, unknown>) => ({
    input: null,
    lease_expires_at: "2026-11-10T00:00:30.000Z",
    stop_background: true,
    ...extra,
  });

  test.each([
    { stop_background_for: "worker_change" },
    { stopped_by_person: true },
  ])("carries what the stop is for: %p", (what) => {
    expect(nextInputResponseSchema.parse(stop(what))).toEqual(
      stop(what) as never,
    );
  });

  test("a worker still stops for a reason it does not know, and one from before the field for any", () => {
    for (const stop_background_for of ["something_new", 7, null]) {
      const parsed = nextInputResponseSchema.parse(
        stop({ stop_background_for }),
      );
      expect(parsed.stop_background).toBe(true);
      expect(parsed.stop_background_for).toBeUndefined();
    }
    const older = nextInputResponseSchema.omit({
      stop_background_for: true,
      stopped_by_person: true,
    });
    for (const what of [
      { stop_background_for: "worker_change" },
      { stopped_by_person: true },
    ]) {
      expect(older.parse(stop(what))).toEqual(stop({}) as never);
    }
  });
});

describe("nextInputResponseSchema refused_calls", () => {
  test("an outcome this version does not know is dropped, and the refusal it came with stands", () => {
    const input_hash = "a".repeat(64);
    const refused = (outcome?: unknown) =>
      nextInputResponseSchema.parse(
        response({ refused_calls: [{ input_hash, outcome }] }),
      ).input?.refused_calls;
    expect(refused("denied")).toEqual([{ input_hash, outcome: "denied" }]);
    expect(refused("added_later")).toEqual([{ input_hash }]);
    expect(refused()).toEqual([{ input_hash }]);
  });
});

describe("nextInputResponseSchema queued_at", () => {
  test("an answer without the field still parses, as older control hosts send it", () => {
    expect(
      nextInputResponseSchema.parse(response()).input?.queued_at,
    ).toBeUndefined();
  });

  test("carries a timestamp through and refuses anything else", () => {
    const at = "2026-11-09T23:59:00.000Z";
    expect(
      nextInputResponseSchema.parse(response({ queued_at: at })).input
        ?.queued_at,
    ).toBe(at);
    for (const bad of ["", "yesterday", 1_700_000_000_000]) {
      expect(() =>
        nextInputResponseSchema.parse(response({ queued_at: bad })),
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

  test("a harvest names its turn, takes any path and a deletion, and names a file without its body only for being too much", () => {
    const unread = {
      path: "big.md",
      bytes: 70_000,
      body_sha256: "0".repeat(64),
      reason: "size" as const,
    };
    const harvest: MemoryHarvestRequest = {
      ...scope,
      turn_id: "3",
      files: [
        // Read, so that the server refuses it and records that it did.
        { path: "../outside.md", base_revision: null, body: "x" },
        { path: "notes/a.md", base_revision: 2, body: null },
      ],
      unread: [unread],
    };
    expect(memoryHarvestRequestSchema.parse(harvest)).toEqual(harvest);
    const long = "a".repeat(MEMORY_HARVEST_PATH_MAX_LENGTH + 1);
    for (const changed of [
      { turn_id: null },
      { agent_id: "another" },
      { unread: undefined },
      { unread: [{ ...unread, reason: "secret" }] },
      { unread: [{ ...unread, body: "x" }] },
      { files: [{ path: long, base_revision: null, body: "" }] },
      { files: Array(MEMORY_FOLDER_MAX_FILES + 1).fill(harvest.files[0]) },
    ]) {
      expect(
        memoryHarvestRequestSchema.safeParse({ ...harvest, ...changed })
          .success,
        JSON.stringify(changed).slice(0, 60),
      ).toBe(false);
    }
  });

  test("a harvest's answer is one refusal of the whole turn, or each file's outcome", () => {
    for (const refused of MEMORY_HARVEST_TURN_REFUSAL_VALUES) {
      expect(memoryHarvestResponseSchema.parse({ refused })).toEqual({
        refused,
      });
    }
    const files: Extract<MemoryHarvestResponse, { files: unknown }>["files"] = [
      { path: "a.md", outcome: "accepted", revision: 3, body: null },
      { path: "MEMORY.md", outcome: "accepted", revision: 4, body: "- all\n" },
      {
        path: "deploys.md",
        outcome: "accepted",
        revision: 5,
        body: "Theirs.\nMine.\n",
        unmerged: ["Mine."],
      },
      { path: "b.md", outcome: "quarantined", revision: 1 },
      { path: "c.md", outcome: "deleted" },
      { path: "d.md", outcome: "unchanged" },
      { path: "e.md", outcome: "refused", reason: "secret" },
      { path: "g.md", outcome: "refused", reason: "size", merged: true },
      {
        path: "h.md",
        outcome: "refused",
        reason: "size",
        merged: true,
        held: 4,
        current: { revision: 3, body: "Theirs.\n" },
      },
    ];
    expect(memoryHarvestResponseSchema.parse({ files })).toEqual({ files });
    // A field a worker's schema does not name is dropped, not refused: how
    // a worker from before `held` and `current` reads an answer with them.
    expect(
      memoryHarvestResponseSchema.parse({
        files: [{ path: "d.md", outcome: "unchanged", later: 1 }],
      }),
    ).toEqual({ files: [{ path: "d.md", outcome: "unchanged" }] });
    // A file's reason is never the whole turn's, nor the other way round.
    for (const mixed of [
      { refused: "secret" },
      { files: [{ path: "f.md", outcome: "refused", reason: "no_turn" }] },
      {
        files: [
          { path: "g.md", outcome: "refused", reason: "size", merged: false },
        ],
      },
    ]) {
      expect(memoryHarvestResponseSchema.safeParse(mixed).success).toBe(false);
    }
    expect(WORKER_PROTOCOL_ROUTES["/memory-harvest"]).toEqual({
      request: memoryHarvestRequestSchema,
      response: memoryHarvestResponseSchema,
    });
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
