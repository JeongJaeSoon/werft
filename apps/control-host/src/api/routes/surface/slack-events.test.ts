import { describe, expect, test } from "bun:test";
import {
  createSlackEventsService,
  createSlackSigningSecrets,
  SLACK_EVENTS_ACK_DEADLINE_MS,
  type SlackEventsGate,
  type SlackEventsService,
} from "@werft-ai/chat-slack";
import {
  createMemoryAgentIdentityStore,
  createMemorySecretStore,
  createMemorySlackAppStore,
  createMemorySlackInboundEventStore,
  createMemorySlackInstallStore,
  createMemorySlackPeopleKindStore,
  createMemorySlackSourceMarkStore,
  fakeSlackValue,
  openSlackEventsGate,
} from "@werft-ai/chat-slack/testing/slack";
import { scopesForRole, slackEventsResponseSchema } from "@werft-ai/contracts";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  callerFor,
  InstallationConfigUnavailableError,
} from "@werft-ai/platform";
import {
  signSlackRequest,
  slackEventEnvelope,
  slackUserEvent,
} from "@werft-ai/testkit/fakes/slack";
import { slackEventsGateOf } from "../../rate-limit.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { registerSlackEventRoutes } from "./slack-events.ts";

const createApiApp = recordRouteErrors("routes/surface/slack-events.test.ts");

const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";
const AGENT = "019a0000-0000-7000-8000-0000000000c1";
const NO_APP_AGENT = "019a0000-0000-7000-8000-0000000000c2";
const NO_SECRET_AGENT = "019a0000-0000-7000-8000-0000000000c3";
const APP_ROW = "019a0000-0000-7000-8000-0000000000d1";
const NO_SECRET_ROW = "019a0000-0000-7000-8000-0000000000d3";
const APP_ID = "A0ROUTE1";
const TEAM = "T0ROUTE";
const TEXT = `secret plan ${crypto.randomUUID()}`;

const secrets = createMemorySecretStore();
const agentRow = (id: string) =>
  [
    id,
    {
      id,
      workspaceId: WORKSPACE,
      name: "Notes",
      slug: "notes",
      role: "Writes notes",
      active: true,
    },
  ] as const;
const apps = createMemorySlackAppStore({
  secrets,
  agents: new Map([agentRow(AGENT), agentRow(NO_APP_AGENT)]),
});
const stamp = new Date();
for (const [id, agentId, appId] of [
  [APP_ROW, AGENT, APP_ID],
  [NO_SECRET_ROW, NO_SECRET_AGENT, "A0NOSECRET"],
] as const) {
  apps.seed({
    id,
    workspaceId: WORKSPACE,
    kind: "agent",
    agentId,
    state: "created",
    appId,
    clientId: "1.1",
    redirectUrl: "https://console.example/cb",
    createdByTokenUser: null,
    createdAt: stamp,
    updatedAt: stamp,
  });
}
const signingSecret = fakeSlackValue("signing");
secrets.write(
  {
    workspaceId: WORKSPACE,
    owner: { kind: "slack_app", id: APP_ROW },
    purpose: "slack_signing_secret",
  },
  signingSecret,
);
const installs = createMemorySlackInstallStore();
const identities = createMemoryAgentIdentityStore(installs.installations);
const inbox = createMemorySlackInboundEventStore();
const people = createMemorySlackPeopleKindStore(Date.now);
const lookups = { count: 0 };
const signingSecrets = createSlackSigningSecrets({
  apps: {
    findAgentApp: (agentId) => {
      lookups.count += 1;
      return apps.store.findAgentApp(agentId);
    },
  },
  secrets: secrets.store,
});
const serviceWith = (
  gate: SlackEventsGate,
  secretsFor: typeof signingSecrets = signingSecrets,
) =>
  createSlackEventsService({
    gate,
    signingSecrets: secretsFor,
    inbox: inbox.store,
    apps: apps.store,
    identities: identities.store,
    bindings: {
      findLiveSlackChannel: async () => null,
      wasRejected: async () => false,
    },
    installs: installs.store,
    sourceMarks: createMemorySlackSourceMarkStore().store,
    mirrorEchoes: { matchMirrorEcho: async () => "no_candidate" },
    people: people.store,
    searchPasses: { seal: async () => "sealed" },
  });
const service = serviceWith(openSlackEventsGate);
const receives = { count: 0 };
const counted: Pick<SlackEventsService, "receive"> = {
  receive(request) {
    receives.count += 1;
    return service.receive(request);
  },
};

const logs = new MemoryLogSink();
const responses: string[] = [];

