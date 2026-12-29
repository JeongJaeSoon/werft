import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  apiErrorResponseSchema,
  type ListSessionCheckpointsQuery,
  listSessionCheckpointsResponseSchema,
  listSessionOutputsResponseSchema,
  type SessionCheckpoint,
  type SessionDetail,
} from "@werft-ai/contracts";
import {
  type CompanyMasking,
  createCompanyFileCheck,
  createSessionOutputService,
  type SessionOutputBodyResult,
  type SessionOutputsResult,
  SessionServiceError,
} from "@werft-ai/platform";
import type { CheckpointOutput } from "@werft-ai/runtime-core";
import { companyRules } from "@werft-ai/testkit/company-rules";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import {
  attachmentDisposition,
  registerSessionOutputRoutes,
} from "./outputs.ts";

const createApiApp = recordRouteErrors("routes/sessions/outputs.test.ts");

const SESSION = "0b3f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
const NO_CHECKPOINT = "1b3f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
const DAMAGED = "2b3f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
const UNKNOWN = "3b3f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
const REPORT = new TextEncoder().encode("# 보고서\n");
const outputs: CheckpointOutput[] = [
  {
    path: "out/report.md",
    bytes: REPORT.byteLength,
    sha256: sha256(REPORT),
    key: `sessions/${SESSION}/checkpoints/0000000002/a/p/outputs/${sha256(REPORT)}`,
    version: "v1",
    lines: 1,
  },
  { path: "out/video.mp4", bytes: 70_000_000, omitted: "too_large" },
  // Binary, or counted by no worker: the manifest has no line count.
  {
    path: "out/chart.png",
    bytes: 2,
    sha256: "c".repeat(64),
    key: `sessions/${SESSION}/checkpoints/0000000002/a/p/outputs/${"c".repeat(64)}`,
  },
];
const opened: string[] = [];
const CHECKPOINT: SessionCheckpoint = {
  revision: 0,
  parent_revision: null,
  turn_id: "1",
  attempt_id: "att_01",
  committed_at: "2026-10-11T08:20:00.000Z",
  model: null,
  current: true,
  retired: false,
  collected: false,
  changes: null,
};

const app = createApiApp({
  registerRoutes: (router) =>
    registerSessionOutputRoutes(
      router,
      createSessionOutputService({
        checkFile: createCompanyFileCheck({
          rulesOf: async () => rules,
          pdfText: async () => null,
        }),
        rulesOf: async () => rules,
        sessions: {
          async getSession(_actor, id) {
            if (id === UNKNOWN) {
              throw new SessionServiceError("NOT_FOUND", "Resource not found");
            }
            return { id } as SessionDetail;
          },
        },
        source: {
          async readOutputs(id): Promise<SessionOutputsResult> {
            if (id === NO_CHECKPOINT) return { status: "none" };
            if (id === DAMAGED) {
              return { status: "unavailable", reason: "manifest damaged" };
            }
            return { status: "ready", revision: 2, outputs };
          },
          async openOutput(id, path): Promise<SessionOutputBodyResult> {
            opened.push(path);
            if (id === DAMAGED) {
              return { status: "unavailable", reason: "object gone" };
            }
            const output = outputs.find(
              (candidate) =>
                candidate.path === path && !("omitted" in candidate),
            );
            if (id === NO_CHECKPOINT || output === undefined) {
              return { status: "missing" };
            }
            return {
              status: "ready",
              output: output as Extract<CheckpointOutput, { key: string }>,
              body: (async function* () {
                try {
                  for (let at = 0; at < content.byteLength; at += 4) {
                    const part = content.subarray(at, at + 4);
                    given += part.byteLength;
                    yield part;
                  }
                } finally {
                  closed += 1;
                }
              })(),
            };
          },
          async listCheckpoints(id, query) {
            asked.push({ id, query });
            if (id === NO_CHECKPOINT) return null;
            return {
              session_id: id,
              current_revision: 0,
              items: [CHECKPOINT],
              next_cursor: null,
            };
          },
        },
      }),
    ),
});
const asked: Array<{ id: string; query: ListSessionCheckpointsQuery }> = [];
let rules: Awaited<ReturnType<CompanyMasking["rulesOf"]>> = null;
/** What a file holds, how much of it was read, and how often it was let go. */
let content: Uint8Array = REPORT;
let given = 0;
let closed = 0;

