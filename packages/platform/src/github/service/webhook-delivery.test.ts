import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { createGitHubWebhookDeliveries } from "./webhook-delivery.ts";

const SECRET = "s".repeat(32);
const sign = (body: string, secret = SECRET) =>
  `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

function setup() {
  const asked: number[] = [];
  const deliveries = createGitHubWebhookDeliveries({
    webhookSecrets: async (appId) => {
      asked.push(appId);
      return appId === 1234
        ? [{ workspaceId: "w-1", connectionId: "c-1", secret: SECRET }]
        : [];
    },
  });
  const deliver = (
    body: string,
    headers: { appId?: string | null; signature?: string | null } = {},
  ) =>
    deliveries.receive({
      appId: headers.appId === undefined ? "1234" : headers.appId,
      event: "push",
      deliveryId: "d-1",
      signature:
        headers.signature === undefined ? sign(body) : headers.signature,
      body: new TextEncoder().encode(body),
    });
  return { asked, deliver };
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
