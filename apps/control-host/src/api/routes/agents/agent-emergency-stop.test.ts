import { describe, expect, test } from "bun:test";
import { REQUEST_BODY_MAX_BYTES } from "@werft-ai/contracts";
import {
  type AgentEmergencyStopService,
  SessionServiceError,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerAgentEmergencyStopRoutes } from "./agent-emergency-stop.ts";

const createApiApp = recordRouteErrors(
  "routes/agents/agent-emergency-stop.test.ts",
);

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const RECEIPT = crypto.randomUUID();
const owner = { Authorization: bearerFor(WORKSPACE) };

const app = (service: Partial<AgentEmergencyStopService>) =>
  createApiApp({
    registerRoutes: (router) =>
      registerAgentEmergencyStopRoutes(router, {
        service: {
          emergencyStopAgent: async () => {
            throw new Error("not asked");
          },
          reenableAgent: async () => {
            throw new Error("not asked");
          },
          ...service,
        },
      }),
  });

const post = (body: unknown) => ({
  method: "POST",
  headers: { ...owner, "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

describe("POST /v1/agents/{id}/emergency-stop and /reenable", () => {
  test("hand the service the agent and the reason, and answer what it did", async () => {
    const asked: string[] = [];
    const routes = app({
      emergencyStopAgent: async (_caller, agentId, request) => {
        asked.push(`stop:${agentId === AGENT}:${request.reason}`);
        return {
          agent_id: agentId,
          stopped: { sessions: 1, turns: 2, posts: 0 },
          receipt_id: RECEIPT,
        };
      },
      reenableAgent: async (_caller, agentId, request) => {
        asked.push(`reenable:${agentId === AGENT}:${request.reason}`);
        return { agent_id: agentId, receipt_id: null };
      },
    });
    const stopped = await routes.request(
      `/v1/agents/${AGENT}/emergency-stop`,
      post({ reason: "  a leak  " }),
    );
    expect(stopped.status).toBe(200);
    expect(await stopped.json()).toEqual({
      agent_id: AGENT,
      stopped: { sessions: 1, turns: 2, posts: 0 },
      receipt_id: RECEIPT,
    });
    const on = await routes.request(
      `/v1/agents/${AGENT}/reenable`,
      post({ reason: "closed" }),
    );
    expect(on.status).toBe(200);
    expect(await on.json()).toEqual({ agent_id: AGENT, receipt_id: null });
    expect(asked).toEqual(["stop:true:a leak", "reenable:true:closed"]);
  });

  test("no reason, a blank one, another field, or a body too large is refused before the service", async () => {
    const statuses: number[] = [];
    for (const path of ["emergency-stop", "reenable"]) {
      for (const body of [
        {},
        { reason: "   " },
        { reason: "leak", scope: "all" },
        { reason: "x".repeat(REQUEST_BODY_MAX_BYTES) },
      ]) {
        statuses.push(
          (await app({}).request(`/v1/agents/${AGENT}/${path}`, post(body)))
            .status,
        );
      }
    }
    expect(statuses).toEqual([400, 400, 400, 413, 400, 400, 400, 413]);
  });

  test("the service's refusals keep their status and code", async () => {
    const seen: [number, string][] = [];
    for (const code of [
      "FORBIDDEN",
      "NOT_FOUND",
      "REVISION_CONFLICT",
    ] as const) {
      const refuse = async (): Promise<never> => {
        throw new SessionServiceError(code, "refused");
      };
      // A turn-on of an agent not stopped answers 200: only the stop conflicts.
      const paths =
        code === "REVISION_CONFLICT"
          ? ["emergency-stop"]
          : ["emergency-stop", "reenable"];
      for (const path of paths) {
        const response = await app({
          emergencyStopAgent: refuse,
          reenableAgent: refuse,
        }).request(`/v1/agents/${AGENT}/${path}`, post({ reason: "leak" }));
        const body = (await response.json()) as { error: { code: string } };
        seen.push([response.status, body.error.code]);
      }
    }
    expect(seen).toEqual([
      [403, "FORBIDDEN"],
      [403, "FORBIDDEN"],
      [404, "NOT_FOUND"],
      [404, "NOT_FOUND"],
      [409, "REVISION_CONFLICT"],
    ]);
  });
});
