import { describe, expect, test } from "bun:test";
import {
  createSlackInteractionService,
  createSlackSigningSecrets,
  type SlackEventsGate,
  type SlackInteractionDeps,
  type SlackInteractionOutcome,
  type SlackInteractionService,
} from "@werft-ai/chat-slack";
import {
  createMemorySecretStore,
  createMemorySlackAppStore,
  fakeSlackValue,
} from "@werft-ai/chat-slack/testing/slack";
import { slackInteractionResponseSchema } from "@werft-ai/contracts";
import { InstallationConfigUnavailableError } from "@werft-ai/platform";
import { signSlackRequest } from "@werft-ai/testkit/fake-slack-api";
import { slackEventsGateOf } from "../../rate-limit.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { registerSlackInteractionRoutes } from "./slack-interactions.ts";

const createApiApp = recordRouteErrors(
  "routes/surface/slack-interactions.test.ts",
);

const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";
const AGENT = "019a0000-0000-7000-8000-0000000000c1";
const APP_ROW = "019a0000-0000-7000-8000-0000000000d1";
const APP_ID = "A0ROUTE1";

type Received = Parameters<SlackInteractionService["receive"]>[0];

function appWith(interactions: Pick<SlackInteractionService, "receive">) {
  const app = createApiApp({
    authMode: "api-key",
    registerPublicRoutes: (router) =>
      registerSlackInteractionRoutes(router, { interactions }),
  });
  return async (
    body: string,
    headers: Record<string, string> = {},
    agentId = AGENT,
  ) => {
    const response = await app.request(`/v1/slack/interactions/${agentId}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        ...headers,
      },
      body,
    });
    const text = await response.text();
    return {
      status: response.status,
      json: text ? JSON.parse(text) : null,
      headers: response.headers,
    };
  };
}

const answered = async (): Promise<SlackInteractionOutcome> => ({
  kind: "ok",
  body: { ok: true },
  result: "answered",
});

describe("POST /v1/slack/interactions/{agent_id}", () => {
  test("hands the raw form and Slack's headers to the service and answers its body", async () => {
    const seen: Received[] = [];
    const post = appWith({
      receive: async (request) => {
        seen.push(request);
        return { kind: "ok", body: { response_action: "clear" }, result: "x" };
      },
    });
    const body = "payload=%7B%22type%22%3A%22view_submission%22%7D";
    const response = await post(body, {
      "X-Slack-Request-Timestamp": "1761300000",
      "X-Slack-Signature": "v0=abc",
    });
    expect(response.status).toBe(200);
    expect(slackInteractionResponseSchema.parse(response.json)).toEqual({
      response_action: "clear",
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.agentId).toBe(AGENT);
    expect(new TextDecoder().decode(seen[0]?.rawBody)).toBe(body);
    expect([seen[0]?.timestamp, seen[0]?.signature]).toEqual([
      "1761300000",
      "v0=abc",
    ]);
  });

  test("an unsigned request is 401 and a malformed one 400", async () => {
    expect(
      (
        await appWith({ receive: async () => ({ kind: "unauthorized" }) })(
          "payload=x",
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await appWith({ receive: async () => ({ kind: "bad_request" }) })(
          "payload=x",
        )
      ).status,
    ).toBe(400);
  });

  test("a body over 256 KiB is refused before the service runs", async () => {
    let calls = 0;
    const post = appWith({
      receive: async () => {
        calls += 1;
        return answered();
      },
    });
    const huge = await post(`payload=${"x".repeat(256 * 1024)}`);
    expect(huge.status).toBe(413);
    expect(calls).toBe(0);
  });

  test("a rate_limited outcome answers 429 with Retry-After", async () => {
    const post = appWith({
      receive: async () => ({ kind: "rate_limited", retryAfter: 42 }),
    });
    const over = await post("payload=x");
    expect(over.status).toBe(429);
    expect(over.headers.get("Retry-After")).toBe("42");
  });

  test("a storage failure answers 503 so Slack's retry can land", async () => {
    const post = appWith({
      receive: async () => {
        throw Object.assign(new Error("canceling statement"), {
          code: "57014",
        });
      },
    });
    expect((await post("payload=x")).status).toBe(503);
  });
});

describe("the interactions route counts a press only once its signature holds", () => {
  const secrets = createMemorySecretStore();
  const apps = createMemorySlackAppStore({
    secrets,
    agents: new Map([
      [
        AGENT,
        {
          id: AGENT,
          workspaceId: WORKSPACE,
          name: "Notes",
          slug: "notes",
          role: "Writes notes",
          active: true,
        },
      ],
    ]),
  });
  const stamp = new Date();
  apps.seed({
    id: APP_ROW,
    workspaceId: WORKSPACE,
    kind: "agent",
    agentId: AGENT,
    state: "created",
    appId: APP_ID,
    clientId: "1.1",
    redirectUrl: "https://console.example/cb",
    createdByTokenUser: null,
    createdAt: stamp,
    updatedAt: stamp,
  });
  const signingSecret = fakeSlackValue("signing");
  secrets.write(
    {
      workspaceId: WORKSPACE,
      owner: { kind: "slack_app", id: APP_ROW },
      purpose: "slack_signing_secret",
    },
    signingSecret,
  );

  // The real service and gate; a press reaches nothing past its signature
  // and payload type, which Slack's ignored types stop at.
  function stack(
    limits: {
      globalPerMinute: number;
      agentPerMinute: number;
      botPerMinute: number;
    },
    ttlMs?: number,
  ) {
    const calls = { lookup: 0, admit: 0, secretReads: 0 };
    const real = slackEventsGateOf({ slackEventsLimits: async () => limits });
    const gate: SlackEventsGate = {
      lookup: () => {
        calls.lookup += 1;
        return real.lookup();
      },
      admit: (input) => {
        calls.admit += 1;
        return real.admit(input);
      },
    };
    const signingSecrets = createSlackSigningSecrets({
      apps: {
        findAgentApp: (agentId) => {
          calls.secretReads += 1;
          return apps.store.findAgentApp(agentId);
        },
      },
      secrets: secrets.store,
      ...(ttlMs === undefined ? {} : { ttlMs }),
    });
    const interactions = createSlackInteractionService({
      gate,
      signingSecrets,
      botToken: async () => null,
      logger: { info() {}, warn() {} },
    } as unknown as SlackInteractionDeps);
    return { calls, signingSecrets, post: appWith(interactions) };
  }

  const body = `payload=${encodeURIComponent(JSON.stringify({ type: "shortcut" }))}`;
  const signed = (secret = signingSecret, ageSeconds = 0) =>
    signSlackRequest(secret, body, Math.floor(Date.now() / 1000) - ageSeconds);

  test("1,000 forged presses are 401 and touch neither the counter nor the store, and the next signed press is 200", async () => {
    const { calls, signingSecrets, post } = stack({
      globalPerMinute: 1,
      agentPerMinute: 1,
      botPerMinute: 1,
    });
    await signingSecrets.forAgent(AGENT);
    const reads = calls.secretReads;
    const forged = [
      () => post(body),
      () => post(body, signed(fakeSlackValue("wrong"))),
      () => post(body, signed(signingSecret, 301)),
    ];
    const statuses = new Map<number, number>();
    for (let i = 0; i < 1000; i++) {
      const send = forged[i % forged.length] as () => ReturnType<typeof post>;
      const { status } = await send();
      statuses.set(status, (statuses.get(status) ?? 0) + 1);
    }
    expect(Object.fromEntries(statuses)).toEqual({ 401: 1000 });
    expect(calls.admit).toBe(0);
    expect(calls.lookup).toBe(0);
    expect(calls.secretReads).toBe(reads);

    expect((await post(body, signed())).status).toBe(200);
    expect(calls.admit).toBe(1);
    const over = await post(body, signed());
    expect(over.status).toBe(429);
    expect(over.headers.get("Retry-After")).not.toBeNull();
  });

  test("an unknown agent's 1,001st press in a minute is 429 while a known agent's signed press passes", async () => {
    const { calls, signingSecrets, post } = stack(
      {
        globalPerMinute: 100_000,
        agentPerMinute: 100_000,
        botPerMinute: 100_000,
      },
      // Stale at once: the known agent's secret is read again on each press.
      0,
    );
    await signingSecrets.forAgent(AGENT);
    const reads = calls.secretReads;
    for (let i = 0; i < 1000; i++) {
      const unknown = await post(body, signed(), crypto.randomUUID());
      expect(unknown.status).toBe(401);
    }
    expect(calls.secretReads - reads).toBe(1000);
    const over = await post(body, signed(), crypto.randomUUID());
    expect(over.status).toBe(429);
    expect(calls.secretReads - reads).toBe(1000);
    expect((await post(body, signed())).status).toBe(200);
  });

  test("a signed press answers 503 while the limits cannot be read", async () => {
    const unread = createSlackInteractionService({
      gate: slackEventsGateOf({
        slackEventsLimits: async () => {
          throw new InstallationConfigUnavailableError(null);
        },
      }),
      signingSecrets: createSlackSigningSecrets({
        apps: apps.store,
        secrets: secrets.store,
      }),
      botToken: async () => null,
      logger: { info() {}, warn() {} },
    } as unknown as SlackInteractionDeps);
    expect((await appWith(unread)(body, signed())).status).toBe(503);
  });
});
