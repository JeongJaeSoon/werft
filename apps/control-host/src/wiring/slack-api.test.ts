import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { SlackApiError } from "@werft-ai/chat-slack";
import type * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { formatTraceparent } from "@werft-ai/observability";
import { createOtelTracer } from "@werft-ai/observability/otel";
import {
  callerFor,
  type DeletionRecord,
  SecretKey,
  type SurfaceInboundEventInput,
  type SurfaceInboundEventStore,
} from "@werft-ai/platform";
import { slackEventEnvelope } from "@werft-ai/testkit/fakes/slack";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  attemptToolsRefusal,
  inboxWithRequestTrace,
  type SlackServicesStageDeps,
  slackEventsStores,
  slackRemovalStores,
  wireSlackServices,
} from "./slack-api.ts";

const tracer = createOtelTracer({
  serviceName: "werft-api-test",
  sampler: { kind: "always_on", ratio: 1 },
  exporter: {
    export: (_batch, done) => done({ code: 0 }),
    shutdown: async () => {},
  },
});

const EVENT: SurfaceInboundEventInput = {
  workspaceId: crypto.randomUUID(),
  agentId: crypto.randomUUID(),
  slackAppId: crypto.randomUUID(),
  teamId: "T0ACME",
  appId: "A0NOTES",
  eventId: "Ev1",
  eventType: "app_mention",
  eventSubtype: null,
  eventTime: null,
  status: "received",
  payload: { type: "event_callback" },
  conversationKey: null,
};

function recording() {
  const recorded: SurfaceInboundEventInput[] = [];
  // The route only records through it; the claim side is the slack role's.
  const inbox = inboxWithRequestTrace({
    seen: async () => false,
    record: async (event: SurfaceInboundEventInput) => {
      recorded.push(event);
      return "recorded" as const;
    },
  } as unknown as SurfaceInboundEventStore);
  return { inbox, recorded };
}

describe("the events route's inbox", () => {
  test("records an event under the request span with that span's traceparent", async () => {
    const { inbox, recorded } = recording();
    const traceparent = await tracer.withSpan(
      "POST /v1/slack/events/:agent_id",
      { kind: "server" },
      async (span) => {
        await inbox.record(EVENT);
        return formatTraceparent(span.context);
      },
    );
    expect(recorded).toEqual([{ ...EVENT, traceContext: traceparent }]);
  });

  test("records an event with no request span as it came", async () => {
    const { inbox, recorded } = recording();
    await inbox.record(EVENT);
    expect(recorded).toEqual([EVENT]);
    expect(recorded[0]).not.toHaveProperty("traceContext");
  });
});

describe("the events service's stores", () => {
  test("write the record of a message deleted in Slack to the store they are given", async () => {
    const client = await migratedPGlite();
    const workspaceId = crypto.randomUUID();
    const at = { teamId: "T0ACME", channelId: "C0ONE", ts: "1700000000.0001" };
    // A message Werft answered; the rows it names are not under test.
    await client.exec("SET session_replication_role = replica");
    await client.query(
      `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id, channel_id, ts, kind, conversation_turn_id)
       VALUES ($1, $2, $3, $4, $5, 'mention', $6)`,
      [
        workspaceId,
        crypto.randomUUID(),
        at.teamId,
        at.channelId,
        at.ts,
        crypto.randomUUID(),
      ],
    );
    const written: DeletionRecord[] = [];
    const { sourceMarks } = slackEventsStores(
      drizzle(client, { schema: tables }) as unknown as schema.Database,
      {
        write: async (record) => {
          written.push(record);
          return "stored";
        },
        list: async () => [],
        read: async () => "",
      },
      SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
    );
    await sourceMarks?.markDeleted({ workspaceId, ...at, at: new Date() });
    expect(written).toMatchObject([
      { kind: "slack_message_deleted", ts: at.ts },
    ]);
    await client.close();
  });
});