function appWith(events: Pick<SlackEventsService, "receive"> = counted) {
  const app = createApiApp({
    logger: new StructuredLogger({ sinks: [logs], level: "debug" }),
    registerPublicRoutes: (router) =>
      registerSlackEventRoutes(router, {
        events,
        logger: new StructuredLogger({ sinks: [logs], level: "debug" }),
      }),
  });
  return async (
    agentId: string,
    body: string,
    headers: Record<string, string> = {},
  ) => {
    const response = await app.request(`/v1/slack/events/${agentId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body,
    });
    const text = await response.text();
    responses.push(text);
    return {
      status: response.status,
      text,
      json: text ? JSON.parse(text) : null,
      headers: response.headers,
    };
  };
}

const post = appWith();
const signed = (body: string, at = Math.floor(Date.now() / 1000)) =>
  signSlackRequest(signingSecret, body, at);
const mention = (eventId?: string, text = TEXT) =>
  JSON.stringify(
    slackEventEnvelope({
      appId: APP_ID,
      teamId: TEAM,
      event: {
        type: "app_mention",
        user: "U0PERSON",
        text,
        channel: "C0CHAN",
        ts: "1761300000.000100",
      },
      ...(eventId ? { eventId } : {}),
    }),
  );

const setup = (async () => {
  await installs.store.recordInstallation({
    workspaceId: WORKSPACE,
    appId: APP_ID,
    teamId: TEAM,
    botUserId: "U0ROUTEBOT",
  });
  await identities.store.link({
    principal: callerFor(
      {
        kind: "user",
        id: crypto.randomUUID(),
        workspace_id: WORKSPACE,
        role: "admin",
        scopes: [...scopesForRole("admin")],
      },
      { kind: "web" },
      crypto.randomUUID(),
    ),
    workspaceId: WORKSPACE,
    agentId: AGENT,
    key: { appId: APP_ID, teamId: TEAM },
    credentialRef: `slack_app:${APP_ROW}/slack_bot_token`,
  });
})();

describe("POST /v1/slack/events/{agent_id}", () => {
  test("a signed url_verification answers its challenge; a wrong one 401", async () => {
    const body = JSON.stringify({
      token: "legacy",
      challenge: "the-challenge",
      type: "url_verification",
    });
    const ok = await post(AGENT, body, signed(body));
    expect(ok.status).toBe(200);
    expect(slackEventsResponseSchema.parse(ok.json)).toEqual({
      challenge: "the-challenge",
    });
    const wrong = await post(
      AGENT,
      body,
      signSlackRequest(fakeSlackValue("wrong"), body, Date.now() / 1000),
    );
    expect(wrong.status).toBe(401);
  });

  test("a signed url_verification marks a pending subscription verified at receipt", async () => {
    await apps.store.setEvents(WORKSPACE, APP_ROW, {
      state: "pending",
      checked_at: null,
    });
    const body = JSON.stringify({
      challenge: "verify-me",
      type: "url_verification",
    });
    const before = Date.now();
    const ok = await post(AGENT, body, signed(body));
    expect(ok.status).toBe(200);
    const events = (await apps.store.find(WORKSPACE, APP_ROW))?.events;
    expect(events?.state).toBe("verified");
    const at = Date.parse(events?.checked_at ?? "");
    expect(at).toBeGreaterThanOrEqual(before);
    expect(at).toBeLessThanOrEqual(Date.now());
  });

  test("a wrongly signed url_verification is 401 and leaves the subscription pending and its last receipt as it was", async () => {
    await apps.store.setEvents(WORKSPACE, APP_ROW, {
      state: "pending",
      checked_at: null,
    });
    const body = JSON.stringify({
      challenge: "verify-me",
      type: "url_verification",
    });
    const before = (await apps.store.find(WORKSPACE, APP_ROW))?.events;
    const wrong = await post(
      AGENT,
      body,
      signSlackRequest(fakeSlackValue("wrong"), body, Date.now() / 1000),
    );
    expect(wrong.status).toBe(401);
    expect(before).toMatchObject({ state: "pending", checked_at: null });
    expect((await apps.store.find(WORKSPACE, APP_ROW))?.events).toEqual(before);
  });

  test("unknown agent, no app, no secret and a bad signature look the same", async () => {
    await setup;
    const body = mention();
    const answers = [
      await post(crypto.randomUUID(), body, signed(body)),
      await post(NO_APP_AGENT, body, signed(body)),
      await post(NO_SECRET_AGENT, body, signed(body)),
      await post("not-a-uuid", body, signed(body)),
      await post(AGENT, body, {
        ...signed(body),
        "X-Slack-Signature": `v0=${"0".repeat(64)}`,
      }),
      await post(AGENT, body),
    ];
    const shape = (answer: (typeof answers)[number]) => ({
      status: answer.status,
      error: { ...answer.json.error, request_id: "-" },
      headers: [...answer.headers.keys()].sort(),
    });
    const first = shape(answers[0] as (typeof answers)[number]);
    expect(first.status).toBe(401);
    for (const answer of answers) expect(shape(answer)).toEqual(first);
    expect(inbox.rows.size).toBe(0);
  });

  test("a body over 256 KiB is refused before the signature is checked; 70 KiB is stored", async () => {
    await setup;
    const before = receives.count;
    const huge = mention(undefined, "x".repeat(256 * 1024));
    const refused = await post(AGENT, huge, signed(huge));
    expect(refused.status).toBe(413);
    expect(receives.count).toBe(before);

    const large = mention("Ev0LARGE", "y".repeat(70 * 1024));
    const stored = await post(AGENT, large, signed(large));
    expect(stored.status).toBe(200);
    expect(inbox.rows.get(`${APP_ID}|Ev0LARGE`)?.status).toBe("received");
  });

  test("a request with a bad signature takes no room in the limiter", async () => {
    await setup;
    const limited = appWith(
      serviceWith(
        slackEventsGateOf({
          slackEventsLimits: async () => ({
            globalPerMinute: 1,
            agentPerMinute: 1,
            botPerMinute: 1,
          }),
        }),
      ),
    );
    const forged = mention();
    for (let i = 0; i < 5; i++) {
      const wrong = signSlackRequest(
        fakeSlackValue("wrong"),
        forged,
        Math.floor(Date.now() / 1000),
      );
      expect((await limited(AGENT, forged, wrong)).status).toBe(401);
    }
    expect((await limited(AGENT, forged)).status).toBe(401);
    const first = mention();
    expect((await limited(AGENT, first, signed(first))).status).toBe(200);
    const second = mention();
    const over = await limited(AGENT, second, signed(second));
    expect(over.status).toBe(429);
    expect(over.headers.get("Retry-After")).not.toBeNull();
  });

  test("another bot's posts past 120 a minute leave the same agent's person mention below 429", async () => {
    await setup;
    const limited = appWith(
      serviceWith(
        slackEventsGateOf({
          slackEventsLimits: async () => ({
            globalPerMinute: 1000,
            agentPerMinute: 600,
            botPerMinute: 120,
          }),
        }),
      ),
    );
    const post = (event: Record<string, unknown>) => {
      const body = JSON.stringify(
        slackEventEnvelope({
          appId: APP_ID,
          teamId: TEAM,
          event: {
            type: "app_mention",
            text: "<@U0ROUTEBOT> status",
            channel: "C0CHAN",
            ts: "1761300000.000200",
            ...event,
          },
        }),
      );
      return limited(AGENT, body, signed(body));
    };
    const statuses = new Map<number, number>();
    for (let i = 0; i < 1200; i++) {
      const { status } = await post({
        user: "U0OTHERBOT",
        bot_id: "B0OTHER",
        app_id: "A0OTHERAPP",
      });
      statuses.set(status, (statuses.get(status) ?? 0) + 1);
    }
    expect(Object.fromEntries(statuses)).toEqual({ 200: 120, 429: 1080 });
    expect((await post({ user: "U0PERSON" })).status).toBe(200);
    // This app's own posts come back with its bot id and stay with people's.
    expect(
      (await post({ user: "U0ROUTEBOT", bot_id: "B0ROUTE", app_id: APP_ID }))
        .status,
    ).toBe(200);
  });

  const userChange = (address: string) =>
    JSON.stringify(
      slackEventEnvelope({
        appId: APP_ID,
        teamId: TEAM,
        event: slackUserEvent("user_change", "U0PERSON", {
          teamId: TEAM,
          email: address,
          isRestricted: true,
        }),
      }),
    );

  test("user_change past the agent's share leaves the same agent's mention below 429, and its profile out of the log", async () => {
    await setup;
    const limited = appWith(
      serviceWith(
        slackEventsGateOf({
          slackEventsLimits: async () => ({
            globalPerMinute: 1000,
            agentPerMinute: 5,
            botPerMinute: 5,
          }),
        }),
      ),
    );
    const address = `person-${crypto.randomUUID()}@example.test`;
    const logged = logs.records.length;
    for (let i = 0; i < 50; i++) {
      const body = userChange(address);
      expect((await limited(AGENT, body, signed(body))).status).toBe(200);
    }
    const body = mention();
    expect((await limited(AGENT, body, signed(body))).status).toBe(200);
    const lines = JSON.stringify(logs.records.slice(logged));
    expect(lines).toContain('"result":"applied"');
    expect(lines).not.toContain(address);
  });

  test("every other event type is counted as before", async () => {
    await setup;
    const limited = appWith(
      serviceWith(
        slackEventsGateOf({
          slackEventsLimits: async () => ({
            globalPerMinute: 1000,
            agentPerMinute: 2,
            botPerMinute: 2,
          }),
        }),
      ),
    );
    const joined = (user: string) =>
      JSON.stringify(
        slackEventEnvelope({
          appId: APP_ID,
          teamId: TEAM,
          event: { type: "member_joined_channel", user, channel: "C0CHAN" },
        }),
      );
    for (const user of ["U0ONE", "U0TWO"]) {
      const body = joined(user);
      expect((await limited(AGENT, body, signed(body))).status).toBe(200);
    }
    const over = joined("U0THREE");
    expect((await limited(AGENT, over, signed(over))).status).toBe(429);
  });

  test("a user_change for an unknown agent is counted before its signature as before: the 1,001st in a minute is 429", async () => {
    await setup;
    const known = createSlackSigningSecrets({
      apps: { findAgentApp: (agentId) => apps.store.findAgentApp(agentId) },
      secrets: secrets.store,
    });
    await known.forAgent(AGENT);
    const limited = appWith(
      serviceWith(
        slackEventsGateOf({
          slackEventsLimits: async () => ({
            globalPerMinute: 100_000,
            agentPerMinute: 100_000,
            botPerMinute: 100_000,
          }),
        }),
        known,
      ),
    );
    const body = userChange(`person-${crypto.randomUUID()}@example.test`);
    const wrong = signSlackRequest(
      fakeSlackValue("wrong"),
      body,
      Math.floor(Date.now() / 1000),
    );
    expect((await limited(AGENT, body, wrong)).status).toBe(401);
    for (let i = 0; i < 1000; i++) {
      const unknown = await limited(crypto.randomUUID(), body, wrong);
      expect(unknown.status).toBe(401);
    }
    const over = await limited(crypto.randomUUID(), body, wrong);
    expect(over.status).toBe(429);
  });

  test("an unknown agent's 1,001st request in a minute is 429 while a known agent's signed mention passes", async () => {
    await setup;
    const reads = { count: 0 };
    const fresh = createSlackSigningSecrets({
      apps: {
        findAgentApp: (agentId) => {
          reads.count += 1;
          return apps.store.findAgentApp(agentId);
        },
      },
      secrets: secrets.store,
      // Stale at once: the known agent's secret is read again on each event.
      ttlMs: 0,
    });
    await fresh.forAgent(AGENT);
    const limited = appWith(
      serviceWith(
        slackEventsGateOf({
          slackEventsLimits: async () => ({
            globalPerMinute: 100_000,
            agentPerMinute: 100_000,
            botPerMinute: 100_000,
          }),
        }),
        fresh,
      ),
    );
    const body = mention();
    const readsBefore = reads.count;
    for (let i = 0; i < 1000; i++) {
      const unknown = await limited(crypto.randomUUID(), body, signed(body));
      expect(unknown.status).toBe(401);
    }
    expect(reads.count - readsBefore).toBe(1000);
    const over = await limited(crypto.randomUUID(), body, signed(body));
    expect(over.status).toBe(429);
    expect(reads.count - readsBefore).toBe(1000);
    const known = mention();
    expect((await limited(AGENT, known, signed(known))).status).toBe(200);
  });

  test("a signed event answers 503 while the limits cannot be read", async () => {
    await setup;
    const unread = appWith(
      serviceWith(
        slackEventsGateOf({
          slackEventsLimits: async () => {
            throw new InstallationConfigUnavailableError(null);
          },
        }),
      ),
    );
    const body = mention();
    expect((await unread(AGENT, body, signed(body))).status).toBe(503);
  });

  test("Slack's retries of one event answer 200, leave one row and log why at warn", async () => {
    await setup;
    const body = mention("Ev0RETRY");
    const statuses = [];
    const logged = logs.records.length;
    for (const [num, reason] of [
      [undefined, undefined],
      ["1", "http_timeout"],
      ["2", "Bearer xoxb-not-a-reason"],
      ["3", "customer_private_message"],
    ]) {
      statuses.push(
        (
          await post(AGENT, body, {
            ...signed(body),
            ...(num ? { "X-Slack-Retry-Num": num } : {}),
            ...(reason ? { "X-Slack-Retry-Reason": reason } : {}),
          })
        ).status,
      );
    }
    expect(statuses).toEqual([200, 200, 200, 200]);
    expect(
      [...inbox.rows.keys()].filter((key) => key.endsWith("|Ev0RETRY")),
    ).toHaveLength(1);
    expect(
      logs.records
        .slice(logged)
        .filter((record) => record.message === "Slack event received")
        .map(({ level, fields }) => [
          level,
          fields?.retry_num,
          fields?.retry_reason,
        ]),
    ).toEqual([
      ["info", null, null],
      ["warn", 1, "http_timeout"],
      ["warn", 2, null],
      ["warn", 3, null],
    ]);
  });

  test("a refused request logs Slack's retry headers too", async () => {
    const body = mention("Ev0REFUSED");
    const logged = logs.records.length;
    const refused = await post(AGENT, body, {
      ...signSlackRequest(
        fakeSlackValue("wrong"),
        body,
        Math.floor(Date.now() / 1000),
      ),
      "X-Slack-Retry-Num": "3",
      "X-Slack-Retry-Reason": "http_error",
    });
    expect(refused.status).toBe(401);
    expect(
      logs.records
        .slice(logged)
        .filter((record) => record.message === "Slack event refused")
        .map(({ level, fields }) => [
          level,
          fields?.retry_num,
          fields?.retry_reason,
        ]),
    ).toEqual([["warn", 3, "http_error"]]);
  });

  test("a signed body that is not JSON is 400", async () => {
    const body = "{not json";
    expect((await post(AGENT, body, signed(body))).status).toBe(400);
  });

  test("a storage failure answers 503 so Slack sends it again", async () => {
    const unavailable = appWith({
      async receive() {
        throw Object.assign(new Error("canceling statement"), {
          code: "57014",
        });
      },
    });
    const body = mention();
    expect((await unavailable(AGENT, body, signed(body))).status).toBe(503);
  });

  test("a database slower than the deadline answers 503 within Slack's 3 s, and the retry records once", async () => {
    await setup;
    let open = () => {};
    const slow = new Promise<void>((done) => {
      open = done;
    });
    const slowInbox = createMemorySlackInboundEventStore();
    const slowService = createSlackEventsService({
      gate: openSlackEventsGate,
      signingSecrets,
      inbox: {
        ...slowInbox.store,
        record: async (row) => {
          await slow;
          return slowInbox.store.record(row);
        },
      },
      apps: apps.store,
      identities: identities.store,
      bindings: {
        findLiveSlackChannel: async () => null,
        wasRejected: async () => false,
      },
      installs: installs.store,
      sourceMarks: createMemorySlackSourceMarkStore().store,
      mirrorEchoes: { matchMirrorEcho: async () => "no_candidate" },
      people: people.store,
      searchPasses: { seal: async () => "sealed" },
    });
    const slowPost = appWith(slowService);
    const body = mention("Ev0SLOWDB");
    const logged = logs.records.length;
    const started = performance.now();
    const first = await slowPost(AGENT, body, signed(body));
    const took = performance.now() - started;
    expect(first.status).toBe(503);
    expect(first.headers.get("Retry-After")).toBe("1");
    expect(took).toBeGreaterThanOrEqual(SLACK_EVENTS_ACK_DEADLINE_MS - 50);
    expect(took).toBeLessThan(3000);
    expect(
      logs.records
        .slice(logged)
        .filter(({ message }) => message === "Slack event deferred to retry")
        .map(({ level, fields }) => [
          level,
          fields?.event_id,
          fields?.team_id,
          fields?.step,
        ]),
    ).toEqual([["warn", "Ev0SLOWDB", TEAM, "record"]]);
    // The late write commits; Slack's retry finds it and answers 200.
    open();
    await Bun.sleep(5);
    const retry = await slowPost(AGENT, body, {
      ...signed(body),
      "X-Slack-Retry-Num": "1",
      "X-Slack-Retry-Reason": "http_error",
    });
    expect(retry.status).toBe(200);
    expect(slowInbox.rows.size).toBe(1);
  });

  test("no secret, signature or message text reaches a log line or an answer", async () => {
    await setup;
    const body = mention("Ev0LEAK");
    const headers = signed(body);
    await post(AGENT, body, headers);
    const written = [
      ...logs.records.map((record) => JSON.stringify(record)),
      ...responses,
    ].join("\n");
    expect(logs.records.length).toBeGreaterThan(0);
    for (const value of [
      signingSecret,
      headers["X-Slack-Signature"] ?? "missing",
      TEXT,
    ]) {
      expect(written).not.toContain(value);
    }
  });
});
