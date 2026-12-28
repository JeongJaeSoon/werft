import { describe, expect, test } from "bun:test";
import { createHmac, randomBytes } from "node:crypto";
import {
  githubWebhookResponseSchema,
  REQUEST_BODY_MAX_BYTES,
} from "@werft-ai/contracts";
import {
  createGitHubWebhookDeliveries,
  type GitHubPush,
} from "@werft-ai/platform";
import { githubWebhookGateOf } from "../../rate-limit.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { registerGitHubWebhookRoutes } from "./github-webhook.ts";

const createApiApp = recordRouteErrors("routes/github/github-webhook.test.ts");

const REAL_APP = 1234;
const PUSH = JSON.stringify({
  ref: "refs/heads/main",
  repository: { id: 7, full_name: "acme/skills" },
  installation: { id: 60 },
});

const sign = (body: string, secret: string) =>
  `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

function setup() {
  const secret = randomBytes(24).toString("hex");
  const reads: number[] = [];
  const counted: string[] = [];
  const lookups: number[] = [];
  const pushed: GitHubPush[] = [];
  const gate = githubWebhookGateOf();
  const app = createApiApp({
    registerPublicRoutes: (router) =>
      registerGitHubWebhookRoutes(router, {
        deliveries: createGitHubWebhookDeliveries({
          webhookSecrets: async (appId) => {
            reads.push(appId);
            return appId === REAL_APP
              ? [{ workspaceId: "w-1", connectionId: "c-1", secret }]
              : [];
          },
          pushed: async (push) => {
            pushed.push(push);
          },
          gate: {
            lookup: () => {
              lookups.push(1);
              return gate.lookup();
            },
            admit: (appId) => {
              counted.push(appId);
              return gate.admit(appId);
            },
          },
          log: { received: async () => {}, mismatched: async () => {} },
          logFailed: () => {},
        }),
      }),
  });
  const deliver = (
    body: string,
    headers: Record<string, string | undefined> = {},
  ) => {
    const sent: Record<string, string> = {
      "Content-Type": "application/json",
      "X-GitHub-Hook-Installation-Target-ID": String(REAL_APP),
      "X-GitHub-Event": "push",
      "X-GitHub-Delivery": "d-1",
      "X-Hub-Signature-256": sign(body, secret),
    };
    for (const [name, value] of Object.entries(headers)) {
      if (value === undefined) delete sent[name];
      else sent[name] = value;
    }
    return app.request("/v1/github/webhook", {
      method: "POST",
      headers: sent,
      body,
    });
  };
  return { secret, reads, counted, lookups, pushed, deliver };
}

describe("the GitHub webhook route", () => {
  test("a signed push is 202 and hands its repository and ref on", async () => {
    const { pushed, deliver } = setup();
    const response = await deliver(PUSH);
    expect(response.status).toBe(202);
    expect(githubWebhookResponseSchema.parse(await response.json())).toEqual({
      accepted: true,
    });
    expect(pushed).toEqual([
      {
        connectionIds: ["c-1"],
        workspaceIds: ["w-1"],
        installationId: 60,
        repositoryId: 7,
        repository: "acme/skills",
        ref: "refs/heads/main",
        deliveryId: "d-1",
      },
    ]);
  });

  test("a body over 64 KiB is 413 before anything reads it", async () => {
    const { reads, counted, deliver } = setup();
    const response = await deliver(
      JSON.stringify({ pad: "x".repeat(REQUEST_BODY_MAX_BYTES) }),
    );
    expect(response.status).toBe(413);
    expect(reads).toEqual([]);
    expect(counted).toEqual([]);
  });

  test("1,000 forged deliveries are 401 and take no one's room, and the next signed push is 202", async () => {
    const { counted, lookups, reads, pushed, deliver } = setup();
    const status: number[] = [];
    for (let i = 0; i < 1000; i += 1) {
      const body = `{"n":${i}}`;
      const headers =
        i % 3 === 0
          ? { "X-Hub-Signature-256": undefined }
          : i % 3 === 1
            ? { "X-Hub-Signature-256": "sha256=not-a-signature" }
            : {
                "X-Hub-Signature-256": sign(
                  body,
                  randomBytes(24).toString("hex"),
                ),
              };
      status.push((await deliver(body, headers)).status);
    }
    expect(status.every((one) => one === 401)).toBe(true);
    // Only a well-formed signature needs the stored secret to be judged.
    expect(reads).toHaveLength(333);
    expect(lookups).toHaveLength(1);
    expect(counted).toEqual([]);
    expect((await deliver(PUSH)).status).toBe(202);
    expect(counted).toEqual([String(REAL_APP)]);
    expect(pushed).toHaveLength(1);
  });

  test("600 forged deliveries naming the real App are 401, count nothing and read the secret within the cap", async () => {
    const { counted, reads, pushed, deliver } = setup();
    for (let i = 0; i < 600; i += 1) {
      const body = `{"n":${i}}`;
      const forged = sign(body, randomBytes(24).toString("hex"));
      expect(
        (await deliver(body, { "X-Hub-Signature-256": forged })).status,
      ).toBe(401);
    }
    expect(reads).toHaveLength(600);
    expect(counted).toEqual([]);
    expect((await deliver(PUSH)).status).toBe(202);
    expect(pushed).toHaveLength(1);
  });

  test("secret reads of unknown Apps stop at 1,000 a minute, the real App's first read included, and its signed push still passes", async () => {
    const { reads, deliver } = setup();
    expect((await deliver("{}", { "X-GitHub-Event": "ping" })).status).toBe(
      202,
    );
    reads.length = 0;
    const status: number[] = [];
    for (let i = 0; i < 1001; i += 1) {
      const body = `{"n":${i}}`;
      status.push(
        (
          await deliver(body, {
            "X-GitHub-Hook-Installation-Target-ID": String(10_000 + i),
            "X-Hub-Signature-256": sign(body, randomBytes(24).toString("hex")),
          })
        ).status,
      );
    }
    expect(status.slice(0, 999).every((one) => one === 401)).toBe(true);
    expect(status.slice(999)).toEqual([429, 429]);
    expect(reads).toHaveLength(999);
    expect((await deliver(PUSH)).status).toBe(202);
  });

  test("past the per-App rate a signed push is 429 and wakes nothing", async () => {
    const { pushed, deliver } = setup();
    for (let i = 0; i < 600; i += 1) {
      expect((await deliver("{}", { "X-GitHub-Event": "ping" })).status).toBe(
        202,
      );
    }
    const limited = await deliver(PUSH);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).not.toBeNull();
    expect(pushed).toEqual([]);
  });
});
