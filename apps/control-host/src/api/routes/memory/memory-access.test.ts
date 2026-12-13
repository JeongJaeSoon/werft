import { describe, expect, test } from "bun:test";
import { type MemoryAccess, REQUEST_BODY_MAX_BYTES } from "@werft-ai/contracts";
import {
  type MemoryAccessService,
  SessionServiceError,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerMemoryAccessRoutes } from "./memory-access.ts";

const createApiApp = recordRouteErrors("routes/memory/memory-access.test.ts");

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const owner = { Authorization: bearerFor(WORKSPACE) };
const agentPath = `/v1/agents/${AGENT}/memory-access`;
const ceilingPath = `/v1/workspaces/${WORKSPACE}/memory-ceiling`;

const unused = async (): Promise<never> => {
  throw new Error("not under test");
};

function app(service: Partial<MemoryAccessService>) {
  return createApiApp({
    registerRoutes: (router) =>
      registerMemoryAccessRoutes(router, {
        getAgentMemoryAccess: unused,
        putAgentMemoryAccess: unused,
        getMemoryCeiling: unused,
        putMemoryCeiling: unused,
        ...service,
      }),
  });
}

const put = (body: unknown) => ({
  method: "PUT",
  headers: { ...owner, "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

const refused =
  (code: "FORBIDDEN" | "NOT_FOUND" | "MEMORY_ACCESS_ABOVE_CEILING") =>
  async (): Promise<never> => {
    throw new SessionServiceError(
      code,
      "refused",
      undefined,
      code === "MEMORY_ACCESS_ABOVE_CEILING" ? { ceiling: "read_only" } : null,
    );
  };

describe("the agent memory setting routes", () => {
  test("GET answers the setting beside the ceiling", async () => {
    const asked: string[] = [];
    const response = await app({
      getAgentMemoryAccess: async (_caller, agentId) => {
        asked.push(agentId);
        return { memory_access: "off", workspace_ceiling: "read_write" };
      },
    }).request(agentPath, { headers: owner });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      memory_access: "off",
      workspace_ceiling: "read_write",
    });
    expect(asked).toEqual([AGENT]);
  });

  test("PUT hands the service the body's value, read only when it asks", async () => {
    const saved: MemoryAccess[] = [];
    const response = await app({
      putAgentMemoryAccess: async (_caller, _agentId, read) => {
        saved.push(await read());
        return { memory_access: "read_write", workspace_ceiling: "read_write" };
      },
    }).request(agentPath, put({ memory_access: "read_write" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      memory_access: "read_write",
      workspace_ceiling: "read_write",
    });
    expect(saved).toEqual(["read_write"]);
  });

  test("a value outside the three, or another field, is 400", async () => {
    for (const body of [
      { memory_access: "write" },
      { memory_access: "off", workspace_ceiling: "off" },
    ]) {
      const response = await app({
        putAgentMemoryAccess: async (_caller, _agentId, read) => {
          await read();
          return { memory_access: "off", workspace_ceiling: "read_write" };
        },
      }).request(agentPath, put(body));
      expect(response.status).toBe(400);
    }
  });

  test("the service's refusals keep their status and code", async () => {
    const cases = [
      ["FORBIDDEN", 403],
      ["NOT_FOUND", 404],
      ["MEMORY_ACCESS_ABOVE_CEILING", 400],
    ] as const;
    for (const [code, status] of cases) {
      const response = await app({
        putAgentMemoryAccess: refused(code),
      }).request(agentPath, put({ memory_access: "read_write" }));
      expect(response.status).toBe(status);
      const body = (await response.json()) as {
        error: { code: string; details?: unknown };
      };
      expect(body.error.code).toBe(code);
      if (code === "MEMORY_ACCESS_ABOVE_CEILING") {
        expect(body.error.details).toEqual({ ceiling: "read_only" });
      }
    }
  });
});

describe("the workspace memory ceiling routes", () => {
  test("GET and PUT name the workspace in the path, lower-cased", async () => {
    const asked: [string, MemoryAccess | null][] = [];
    const service: Partial<MemoryAccessService> = {
      getMemoryCeiling: async (_caller, workspaceId) => {
        asked.push([workspaceId, null]);
        return { access_ceiling: "read_write" };
      },
      putMemoryCeiling: async (_caller, workspaceId, read) => {
        const ceiling = await read();
        asked.push([workspaceId, ceiling]);
        return { access_ceiling: ceiling };
      },
    };
    const path = `/v1/workspaces/${WORKSPACE.toUpperCase()}/memory-ceiling`;
    expect(
      await (await app(service).request(path, { headers: owner })).json(),
    ).toEqual({ access_ceiling: "read_write" });
    const response = await app(service).request(
      path,
      put({ access_ceiling: "off" }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ access_ceiling: "off" });
    expect(asked).toEqual([
      [WORKSPACE, null],
      [WORKSPACE, "off"],
    ]);
  });

  test("a refused caller is 403", async () => {
    const response = await app({
      putMemoryCeiling: refused("FORBIDDEN"),
    }).request(ceilingPath, put({ access_ceiling: "off" }));
    expect(response.status).toBe(403);
  });
});

describe("every refusal the four routes declare", () => {
  const reading = async (
    _caller: unknown,
    _id: string,
    read: () => Promise<MemoryAccess>,
  ): Promise<never> => {
    await read();
    throw new Error("the body should have been refused");
  };
  const huge = (field: string) =>
    put({ [field]: "off", pad: "x".repeat(REQUEST_BODY_MAX_BYTES) });

  test("reads refused or not found, and bodies too large or not one of the three", async () => {
    const statuses: number[] = [];
    for (const code of ["FORBIDDEN", "NOT_FOUND"] as const) {
      const service = {
        getAgentMemoryAccess: refused(code),
        getMemoryCeiling: refused(code),
        putMemoryCeiling: refused(code),
      };
      statuses.push(
        (await app(service).request(agentPath, { headers: owner })).status,
        (await app(service).request(ceilingPath, { headers: owner })).status,
        (
          await app(service).request(
            ceilingPath,
            put({ access_ceiling: "off" }),
          )
        ).status,
      );
    }
    const service = {
      putAgentMemoryAccess: reading,
      putMemoryCeiling: reading,
    };
    statuses.push(
      (await app(service).request(ceilingPath, put({ access_ceiling: "all" })))
        .status,
      (await app(service).request(agentPath, huge("memory_access"))).status,
      (await app(service).request(ceilingPath, huge("access_ceiling"))).status,
    );
    expect(statuses).toEqual([403, 403, 403, 404, 404, 404, 400, 413, 413]);
  });
});
