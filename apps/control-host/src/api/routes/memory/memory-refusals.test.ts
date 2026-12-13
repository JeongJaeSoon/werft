import { describe, expect, test } from "bun:test";
import {
  listMemoryHarvestRefusalsResponseSchema,
  listMemoryHeldRevisionsResponseSchema,
  memoryHeldRevisionResponseSchema,
} from "@werft-ai/contracts";
import {
  InvalidCursorError,
  type MemoryRefusalListService,
  SessionServiceError,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerMemoryRefusalRoutes } from "./memory-refusals.ts";

const createApiApp = recordRouteErrors("routes/memory/memory-refusals.test.ts");

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f2";
const AGENT = "019a0000-0000-7000-8000-0000000000b2";
const DOCUMENT = "019a0000-0000-7000-8000-0000000000d2";
const SESSION = "019a0000-0000-7000-8000-0000000000e2";
const owner = { Authorization: bearerFor(WORKSPACE) };
const path = `/v1/agents/${AGENT}/memory/refusals`;
const heldPath = `/v1/agents/${AGENT}/memory/held`;
const indexPath = `/v1/agents/${AGENT}/memory/index`;

const PAGE = listMemoryHarvestRefusalsResponseSchema.parse({
  items: [
    {
      path: "(turn)",
      reason: "memory_not_mounted",
      cause: null,
      first_at: "2026-12-03T00:00:00.000Z",
      last_at: "2026-12-03T00:00:00.000Z",
    },
  ],
  next_cursor: "eyJ4IjoxfQ",
});

const HELD_ITEM = {
  document_id: DOCUMENT,
  path: "plan.md",
  revision: 2,
  cause: "held_apart",
  session_id: SESSION,
  turn_id: 3,
  created_at: "2026-12-03T00:00:00.000Z",
};
const HELD_PAGE = listMemoryHeldRevisionsResponseSchema.parse({
  items: [HELD_ITEM],
  next_cursor: null,
});
const HELD = memoryHeldRevisionResponseSchema.parse({
  ...HELD_ITEM,
  body: "# Plan\n- mine\n",
});

type Service = Pick<
  MemoryRefusalListService,
  | "listMemoryHarvestRefusals"
  | "listMemoryHeldRevisions"
  | "getMemoryHeldRevision"
  | "getMemoryIndex"
  | "eraseMemoryRevision"
>;
type List = Service["listMemoryHarvestRefusals"];

const unused = async (): Promise<never> => {
  throw new Error("not under test");
};

function app(service: Partial<Service>) {
  return createApiApp({
    registerRoutes: (router) =>
      registerMemoryRefusalRoutes(router, {
        listMemoryHarvestRefusals: unused,
        listMemoryHeldRevisions: unused,
        getMemoryHeldRevision: unused,
        getMemoryIndex: unused,
        eraseMemoryRevision: unused,
        ...service,
      }),
  });
}

const refusedAs =
  (
    code:
      | "FORBIDDEN"
      | "NOT_FOUND"
      | "BACKEND_UNAVAILABLE"
      | "MEMORY_REVISION_CURRENT",
  ) =>
  async (): Promise<never> => {
    throw new SessionServiceError(code, "refused");
  };