const headers = { Authorization: bearerFor("owner-a") };

async function errorCode(response: Response): Promise<string> {
  return apiErrorResponseSchema.parse(await response.json()).error.code;
}

describe("GET /v1/sessions/{id}/outputs", () => {
  test("lists stored and omitted outputs of the latest checkpoint, a counted text file with its lines and any other with none", async () => {
    const response = await app.request(`/v1/sessions/${SESSION}/outputs`, {
      headers,
    });
    expect(response.status).toBe(200);
    expect(
      listSessionOutputsResponseSchema.parse(await response.json()),
    ).toEqual({
      session_id: SESSION,
      checkpoint_revision: 2,
      items: [
        {
          path: "out/report.md",
          bytes: REPORT.byteLength,
          sha256: sha256(REPORT),
          omitted: null,
          lines: 1,
        },
        {
          path: "out/video.mp4",
          bytes: 70_000_000,
          sha256: null,
          omitted: "too_large",
          lines: null,
        },
        {
          path: "out/chart.png",
          bytes: 2,
          sha256: "c".repeat(64),
          omitted: null,
          lines: null,
        },
      ],
      withheld: null,
    });
  });

  test("a session without a committed checkpoint lists nothing", async () => {
    const response = await app.request(
      `/v1/sessions/${NO_CHECKPOINT}/outputs`,
      { headers },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      session_id: NO_CHECKPOINT,
      checkpoint_revision: null,
      items: [],
      withheld: null,
    });
  });

  test("an unknown or malformed session is 404", async () => {
    for (const id of [UNKNOWN, "not-a-uuid"]) {
      const response = await app.request(`/v1/sessions/${id}/outputs`, {
        headers,
      });
      expect(response.status, id).toBe(404);
      expect(await errorCode(response)).toBe("NOT_FOUND");
    }
  });

  test("an unreadable checkpoint is 409 CHECKPOINT_UNAVAILABLE", async () => {
    const response = await app.request(`/v1/sessions/${DAMAGED}/outputs`, {
      headers,
    });
    expect(response.status).toBe(409);
    expect(await errorCode(response)).toBe("CHECKPOINT_UNAVAILABLE");
  });
});

