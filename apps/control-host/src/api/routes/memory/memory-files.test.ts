import { describe, expect, test } from "bun:test";
import {
  type MemoryFileService,
  SessionServiceError,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerMemoryFileRoutes } from "./memory-files.ts";

const createApiApp = recordRouteErrors("routes/memory/memory-files.test.ts");

const AGENT = "019a0000-0000-7000-8000-0000000000b3";
const DOCUMENT = "019a0000-0000-7000-8000-0000000000d3";
const FOLDER = "019a0000-0000-7000-8000-0000000000a3";
const RECEIPT = "019a0000-0000-7000-8000-0000000000e3";
const TEAM = "019a0000-0000-7000-8000-0000000000c3";
const owner = {
  Authorization: bearerFor("019a0000-0000-7000-8000-0000000000f3"),
};
const memory = `/v1/agents/${AGENT}/memory`;
const base = `${memory}/files`;

const UNPLACED = {
  document_id: DOCUMENT,
  path: "tone.md",
  revision: 2,
  name: "Tone",
  description: null,
  secret_lines: [],
  movable: true,
};
const FILE = {
  document_id: DOCUMENT,
  path: "tone.md",
  revision: 2,
  name: "Tone",
  description: null,
  secret_lines: [3],
  first_written_at: "2026-12-01T00:00:00.000Z",
  written_at: "2026-12-02T00:00:00.000Z",
};
const DANA = { id: RECEIPT, name: "Dana" };
const CHANNEL = { slack_team_id: "T1", channel_id: "C1", name: null };
const SHOWN = { document_id: DOCUMENT, revision: 2 };

const unused = async (): Promise<never> => {
  throw new Error("not under test");
};

function app(service: Partial<MemoryFileService>) {
  return createApiApp({
    registerRoutes: (router) =>
      registerMemoryFileRoutes(router, {
        listMemoryFiles: unused,
        getMemoryFile: unused,
        editMemoryFile: unused,
        getMemoryFileChange: unused,
        revertMemoryFile: unused,
        deleteMemoryFileLines: unused,
        listMemoryUnplacedFiles: unused,
        listConversationMemory: unused,
        getMemoryUnplacedFile: unused,
        previewMemoryFiles: unused,
        moveMemoryFiles: unused,
        moveMemoryFilesBack: unused,
        deleteMemoryFiles: unused,
        ...service,
      }),
  });
}

