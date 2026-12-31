import { describe, expect, test } from "bun:test";
import {
  apiErrorResponseSchema,
  type GetSlackConversationResponse,
  getSlackConversationResponseSchema,
  REQUEST_BODY_MAX_BYTES,
} from "@werft-ai/contracts";
import { SessionServiceError } from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import type { ConversationRolloutAdmin } from "./conversation-rollout-admin.ts";
import { registerSlackConversationRoutes } from "./slack-conversation.ts";

const createApiApp = recordRouteErrors(
  "routes/surface/slack-conversation.test.ts",
);

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const AGENT = "019a0000-0000-7000-8000-0000000000b1";

const VIEW: GetSlackConversationResponse =
  getSlackConversationResponseSchema.parse({
    rollout: "off",
    can_approve: true,
  });

type Rollouts = Pick<ConversationRolloutAdmin, "read" | "setRollout">;

function request(
  rollouts: Partial<Rollouts>,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
) {
  return createApiApp({
    registerRoutes: (router) =>
      registerSlackConversationRoutes(router, rollouts as Rollouts),
  }).request(path, {
    method,
    headers: {
      Authorization: bearerFor(WORKSPACE),
      "Content-Type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const refusing =
  (code: string, details: Record<string, unknown> = {}) =>
  async () => {
    throw new SessionServiceError(code as never, "no", undefined, details);
  };

test("the old address answers as no address", async () => {
  const old = `/v1/agents/${AGENT}/slack/notice`;
  const rollouts = { read: async () => VIEW, setRollout: async () => VIEW };
  const answers = await Promise.all([
    request(rollouts, "GET", old),
    request(rollouts, "POST", `${old}/rollout`, { rollout: "off" }),
  ]);
  expect(answers.map(({ status }) => status)).toEqual([404, 404]);
});

describe("/slack/conversation", () => {
  const PATH = `/v1/agents/${AGENT}/slack/conversation`;

  test("GET answers the switch the service reads for the agent", async () => {
    const asked: string[] = [];
    const response = await request(
      {
        read: async (_caller, agentId) => {
          asked.push(agentId);
          return VIEW;
        },
      },
      "GET",
      PATH,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(VIEW);
    expect(asked).toEqual([AGENT]);
  });

  test("POST rollout hands the service the value asked for", async () => {
    const asked: unknown[] = [];
    const response = await request(
      {
        setRollout: async (_caller, agentId, body) => {
          asked.push([agentId, body]);
          return { ...VIEW, rollout: body.rollout };
        },
      },
      "POST",
      `${PATH}/rollout`,
      { rollout: "shadow" },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ...VIEW, rollout: "shadow" });
    expect(asked).toEqual([[AGENT, { rollout: "shadow" }]]);
  });

  test("POST rollout refuses a body over the limit", async () => {
    const response = await request(
      { setRollout: async () => VIEW },
      "POST",
      `${PATH}/rollout`,
      { rollout: "off", pad: "x".repeat(REQUEST_BODY_MAX_BYTES) },
    );
    expect(response.status).toBe(413);
  });

  for (const invalid of [{}, { rollout: "maybe" }, { rollout: "off", x: 1 }]) {
    test(`POST rollout refuses ${JSON.stringify(invalid)} before the service`, async () => {
      let called = false;
      const response = await request(
        {
          setRollout: async () => {
            called = true;
            return VIEW;
          },
        },
        "POST",
        `${PATH}/rollout`,
        invalid,
      );
      expect(response.status).toBe(400);
      expect(called).toBe(false);
    });
  }

  test("POST rollout answers 400 with the service's reason", async () => {
    const response = await request(
      {
        setRollout: refusing("BAD_REQUEST", {
          reason_code: "rollout_on_requires_shadow",
        }),
      },
      "POST",
      `${PATH}/rollout`,
      { rollout: "on" },
    );
    expect(response.status).toBe(400);
    const { error } = apiErrorResponseSchema.parse(await response.json());
    expect(error).toMatchObject({
      code: "BAD_REQUEST",
      details: { reason_code: "rollout_on_requires_shadow" },
    });
  });

  for (const [method, service, suffix] of [
    ["GET", "read", ""],
    ["POST", "setRollout", "/rollout"],
  ] as const) {
    const body = service === "setRollout" ? { rollout: "off" } : undefined;
    test(`${method} ${suffix || "/"} answers 403 when the service refuses the caller`, async () => {
      const response = await request(
        {
          [service]: refusing("FORBIDDEN", {
            reason_code: "owner_required",
          }),
        },
        method,
        `${PATH}${suffix}`,
        body,
      );
      expect(response.status).toBe(403);
      const { error } = apiErrorResponseSchema.parse(await response.json());
      expect(error.details).toMatchObject({
        reason_code: "owner_required",
      });
    });

    test(`${method} ${suffix || "/"} answers 404 for an agent the caller cannot see or a malformed id`, async () => {
      expect(
        (
          await request(
            { [service]: refusing("NOT_FOUND") },
            method,
            `${PATH}${suffix}`,
            body,
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await request(
            { [service]: async () => VIEW },
            method,
            `/v1/agents/not-an-agent/slack/conversation${suffix}`,
            body,
          )
        ).status,
      ).toBe(404);
    });
  }
});