describe("GET /v1/sessions/{id}/outputs/{path}", () => {
  test("streams the file as an attachment the browser will not sniff", async () => {
    const response = await app.request(
      `/v1/sessions/${SESSION}/outputs/${encodeURIComponent("out/report.md")}`,
      { headers },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe(
      "application/octet-stream",
    );
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("Content-Disposition")).toBe(
      `attachment; filename="report.md"; filename*=UTF-8''report.md`,
    );
    expect(response.headers.get("Content-Length")).toBe(
      String(REPORT.byteLength),
    );
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    const body = new Uint8Array(await response.arrayBuffer());
    expect(sha256(body)).toBe(sha256(REPORT));
  });

  describe("where the workspace has masking rules", () => {
    const open = (path = "out/report.md") =>
      app.request(
        `/v1/sessions/${SESSION}/outputs/${encodeURIComponent(path)}`,
        { headers },
      );
    const word = { name: "말", regex: /보고서/g };
    const report = outputs[0] as { bytes: number };
    const size = report.bytes;
    const refusal = async (response: Response) => {
      expect(response.status).toBe(403);
      const { error } = apiErrorResponseSchema.parse(await response.json());
      expect(error.code).toBe("FORBIDDEN");
      return error;
    };
    beforeEach(() => {
      given = 0;
      closed = 0;
    });
    afterEach(() => {
      rules = null;
      content = REPORT;
      report.bytes = size;
    });

    test("a file with what one keeps from a push is 403 and names the rule", async () => {
      rules = companyRules(word);
      const error = await refusal(await open());
      expect(error.details).toEqual({
        reason_code: "file_secret",
        rules: ["말"],
      });
      expect(error.message).toContain("말");
      expect(closed).toBe(1);
    });

    test("one the rules could not check is 403 and says how to have it checked", async () => {
      rules = {
        names: new Set(),
        find: () => Promise.reject(new Error("late")),
      };
      const error = await refusal(await open());
      expect(error.details).toEqual({ reason_code: "file_unchecked" });
      expect(error.message).toContain("CSV");
    });

    test("one too large to check is 403 once its start is read, and no more of it", async () => {
      rules = companyRules(word);
      content = new Uint8Array(1024 * 1024).fill(0x61);
      report.bytes = 65 * 1024 * 1024;
      const error = await refusal(await open());
      expect(error.details).toEqual({ reason_code: "file_too_large" });
      expect(error.message).toContain("CSV");
      expect(given).toBeLessThan(8 * 1024);
      expect(closed).toBe(1);
    });

    test("a picture of any size goes out whole", async () => {
      rules = companyRules(word);
      content = new Uint8Array(20 * 1024);
      crypto.getRandomValues(content);
      content.set(Buffer.from("\x89PNG\r\n\x1a\n\0", "latin1"));
      report.bytes = 65 * 1024 * 1024;
      const response = await open();
      expect(response.status).toBe(200);
      const body = new Uint8Array(await response.arrayBuffer());
      expect(sha256(body)).toBe(sha256(content));
      expect(closed).toBe(1);
    });

    test("a file the rules let through is given byte for byte", async () => {
      rules = companyRules({ name: "없음", regex: /없는 말/g });
      const response = await open();
      expect(response.status).toBe(200);
      const body = new Uint8Array(await response.arrayBuffer());
      expect(sha256(body)).toBe(sha256(REPORT));
    });

    test("the list and the checkpoints have what one finds in a name hidden, and say the file is held", async () => {
      rules = companyRules({ name: "말", regex: /report|chart/g });
      const listed = listSessionOutputsResponseSchema.parse(
        await (
          await app.request(`/v1/sessions/${SESSION}/outputs`, { headers })
        ).json(),
      );
      expect(listed.items.map(({ path, held }) => [path, held])).toEqual([
        ["out/[Hidden value: 말].md", "secret"],
        ["out/video.mp4", undefined],
        ["out/[Hidden value: 말].png", "secret"],
      ]);
      expect((await open()).status).toBe(403);

      const change = {
        additions: 1,
        deletions: 0,
        binary: false,
        untracked: false,
      };
      CHECKPOINT.changes = {
        files_changed: 2,
        additions: 2,
        deletions: 0,
        more_files: 0,
        files: [
          { ...change, path: "a/new.md", previous_path: "a/report.md" },
          { ...change, path: "b/chart.md", previous_path: null },
        ],
      };
      try {
        const page = listSessionCheckpointsResponseSchema.parse(
          await (
            await app.request(`/v1/sessions/${SESSION}/checkpoints`, {
              headers,
            })
          ).json(),
        );
        expect(
          page.items[0]?.changes?.files.map((file) => [
            file.path,
            file.previous_path,
          ]),
        ).toEqual([
          ["a/new.md", "a/[Hidden value: 말].md"],
          ["b/[Hidden value: 말].md", null],
        ]);
      } finally {
        CHECKPOINT.changes = null;
      }
    });
  });

  test.each([
    ["an omitted file", "out/video.mp4"],
    ["a path the list does not name", "out/other.md"],
    ["a climbing path", "out/../../etc/passwd"],
  ])("%s is 404", async (_, path) => {
    const response = await app.request(
      `/v1/sessions/${SESSION}/outputs/${encodeURIComponent(path)}`,
      { headers },
    );
    expect(response.status).toBe(404);
    expect(await errorCode(response)).toBe("NOT_FOUND");
    // Matched against the manifest as given, never turned into a key.
    expect(opened.at(-1)).toBe(path);
  });

  test("a path sent unencoded across segments is not a route", async () => {
    const response = await app.request(
      `/v1/sessions/${SESSION}/outputs/out/report.md`,
      { headers },
    );
    expect(response.status).toBe(404);
  });

  test("an unknown session and one without a checkpoint are 404", async () => {
    for (const id of [UNKNOWN, NO_CHECKPOINT]) {
      const response = await app.request(
        `/v1/sessions/${id}/outputs/out%2Freport.md`,
        { headers },
      );
      expect(response.status, id).toBe(404);
      expect(await errorCode(response)).toBe("NOT_FOUND");
    }
  });

  test("an unreadable object is 409 CHECKPOINT_UNAVAILABLE", async () => {
    const response = await app.request(
      `/v1/sessions/${DAMAGED}/outputs/out%2Freport.md`,
      { headers },
    );
    expect(response.status).toBe(409);
    expect(await errorCode(response)).toBe("CHECKPOINT_UNAVAILABLE");
  });
});