const sending = (method: string, body: unknown) => ({
  method,
  headers: { ...owner, "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

const hearers = {
  people_count: 1,
  people: [DANA],
  gained_count: 1,
  gained: [DANA],
  lost_count: 0,
  lost: [],
};

/** Each write with a body it takes, and what the service answers it with. */
const WRITES = [
  {
    call: "previewMemoryFiles",
    method: "POST",
    path: `${base}/preview`,
    of: [AGENT],
    body: { document_ids: [DOCUMENT] },
    answer: {
      destinations: [
        {
          kind: "team",
          team_id: TEAM,
          team_name: "Support",
          ...hearers,
          notices: [
            { channel: CHANNEL, text: "Moved.", plain: true },
            { channel: CHANNEL, text: null, plain: false },
          ],
        },
        { kind: "channel", channel: CHANNEL, ...hearers, notices: [] },
      ],
      running_sessions: 1,
    },
    bad: [{}, { document_ids: [] }, { document_ids: ["tone.md"] }],
  },
  {
    call: "moveMemoryFiles",
    method: "POST",
    path: `${base}/move`,
    of: [AGENT],
    body: { to: { kind: "team", team_id: TEAM }, files: [SHOWN] },
    answer: {
      files: [{ document_id: DOCUMENT, receipt_id: RECEIPT, refused: null }],
      notices: [{ channel: CHANNEL, told: false }],
    },
    bad: [
      { files: [SHOWN] },
      { to: { kind: "channel", channel_id: "C1" }, files: [SHOWN] },
      { to: { kind: "person", user_id: RECEIPT }, files: [SHOWN] },
      { to: { kind: "team" }, files: [SHOWN] },
      { to: { kind: "everyone" }, files: [] },
      { to: { kind: "everyone" }, files: [{ document_id: DOCUMENT }] },
    ],
  },
  {
    call: "moveMemoryFilesBack",
    method: "POST",
    path: `${base}/move-back`,
    of: [AGENT],
    body: { receipt_ids: [RECEIPT] },
    answer: {
      files: [{ receipt_id: RECEIPT, refused: "changed" }],
      notices: [{ channel: CHANNEL, told: true }],
    },
    bad: [{}, { receipt_ids: [] }],
  },
  {
    call: "deleteMemoryFiles",
    method: "POST",
    path: `${base}/delete`,
    of: [AGENT],
    body: { files: [SHOWN] },
    answer: { files: [{ document_id: DOCUMENT, refused: null }] },
    bad: [{}, { files: [] }, { files: [DOCUMENT] }],
  },
  {
    call: "editMemoryFile",
    method: "PUT",
    path: `${base}/${DOCUMENT}`,
    of: [AGENT, DOCUMENT],
    body: { revision: 2, body: "- short\n" },
    answer: { document_id: DOCUMENT, revision: 3 },
    bad: [{}, { body: "- short\n" }, { revision: 2, body: "" }],
  },
  {
    call: "revertMemoryFile",
    method: "POST",
    path: `${base}/${DOCUMENT}/changes/2/revert`,
    of: [AGENT, DOCUMENT, 2],
    body: { revision: 3 },
    answer: { document_id: DOCUMENT, revision: 4 },
    bad: [{}, { revision: 0 }, { revision: 3, body: "- short\n" }],
  },
  {
    call: "deleteMemoryFileLines",
    method: "POST",
    path: `${base}/${DOCUMENT}/delete-lines`,
    of: [AGENT, DOCUMENT],
    body: { revision: 2, lines: [1] },
    answer: { document_id: DOCUMENT, revision: null },
    bad: [
      {},
      { revision: 2, lines: [] },
      { revision: 2, lines: [0] },
      { lines: [1] },
    ],
  },
] as const;

const READS = [
  {
    call: "listMemoryFiles",
    path: `${base}?q=tone`,
    asked: [AGENT, { q: "tone" }],
    answer: {
      folders: [
        {
          id: FOLDER,
          kind: "channel",
          team: null,
          channel: CHANNEL,
          in_use: null,
          people_count: null,
          people: [],
          files: [FILE],
        },
      ],
      places: [
        { kind: "workspace", channel: null, reads: ["everyone"], writes: null },
      ],
    },
  },
  {
    call: "getMemoryFile",
    path: `${base}/${DOCUMENT}`,
    asked: [AGENT, DOCUMENT],
    answer: {
      ...FILE,
      folder_id: FOLDER,
      body: "- short\n",
      changes: [
        {
          change: "lines_deleted",
          at: FILE.written_at,
          revision: 2,
          by: DANA,
          session: null,
          parts: 1,
          folder: null,
          readable: false,
        },
      ],
    },
  },
  {
    call: "getMemoryFileChange",
    path: `${base}/${DOCUMENT}/changes/2`,
    asked: [AGENT, DOCUMENT, 2],
    answer: {
      document_id: DOCUMENT,
      revision: 3,
      before: "- long\n",
      after: "- short\n",
      current: "- shorter\n",
      before_has_secret: false,
    },
  },
  {
    call: "listMemoryUnplacedFiles",
    path: `${memory}/unplaced`,
    asked: [AGENT],
    answer: { files: [UNPLACED] },
  },
  {
    call: "getMemoryUnplacedFile",
    path: `${memory}/unplaced/${DOCUMENT}`,
    asked: [AGENT, DOCUMENT],
    answer: { ...UNPLACED, body: "- short\n" },
  },
] as const;

const REFUSALS = [
  ["FORBIDDEN", 403],
  ["NOT_FOUND", 404],
  ["BACKEND_UNAVAILABLE", 503],
] as const;

describe("the files of an agent's memory", () => {
  for (const { call, path, asked: handed, answer } of READS) {
    test(`${call} answers what the service reads, and keeps its refusals`, async () => {
      const asked: unknown[] = [];
      const response = await app({
        [call]: async (_caller: unknown, ...args: unknown[]) => {
          asked.push(args);
          return answer;
        },
      }).request(path, { headers: owner });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(answer);
      expect(asked).toEqual([[...handed]]);
      for (const [code, status] of REFUSALS) {
        const refused = await app({
          [call]: async () => {
            throw new SessionServiceError(code, "refused");
          },
        }).request(path, { headers: owner });
        expect(refused.status).toBe(status);
      }
    });
  }

  for (const { call, method, path, of, body, answer, bad } of WRITES) {
    test(`${call} hands the service the body it takes, refuses any other, and keeps the service's refusals`, async () => {
      const asked: unknown[] = [];
      const router = app({
        [call]: async (_caller: unknown, ...args: unknown[]) => {
          const read = args.pop() as () => Promise<unknown>;
          asked.push([...args, await read()]);
          return answer;
        },
      });
      const response = await router.request(path, sending(method, body));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(answer);
      expect(asked).toEqual([[...of, body]]);
      for (const wrong of bad) {
        const refused = await router.request(path, sending(method, wrong));
        expect(refused.status).toBe(400);
      }
      expect(asked).toHaveLength(1);
      // Who may not is refused before the body is read.
      for (const [code, status] of REFUSALS) {
        const refused = await app({
          [call]: async () => {
            throw new SessionServiceError(code, "refused");
          },
        }).request(path, sending(method, {}));
        expect(refused.status).toBe(status);
      }
    });
  }

  test.each([
    ["moveMemoryFiles", "team_changed"],
    ["editMemoryFile", "file_changed"],
    ["revertMemoryFile", "file_changed"],
    ["deleteMemoryFileLines", "file_changed"],
  ] as const)("%s keeps a 409 with why: %s", async (call, reason_code) => {
    const write = WRITES.find((one) => one.call === call);
    if (write === undefined) throw new Error("no such write");
    const response = await app({
      [call]: async () => {
        throw new SessionServiceError("REVISION_CONFLICT", "no", undefined, {
          reason_code,
        });
      },
    }).request(write.path, sending(write.method, write.body));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: { code: "REVISION_CONFLICT", details: { reason_code } },
    });
  });

  describe("revertMemoryFile with a body that cannot be read", () => {
    const broken = async (may: boolean) => {
      const response = await app({
        revertMemoryFile: async (_caller, _agent, document_id, _of, body) => {
          if (!may) throw new SessionServiceError("FORBIDDEN", "refused");
          await body();
          return { document_id, revision: 4 };
        },
      }).request(`${base}/${DOCUMENT}/changes/2/revert`, {
        method: "POST",
        headers: { ...owner, "Content-Type": "application/json" },
        body: '{"revision":',
      });
      return response.status;
    };

    test("is a 403 to whoever may not", async () => {
      expect(await broken(false)).toBe(403);
    });

    test("is a 400 to whoever may", async () => {
      expect(await broken(true)).toBe(400);
    });
  });

  test("a conversation's files are asked for by its name, and refused to whoever is no person", async () => {
    const path = "/v1/workspace/conversation-memory";
    expect((await app({}).request(path, { headers: owner })).status).toBe(400);
    const refused = await app({
      listConversationMemory: async () => {
        throw new SessionServiceError("FORBIDDEN", "refused");
      },
    }).request(`${path}?conversation=${DOCUMENT}`, { headers: owner });
    expect(refused.status).toBe(403);
  });

  test("a search for nothing is a 400", async () => {
    const response = await app({}).request(`${base}?q=`, { headers: owner });
    expect(response.status).toBe(400);
  });

  test("a bad agent or document id is 404 before the service", async () => {
    const bad = (path: string, id: string) => path.replace(id, "not-a-uuid");
    for (const { path } of READS) {
      for (const id of path.includes(DOCUMENT) ? [AGENT, DOCUMENT] : [AGENT]) {
        const response = await app({}).request(bad(path, id), {
          headers: owner,
        });
        expect(response.status).toBe(404);
      }
    }
    for (const { method, path, of, body } of WRITES) {
      for (const id of of.map(String).filter((one) => one.length > 1)) {
        const response = await app({}).request(
          bad(path, id),
          sending(method, body),
        );
        expect(response.status).toBe(404);
      }
    }
  });
});