describe("GET /v1/agents/{id}/memory/refusals", () => {
  test("answers the service's page for the agent and query given", async () => {
    const asked: Parameters<List>[] = [];
    const response = await app({
      listMemoryHarvestRefusals: async (...args) => {
        asked.push(args);
        return PAGE;
      },
    }).request(`${path}?limit=2&cursor=abc`, { headers: owner });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      items: [
        {
          path: "(turn)",
          reason: "memory_not_mounted",
          cause: null,
          first_at: "2026-12-03T00:00:00.000Z",
          last_at: "2026-12-03T00:00:00.000Z",
        },
      ],
      next_cursor: "eyJ4IjoxfQ",
    });
    expect(asked.map(([, agentId, query]) => [agentId, query])).toEqual([
      [AGENT, { limit: 2, cursor: "abc" }],
    ]);
  });

  test("defaults to 50 a page", async () => {
    const asked: Parameters<List>[2][] = [];
    await app({
      listMemoryHarvestRefusals: async (_caller, _agent, query) => {
        asked.push(query);
        return { items: [], next_cursor: null };
      },
    }).request(path, { headers: owner });
    expect(asked).toEqual([{ limit: 50 }]);
  });

  test("refuses a bad limit or agent id before the service", async () => {
    let called = false;
    const list: List = async () => {
      called = true;
      return PAGE;
    };
    for (const url of [`${path}?limit=101`, `${path}?limit=0`]) {
      const response = await app({ listMemoryHarvestRefusals: list }).request(
        url,
        { headers: owner },
      );
      expect(response.status).toBe(400);
    }
    const response = await app({ listMemoryHarvestRefusals: list }).request(
      "/v1/agents/not-a-uuid/memory/refusals",
      { headers: owner },
    );
    expect(response.status).toBe(404);
    expect(called).toBe(false);
  });

  test("keeps the service's refusals: cursor, permission, missing agent, store down", async () => {
    const cursor = await app({
      listMemoryHarvestRefusals: async () => {
        throw new InvalidCursorError();
      },
    }).request(`${path}?cursor=forged`, { headers: owner });
    expect(cursor.status).toBe(400);
    for (const [code, status] of [
      ["FORBIDDEN", 403],
      ["NOT_FOUND", 404],
      ["BACKEND_UNAVAILABLE", 503],
    ] as const) {
      const response = await app({
        listMemoryHarvestRefusals: refusedAs(code),
      }).request(path, { headers: owner });
      expect(response.status).toBe(status);
    }
  });
});

describe("GET /v1/agents/{id}/memory/held", () => {
  test("answers the service's page for the agent and query given, 50 a page by default", async () => {
    const asked: unknown[] = [];
    const held = app({
      listMemoryHeldRevisions: async (_caller, agentId, query) => {
        asked.push([agentId, query]);
        return HELD_PAGE;
      },
    });
    const response = await held.request(`${heldPath}?limit=2&cursor=abc`, {
      headers: owner,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      items: [
        {
          document_id: DOCUMENT,
          path: "plan.md",
          revision: 2,
          cause: "held_apart",
          session_id: SESSION,
          turn_id: 3,
          created_at: "2026-12-03T00:00:00.000Z",
        },
      ],
      next_cursor: null,
    });
    await held.request(heldPath, { headers: owner });
    expect(asked).toEqual([
      [AGENT, { limit: 2, cursor: "abc" }],
      [AGENT, { limit: 50 }],
    ]);
  });

  test("refuses a bad limit before the service, and keeps the service's refusals", async () => {
    const limit = await app({
      listMemoryHeldRevisions: async () => HELD_PAGE,
    }).request(`${heldPath}?limit=101`, { headers: owner });
    expect(limit.status).toBe(400);
    const cursor = await app({
      listMemoryHeldRevisions: async () => {
        throw new InvalidCursorError();
      },
    }).request(`${heldPath}?cursor=forged`, { headers: owner });
    expect(cursor.status).toBe(400);
    for (const [code, status] of [
      ["FORBIDDEN", 403],
      ["NOT_FOUND", 404],
      ["BACKEND_UNAVAILABLE", 503],
    ] as const) {
      const response = await app({
        listMemoryHeldRevisions: refusedAs(code),
      }).request(heldPath, { headers: owner });
      expect(response.status).toBe(status);
    }
  });
});