describe("GET /v1/sessions/{id}/checkpoints", () => {
  test("lists the page the source reads, a page of 20 unless asked", async () => {
    const response = await app.request(`/v1/sessions/${SESSION}/checkpoints`, {
      headers,
    });
    expect(response.status).toBe(200);
    expect(
      listSessionCheckpointsResponseSchema.parse(await response.json()),
    ).toEqual({
      session_id: SESSION,
      current_revision: 0,
      items: [CHECKPOINT],
      next_cursor: null,
    });
    expect(asked.at(-1)).toEqual({ id: SESSION, query: { limit: 20 } });
  });

  test("passes the cursor and limit on", async () => {
    const response = await app.request(
      `/v1/sessions/${SESSION}/checkpoints?cursor=abc&limit=50`,
      { headers },
    );
    expect(response.status).toBe(200);
    expect(asked.at(-1)).toEqual({
      id: SESSION,
      query: { cursor: "abc", limit: 50 },
    });
  });

  test("a session the caller may not read is 404 before the source is asked", async () => {
    const before = asked.length;
    for (const id of [UNKNOWN, "not-a-uuid"]) {
      const response = await app.request(`/v1/sessions/${id}/checkpoints`, {
        headers,
      });
      expect(response.status, id).toBe(404);
      expect(await errorCode(response)).toBe("NOT_FOUND");
    }
    expect(asked.length).toBe(before);
  });

  test("a session gone between the read and the list is 404", async () => {
    const response = await app.request(
      `/v1/sessions/${NO_CHECKPOINT}/checkpoints`,
      { headers },
    );
    expect(response.status).toBe(404);
    expect(await errorCode(response)).toBe("NOT_FOUND");
  });

  test.each(["0", "51", "x"])("limit=%s is 400", async (limit) => {
    const response = await app.request(
      `/v1/sessions/${SESSION}/checkpoints?limit=${limit}`,
      { headers },
    );
    expect(response.status).toBe(400);
  });
});

describe("attachmentDisposition", () => {
  test.each([
    [
      "out/보고서 (최종).md",
      `attachment; filename="________.md"; filename*=UTF-8''%EB%B3%B4%EA%B3%A0%EC%84%9C%20%28%EC%B5%9C%EC%A2%85%29.md`,
    ],
    [
      'out/a"b\r\nSet-Cookie: x.txt',
      `attachment; filename="a_b__Set-Cookie__x.txt"; filename*=UTF-8''a%22b%0D%0ASet-Cookie%3A%20x.txt`,
    ],
    [
      "out/sub/it's.csv",
      `attachment; filename="it_s.csv"; filename*=UTF-8''it%27s.csv`,
    ],
    [
      "out/\uD800.bin",
      `attachment; filename="_.bin"; filename*=UTF-8''%EF%BF%BD.bin`,
    ],
  ])("names %j safely", (path, expected) => {
    expect(attachmentDisposition(path)).toBe(expected);
  });
});

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