describe("the stores an app is removed by", () => {
  test("write the record of a removal, by Slack's event or in the console, to the store they are given", async () => {
    const client = await migratedPGlite();
    const workspaceId = crypto.randomUUID();
    const slackAppId = crypto.randomUUID();
    const byEvent = { appId: "A0EVENT", teamId: "T0ACME" };
    const installs = [crypto.randomUUID(), crypto.randomUUID()] as const;
    // The workspace the rows name is not under test.
    await client.exec(`SET session_replication_role = replica;
      INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id, client_id, redirect_url)
      VALUES ('${slackAppId}', '${workspaceId}', 'agent', gen_random_uuid(), 'created', 'A0CONSOLE', '1.2', 'https://console.example/cb');
      INSERT INTO slack_installations (id, workspace_id, app_id, team_id, bot_user_id, status, verified_at)
      VALUES ('${installs[0]}', '${workspaceId}', '${byEvent.appId}', '${byEvent.teamId}', 'U0ONE', 'verified', now()),
        ('${installs[1]}', '${workspaceId}', 'A0CONSOLE', '${byEvent.teamId}', 'U0TWO', 'verified', now());`);
    // Nothing waits for the write, so the test waits for its call.
    let next = Promise.withResolvers<DeletionRecord>();
    const stores = slackRemovalStores(
      drizzle(client, { schema: tables }) as unknown as schema.Database,
      SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
      {
        write: async (record) => {
          next.resolve(record);
          return "stored";
        },
        list: async () => [],
        read: async () => "",
      },
    );

    await stores.installs.revokeInstallation(byEvent);
    expect(await next.promise).toMatchObject({
      kind: "slack_install_removed",
      installation_id: installs[0],
    });

    next = Promise.withResolvers();
    await stores.apps.deleteApp({
      workspaceId,
      slackAppId,
      actor: null,
    });
    expect(await next.promise).toMatchObject({
      kind: "slack_install_removed",
      installation_id: installs[1],
    });
    await client.close();
  });
});

test("a session's place decides what its attempt fetches, but for the repositories of one that brings back what the session held, until it takes a turn", async () => {
  const client = await migratedPGlite();
  const sessionId = crypto.randomUUID();
  const refusal = attemptToolsRefusal(
    drizzle(client, { schema: tables }) as unknown as schema.Database,
    async () => ({ refused: "shared_tools_channel_off", shared: true }),
  );
  const restoring = { sessionId, attemptId: "att-now" };
  const both = async () => [
    await refusal(restoring, "repository"),
    await refusal(restoring, "packages"),
  ];
  const OFF = "shared_tools_channel_off";
  expect(await both()).toEqual([OFF, OFF]);
  // The session and the attempt the turn names are not under test.
  await client.exec("SET session_replication_role = replica");
  const ran = (sequence: number, attemptId: string) =>
    client.query(
      `INSERT INTO turns (session_id, sequence, message, status, attempt_id)
       VALUES ($1, $2, 'go', 'completed', $3)`,
      [sessionId, sequence, attemptId],
    );
  await ran(1, "att-before");
  expect(await both()).toEqual([null, OFF]);
  await ran(2, restoring.attemptId);
  expect(await both()).toEqual([OFF, OFF]);
  await client.close();
});

