import { describe, expect, test } from "bun:test";
import {
  githubWebhookResponseSchema,
  REQUEST_BODY_MAX_BYTES,
} from "@werft-ai/contracts";
import type { GitHubWebhookDeliveries } from "@werft-ai/platform";
import { createSlackEventsLimiter } from "../../rate-limit.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { registerGitHubWebhookRoutes } from "./github-webhook.ts";

const createApiApp = recordRouteErrors("routes/github/github-webhook.test.ts");

type Received = Parameters<GitHubWebhookDeliveries["receive"]>[0];

function appWith(
  answer: "accepted" | "unauthorized",
  limits?: Parameters<typeof createSlackEventsLimiter>[0],
) {
  const received: Received[] = [];
  const app = createApiApp({
    authMode: "api-key",
    registerPublicRoutes: (router) =>
      registerGitHubWebhookRoutes(router, {
        deliveries: {
          receive: async (input: Received) => {
            received.push(input);
            return answer;
          },
        },
        limiter: createSlackEventsLimiter(limits),
      }),
  });
  const deliver = (body: string, headers: Record<string, string> = {}) =>
    app.request("/v1/github/webhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-GitHub-Hook-Installation-Target-ID": "1234",
        "X-GitHub-Event": "push",
        "X-GitHub-Delivery": "d-1",
        "X-Hub-Signature-256": `sha256=${"0".repeat(64)}`,
        ...headers,
      },
      body,
    });
  return { received, deliver };
}

describe("the GitHub webhook route", () => {
  test("hands the raw body and the four headers over, and answers 202 without a credential", async () => {
    const { received, deliver } = appWith("accepted");
    const body = '{"ref":"refs/heads/main"}';
    const response = await deliver(body);
    expect(response.status).toBe(202);
    expect(githubWebhookResponseSchema.parse(await response.json())).toEqual({
      accepted: true,
    });
    expect(received).toHaveLength(1);
    const [one] = received;
    expect(new TextDecoder().decode(one?.body)).toBe(body);
    expect({ ...one, body: undefined }).toEqual({
      appId: "1234",
      event: "push",
      deliveryId: "d-1",
      signature: `sha256=${"0".repeat(64)}`,
      body: undefined,
    });
  });

  test("a delivery no stored secret verifies is 401", async () => {
    const { deliver } = appWith("unauthorized");
    expect((await deliver("{}")).status).toBe(401);
  });

  test("a body over 64 KiB is 413 before anything reads it", async () => {
    const { received, deliver } = appWith("accepted");
    const response = await deliver(
      JSON.stringify({ pad: "x".repeat(REQUEST_BODY_MAX_BYTES) }),
    );
    expect(response.status).toBe(413);
    expect(received).toHaveLength(0);
  });

  test("past the per-App rate it is 429 before anything reads it", async () => {
    const { received, deliver } = appWith("accepted", { agentPerMinute: 1 });
    expect((await deliver("{}")).status).toBe(202);
    const limited = await deliver("{}");
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).not.toBeNull();
    expect(received).toHaveLength(1);
  });
});
