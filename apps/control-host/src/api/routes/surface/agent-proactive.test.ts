import { describe, expect, test } from "bun:test";
import {
  type AgentProactive,
  agentProactiveSchema,
  apiErrorResponseSchema,
  REQUEST_BODY_MAX_BYTES,
} from "@werft-ai/contracts";
import {
  type AgentProactiveService,
  SessionServiceError,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerAgentProactiveRoutes } from "./agent-proactive.ts";

const createApiApp = recordRouteErrors(
  "routes/surface/agent-proactive.test.ts",
);

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const AGENT = "019a0000-0000-7000-8000-0000000000b1";
const PATH = `/v1/agents/${AGENT}/slack/proactive`;

const VIEW: AgentProactive = {
  state: "listening",
  listening_until: "2026-12-22T05:10:00.000Z",
  can_manage: true,
  switches_mention_path: false,
  unavailable: null,
};

function request(
  service: Partial<AgentProactiveService>,
  method: "GET" | "PUT",
  body?: unknown,
) {
  return createApiApp({
    registerRoutes: (router) =>
      registerAgentProactiveRoutes(router, service as AgentProactiveService),
  }).request(PATH, {
    method,
    headers: {
      Authorization: bearerFor(WORKSPACE),
      "Content-Type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe("agent proactive routes", () => {
  test("GET answers what the service reads for the agent", async () => {
    const asked: string[] = [];
    const response = await request(
      {
        read: async (_caller, agentId) => {
          asked.push(agentId);
          return VIEW;
        },
      },
      "GET",
    );
    expect(response.status).toBe(200);
    expect(agentProactiveSchema.parse(await response.json())).toEqual(VIEW);
    expect(asked).toEqual([AGENT]);
  });

  test("PUT hands the service the value asked for and answers as GET does", async () => {
    const asked: unknown[] = [];
    const response = await request(
      {
        set: async (_caller, agentId, enabled) => {
          asked.push([agentId, enabled]);
          return { ...VIEW, state: "off", listening_until: null };
        },
      },
      "PUT",
      { enabled: false },
    );
    expect(response.status).toBe(200);
    expect(agentProactiveSchema.parse(await response.json()).state).toBe("off");
    expect(asked).toEqual([[AGENT, false]]);
  });

  test("PUT refuses a body over the limit", async () => {
    const response = await request({ set: async () => VIEW }, "PUT", {
      enabled: true,
      pad: "x".repeat(REQUEST_BODY_MAX_BYTES),
    });
    expect(response.status).toBe(413);
  });

  for (const invalid of [{}, { enabled: "yes" }, { enabled: true, x: 1 }]) {
    test(`PUT refuses ${JSON.stringify(invalid)} before the service`, async () => {
      let called = false;
      const response = await request(
        {
          set: async () => {
            called = true;
            return VIEW;
          },
        },
        "PUT",
        invalid,
      );
      expect(response.status).toBe(400);
      expect(called).toBe(false);
    });
  }

  for (const [method, operation, body, code, status, details] of [
    ["GET", "read", undefined, "FORBIDDEN", 403, "web_session_required"],
    ["GET", "read", undefined, "NOT_FOUND", 404, undefined],
    ["PUT", "set", { enabled: true }, "NOT_FOUND", 404, undefined],
    [
      "PUT",
      "set",
      { enabled: true },
      "REVISION_CONFLICT",
      409,
      "conversation_runtime_missing",
    ],
  ] as const) {
    test(`${method} answers ${status} ${code} when the service refuses`, async () => {
      const response = await request(
        {
          [operation]: async () => {
            throw new SessionServiceError(
              code,
              "no",
              undefined,
              details === undefined ? undefined : { reason_code: details },
            );
          },
        },
        method,
        body,
      );
      expect(response.status).toBe(status);
      const { error } = apiErrorResponseSchema.parse(await response.json());
      expect(error.code).toBe(code);
      expect(error.details ?? {}).toMatchObject(
        details === undefined ? {} : { reason_code: details },
      );
    });
  }
});