describe("the wired channel lookup", () => {
  async function lookup(
    ids: string[],
    channelInfo: () => Promise<unknown>,
    bindings: object,
  ) {
    const workspaceId = crypto.randomUUID();
    const allow = async () => ({ outcome: "allow" });
    // Only what the lookup reaches; the rest of the stage is never touched.
    const stage = wireSlackServices({
      access: {
        authorization: { authorize: allow, decide: allow },
        channelMembers: { isMember: async () => false },
      },
      appStore: {
        findForAgent: async () => ({
          id: crypto.randomUUID(),
          workspaceId,
          appId: "A0NOTES",
          state: "created",
        }),
      },
      secrets: () => ({ get: async () => "a bot's" }),
      config: { tokens: {}, api: {} },
      welcome: { finalize: async () => {} },
      inbox: {},
      botApi: { channelInfo },
      bindings,
    } as unknown as SlackServicesStageDeps);
    const caller = callerFor(
      {
        kind: "user",
        id: crypto.randomUUID(),
        workspace_id: workspaceId,
        role: "owner",
        scopes: [],
      },
      { kind: "web" },
      crypto.randomUUID(),
    );
    return (
      await stage.channels.lookupSlackChannels(caller, crypto.randomUUID(), {
        ids,
      })
    ).items;
  }

  test.each([
    // A public channel Slack does not find was deleted.
    ["gone", true],
    // A private one the bot was taken out of hides from it just the same.
    ["left", undefined],
    ["stale", undefined],
    ["unchanged", undefined],
  ] as const)(
    "a channel Slack does not find, whose binding is then %s: said to be deleted, %p",
    async (binding, deleted) => {
      const installationId = crypto.randomUUID();
      const asked: unknown[][] = [];
      const items = await lookup(
        ["C0ONE"],
        async () => {
          throw new SlackApiError(
            "conversations.info",
            "channel_not_found",
            true,
          );
        },
        {
          list: async () => [{ channelId: "C0ONE", installationId }],
          channelNotFound: async (...about: unknown[]) => {
            asked.push(about);
            return binding;
          },
        },
      );
      expect(items.map((item) => item.deleted)).toEqual([deleted]);
      expect(asked).toEqual([[installationId, "C0ONE", expect.any(Number)]]);
    },
  );

  test("of the archived channels whose names are withheld, the home binding's is said to be archived", async () => {
    const items = await lookup(
      ["C0HOME", "C0OTHER"],
      async () => ({ name: "closed", is_private: true, is_archived: true }),
      {
        list: async () => [
          { channelId: "C0OTHER", home: false },
          { channelId: "C0HOME", home: true },
        ],
      },
    );
    const withheld = { name: "unknown", state: "unknown" } as const;
    expect(items).toEqual([
      { id: "C0HOME", ...withheld, archived: true },
      { id: "C0OTHER", ...withheld },
    ]);
  });
});

describe("the wired events service", () => {
  test("records an event it receives under the request span with that span's traceparent", async () => {
    const recorded: SurfaceInboundEventInput[] = [];
    // Only what the events service reaches for an event that is dropped
    // before any store call; the rest of the stage is never touched.
    const stage = wireSlackServices({
      access: {},
      appStore: {
        markEventsReceived: async () => {},
        setEventsUnlessVerified: async () => {},
      },
      secrets: () => ({}),
      config: { tokens: {}, api: {} },
      welcome: { finalize: async () => {} },
      inbox: {
        seen: async () => false,
        record: async (event: SurfaceInboundEventInput) => {
          recorded.push(event);
          return "recorded" as const;
        },
      },
    } as unknown as SlackServicesStageDeps);
    const app = {
      workspaceId: crypto.randomUUID(),
      slackAppId: crypto.randomUUID(),
      appId: "A0NOTES",
    };
    // Another app's id: dropped as app_mismatch, and still recorded.
    const body = slackEventEnvelope({
      appId: "A0OTHER",
      teamId: "T0ACME",
      event: { type: "app_mention", user: "U0PERSON", text: "hi" },
      eventTime: Math.floor(Date.now() / 1000),
    });
    const traceparent = await tracer.withSpan(
      "POST /v1/slack/events/:agent_id",
      { kind: "server" },
      async (span) => {
        await stage.events.receiveEnvelope({
          agentId: crypto.randomUUID(),
          app,
          body,
        });
        return formatTraceparent(span.context);
      },
    );
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      status: "dropped",
      traceContext: traceparent,
    });
  });
});
