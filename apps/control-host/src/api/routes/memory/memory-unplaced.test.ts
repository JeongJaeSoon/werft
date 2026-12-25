import { describe, expect, test } from "bun:test";
import {
  type MemoryUnplacedService,
  SessionServiceError,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerMemoryUnplacedRoutes } from "./memory-unplaced.ts";

const createApiApp = recordRouteErrors("routes/memory/memory-unplaced.test.ts");

const AGENT = "019a0000-0000-7000-8000-0000000000b3";
const DOCUMENT = "019a0000-0000-7000-8000-0000000000d3";
const RECEIPT = "019a0000-0000-7000-8000-0000000000e3";
const TEAM = "019a0000-0000-7000-8000-0000000000c3";
const owner = {
  Authorization: bearerFor("019a0000-0000-7000-8000-0000000000f3"),
};
const base = `/v1/agents/${AGENT}/memory/unplaced`;

const FILE = {
  document_id: DOCUMENT,
  path: "tone.md",
  revision: 2,
  name: "Tone",
  description: null,
  movable: true,
};
const SHOWN = { document_id: DOCUMENT, revision: 2 };

const unused = async (): Promise<never> => {
  throw new Error("not under test");
};

function app(service: Partial<MemoryUnplacedService>) {
  return createApiApp({
    registerRoutes: (router) =>
      registerMemoryUnplacedRoutes(router, {
        listMemoryUnplacedFiles: unused,
        getMemoryUnplacedFile: unused,
        previewMemoryUnplacedFiles: unused,
        moveMemoryUnplacedFiles: unused,
        moveMemoryFilesBack: unused,
        deleteMemoryUnplacedFiles: unused,
        ...service,
      }),
  });
}

const post = (body: unknown) => ({
  method: "POST",
  headers: { ...owner, "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

/** Each write with a body it takes, and what the service answers it with. */
const WRITES = [
  {
    call: "previewMemoryUnplacedFiles",
    path: `${base}/preview`,
    body: { document_ids: [DOCUMENT] },
    answer: {
      destinations: [
        {
          kind: "team",
          team_id: TEAM,
          team_name: "Support",
          people_count: 1,
          people: [{ id: RECEIPT, name: "Dana" }],
        },
      ],
      running_sessions: 1,
    },
    bad: [{}, { document_ids: [] }, { document_ids: ["tone.md"] }],
  },
  {
    call: "moveMemoryUnplacedFiles",
    path: `${base}/move`,
    body: { to: { kind: "team", team_id: TEAM }, files: [SHOWN] },
    answer: {
      files: [{ document_id: DOCUMENT, receipt_id: RECEIPT, refused: null }],
    },
    bad: [
      { files: [SHOWN] },
      { to: { kind: "channel", channel_id: "C1" }, files: [SHOWN] },
      { to: { kind: "team" }, files: [SHOWN] },
      { to: { kind: "everyone" }, files: [] },
      { to: { kind: "everyone" }, files: [{ document_id: DOCUMENT }] },
    ],
  },
  {
    call: "moveMemoryFilesBack",
    path: `${base}/move-back`,
    body: { receipt_ids: [RECEIPT] },
    answer: { files: [{ receipt_id: RECEIPT, refused: "changed" }] },
    bad: [{}, { receipt_ids: [] }],
  },
  {
    call: "deleteMemoryUnplacedFiles",
    path: `${base}/delete`,
    body: { files: [SHOWN] },
    answer: { files: [{ document_id: DOCUMENT, refused: null }] },
    bad: [{}, { files: [] }, { files: [DOCUMENT] }],
  },
] as const;

const READS = [
  {
    call: "listMemoryUnplacedFiles",
    path: base,
    answer: { files: [FILE] },
  },
  {
    call: "getMemoryUnplacedFile",
    path: `${base}/${DOCUMENT}`,
    answer: { ...FILE, body: "- short\n" },
  },
] as const;

const REFUSALS = [
  ["FORBIDDEN", 403],
  ["NOT_FOUND", 404],
  ["BACKEND_UNAVAILABLE", 503],
] as const;

describe("the memory files that are in no folder", () => {
  for (const { call, path, answer } of READS) {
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
      expect(asked).toEqual([
        call === "getMemoryUnplacedFile" ? [AGENT, DOCUMENT] : [AGENT],
      ]);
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

  for (const { call, path, body, answer, bad } of WRITES) {
    test(`${call} hands the service the body it takes, refuses any other, and keeps the service's refusals`, async () => {
      const asked: unknown[] = [];
      const router = app({
        [call]: async (
          _caller: unknown,
          agentId: string,
          read: () => Promise<unknown>,
        ) => {
          asked.push([agentId, await read()]);
          return answer;
        },
      });
      const response = await router.request(path, post(body));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(answer);
      expect(asked).toEqual([[AGENT, body]]);
      for (const wrong of bad) {
        expect((await router.request(path, post(wrong))).status).toBe(400);
      }
      expect(asked).toHaveLength(1);
      // Who may not is refused before the body is read.
      for (const [code, status] of REFUSALS) {
        const refused = await app({
          [call]: async () => {
            throw new SessionServiceError(code, "refused");
          },
        }).request(path, post({}));
        expect(refused.status).toBe(status);
      }
    });
  }

  test("a move to a team that manages the agent no more is a 409", async () => {
    const response = await app({
      moveMemoryUnplacedFiles: async () => {
        throw new SessionServiceError("REVISION_CONFLICT", "no", undefined, {
          reason_code: "team_changed",
        });
      },
    }).request(`${base}/move`, post(WRITES[1].body));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: {
        code: "REVISION_CONFLICT",
        details: { reason_code: "team_changed" },
      },
    });
  });

  test("a bad agent or document id is 404 before the service", async () => {
    const other = "/v1/agents/not-a-uuid/memory/unplaced";
    for (const path of [other, `${base}/not-a-uuid`]) {
      expect((await app({}).request(path, { headers: owner })).status).toBe(
        404,
      );
    }
    for (const { path, body } of WRITES) {
      const response = await app({}).request(
        path.replace(base, other),
        post(body),
      );
      expect(response.status).toBe(404);
    }
  });
});