describe("GET /v1/agents/{id}/memory/held/{document_id}/{revision}", () => {
  test("answers the one revision the service reads, with its body", async () => {
    const asked: unknown[] = [];
    const response = await app({
      getMemoryHeldRevision: async (_caller, agentId, documentId, revision) => {
        asked.push([agentId, documentId, revision]);
        return HELD;
      },
    }).request(`${heldPath}/${DOCUMENT}/2`, { headers: owner });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      document_id: DOCUMENT,
      path: "plan.md",
      revision: 2,
      cause: "held_apart",
      session_id: SESSION,
      turn_id: 3,
      created_at: "2026-12-03T00:00:00.000Z",
      body: "# Plan\n- mine\n",
    });
    expect(asked).toEqual([[AGENT, DOCUMENT, 2]]);
  });

  test("names no revision for a bad document id or revision, before the service", async () => {
    let called = false;
    const get = app({
      getMemoryHeldRevision: async () => {
        called = true;
        return HELD;
      },
    });
    for (const url of [
      `${heldPath}/not-a-uuid/2`,
      `${heldPath}/${DOCUMENT}/0`,
      `${heldPath}/${DOCUMENT}/2147483648`,
      `${heldPath}/${DOCUMENT}/two`,
    ]) {
      expect((await get.request(url, { headers: owner })).status).toBe(404);
    }
    expect(called).toBe(false);
  });

  test("keeps the service's refusals: permission, no such revision, store down", async () => {
    for (const [code, status] of [
      ["FORBIDDEN", 403],
      ["NOT_FOUND", 404],
      ["BACKEND_UNAVAILABLE", 503],
    ] as const) {
      const response = await app({
        getMemoryHeldRevision: refusedAs(code),
      }).request(`${heldPath}/${DOCUMENT}/2`, { headers: owner });
      expect(response.status).toBe(status);
    }
  });
});

describe("POST /v1/agents/{id}/memory/revisions/{document_id}/{revision}/erase", () => {
  const erasePath = (document: string, revision: string | number) =>
    `/v1/agents/${AGENT}/memory/revisions/${document}/${revision}/erase`;
  const ERASED = {
    document_id: DOCUMENT,
    revision: 2,
    erased_at: "2026-12-05T00:00:00.000Z",
    erased_by: { id: "019a0000-0000-7000-8000-0000000000a2", name: "Dana" },
  };

  test("answers the erasure the service made of the revision named", async () => {
    const asked: unknown[] = [];
    const response = await app({
      eraseMemoryRevision: async (_caller, agentId, documentId, revision) => {
        asked.push([agentId, documentId, revision]);
        return ERASED;
      },
    }).request(erasePath(DOCUMENT, 2), { method: "POST", headers: owner });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(ERASED);
    expect(asked).toEqual([[AGENT, DOCUMENT, 2]]);
  });

  test("names no revision for a bad document id or revision, before the service", async () => {
    let called = false;
    const post = app({
      eraseMemoryRevision: async () => {
        called = true;
        return ERASED;
      },
    });
    for (const url of [
      erasePath("not-a-uuid", 2),
      erasePath(DOCUMENT, 0),
      erasePath(DOCUMENT, 2147483648),
      erasePath(DOCUMENT, "two"),
    ]) {
      const response = await post.request(url, {
        method: "POST",
        headers: owner,
      });
      expect(response.status).toBe(404);
    }
    expect(called).toBe(false);
  });

  test("keeps the service's refusals: permission, no such revision, the current revision, store down", async () => {
    for (const [code, status] of [
      ["FORBIDDEN", 403],
      ["NOT_FOUND", 404],
      ["MEMORY_REVISION_CURRENT", 409],
      ["BACKEND_UNAVAILABLE", 503],
    ] as const) {
      const response = await app({
        eraseMemoryRevision: refusedAs(code),
      }).request(erasePath(DOCUMENT, 2), { method: "POST", headers: owner });
      expect(response.status).toBe(status);
      expect(
        ((await response.json()) as { error: { code: string } }).error.code,
      ).toBe(code);
    }
  });
});

describe("GET /v1/agents/{id}/memory/index", () => {
  test("answers the index file's size the service reads, or null", async () => {
    for (const index of [
      { bytes: 25600, length: 25440, lines: 160, over: true },
      null,
    ]) {
      const response = await app({
        getMemoryIndex: async (_caller, agentId) => {
          expect(agentId).toBe(AGENT);
          return { index };
        },
      }).request(indexPath, { headers: owner });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ index });
    }
  });

  test("keeps the service's refusals: permission, missing agent, store down", async () => {
    for (const [code, status] of [
      ["FORBIDDEN", 403],
      ["NOT_FOUND", 404],
      ["BACKEND_UNAVAILABLE", 503],
    ] as const) {
      const response = await app({ getMemoryIndex: refusedAs(code) }).request(
        indexPath,
        { headers: owner },
      );
      expect(response.status).toBe(status);
    }
  });
});
