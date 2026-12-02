import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import {
  createGitHubWebhookDeliveries,
  type GitHubPush,
} from "./webhook-delivery.ts";

const SECRET = "s".repeat(32);
const sign = (body: string, secret = SECRET) =>
  `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

function setup() {
  const asked: number[] = [];
  const pushed: GitHubPush[] = [];
  const deliveries = createGitHubWebhookDeliveries({
    webhookSecrets: async (appId) => {
      asked.push(appId);
      return appId === 1234
        ? [
            {
              workspaceId: "w-2",
              connectionId: "c-2",
              secret: "o".repeat(32),
            },
            { workspaceId: "w-1", connectionId: "c-1", secret: SECRET },
          ]
        : [];
    },
    pushed: async (push) => {
      pushed.push(push);
    },
  });
  const deliver = (
    body: string,
    headers: {
      appId?: string | null;
      signature?: string | null;
      event?: string;
    } = {},
  ) =>
    deliveries.receive({
      appId: headers.appId === undefined ? "1234" : headers.appId,
      event: headers.event ?? "push",
      deliveryId: "d-1",
      signature:
        headers.signature === undefined ? sign(body) : headers.signature,
      body: new TextEncoder().encode(body),
    });
  return { asked, pushed, deliver };
}

describe("a GitHub App delivery", () => {
  test("one stored secret of the App it names verifies it: accepted", async () => {
    const { asked, deliver } = setup();
    expect(await deliver('{"ref":"refs/heads/main"}')).toBe("accepted");
    expect(asked).toEqual([1234]);
  });

  test("no App id, no stored secret, no signature or a wrong one is unauthorized", async () => {
    const { asked, deliver } = setup();
    const body = "{}";
    expect(await deliver(body, { appId: null })).toBe("unauthorized");
    expect(await deliver(body, { appId: "0" })).toBe("unauthorized");
    expect(await deliver(body, { appId: "x" })).toBe("unauthorized");
    expect(await deliver(body, { appId: "999" })).toBe("unauthorized");
    expect(await deliver(body, { signature: null })).toBe("unauthorized");
    expect(await deliver(body, { signature: sign(body, "x".repeat(32)) })).toBe(
      "unauthorized",
    );
    expect(asked).toEqual([999, 1234]);
  });
});

const PUSH_BODY = JSON.stringify({
  ref: "refs/heads/main",
  repository: { id: 7, full_name: "acme/skills" },
  installation: { id: 60 },
});

describe("a push delivery", () => {
  test("hands on its installation, repository and ref, with the connections whose secret verified it", async () => {
    const { pushed, deliver } = setup();
    expect(await deliver(PUSH_BODY)).toBe("accepted");
    expect(pushed).toEqual([
      {
        connectionIds: ["c-1"],
        installationId: 60,
        repositoryId: 7,
        ref: "refs/heads/main",
        deliveryId: "d-1",
      },
    ]);
  });

  test("a signature no stored secret verifies hands nothing on, nor does a body changed after signing", async () => {
    const { pushed, deliver } = setup();
    expect(
      await deliver(PUSH_BODY, { signature: sign(PUSH_BODY, "x".repeat(32)) }),
    ).toBe("unauthorized");
    expect(
      await deliver(PUSH_BODY.replace('"id":60', '"id":61'), {
        signature: sign(PUSH_BODY),
      }),
    ).toBe("unauthorized");
    expect(pushed).toEqual([]);
  });

  test("another event, or a push without an installation, a repository or a ref, is accepted and hands nothing on", async () => {
    const { pushed, deliver } = setup();
    expect(await deliver(PUSH_BODY, { event: "ping" })).toBe("accepted");
    for (const body of [
      "not json",
      "null",
      JSON.stringify({ ref: "refs/heads/main", repository: { id: 7 } }),
      JSON.stringify({ ref: "refs/heads/main", installation: { id: 60 } }),
      JSON.stringify({ repository: { id: 7 }, installation: { id: 60 } }),
      JSON.stringify({
        ref: "refs/heads/main",
        repository: { id: "7" },
        installation: { id: 60 },
      }),
      JSON.stringify({
        ref: "refs/heads/main",
        repository: { id: 7 },
        installation: { id: 0 },
      }),
    ]) {
      expect(await deliver(body)).toBe("accepted");
    }
    expect(pushed).toEqual([]);
  });
});
