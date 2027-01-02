import { beforeAll, describe, expect, test } from "bun:test";
import {
  SLACK_CHANNEL_THREAD_TS,
  SLACK_INBOUND_EVENT_TYPES,
  scopesForRole,
} from "@werft-ai/contracts";
import type {
  SurfaceBindingRecord,
  SurfacePersonKind,
} from "@werft-ai/platform";
import { callerFor } from "@werft-ai/platform";
import {
  signSlackRequest,
  slackEventEnvelope,
  slackUserEvent,
} from "@werft-ai/testkit/fakes/slack";
import { createSlackChannelGuests } from "./slack-channel-guests.ts";
import {
  createSlackEventsService,
  createSlackSigningSecrets,
  verifySlackSignature,
} from "./slack-events-service.ts";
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
} from "./testing/slack-fakes.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const AGENT = "019a0000-0000-7000-8000-0000000000c1";
const OTHER_AGENT = "019a0000-0000-7000-8000-0000000000c2";
const BARE_AGENT = "019a0000-0000-7000-8000-0000000000c3";
const APP_ROW = "019a0000-0000-7000-8000-0000000000d1";
const APP_ID = "A0EVENTS1";
const TEAM = "T0EVENTS";
const BOT_USER = "U0EVENTSBOT";
const NOW = new Date("2026-10-24T10:00:00.000Z");
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000);

function world(
  options: {
    linkTo?: string;
    withSecret?: boolean;
    ackDeadlineMs?: number;
    /** The channel work was moved to. */
    codeChannel?: string;
    /** Whether the agent answers DMs; on when unset. */
    dm?: "on" | "off";
    // Each call of the method waits for this before it reaches the store.
    hold?: {
      seen?: Promise<void>;
      record?: Promise<void>;
      resolve?: Promise<void>;
    };
  } = {},
) {
  const secrets = createMemorySecretStore();
  const agents = new Map(
    [AGENT, OTHER_AGENT, BARE_AGENT].map((id) => [
      id,
      {
        id,
        workspaceId: WORKSPACE,
        name: "Notes",
        slug: "notes",
        role: "Writes notes",
        active: true,
      },
    ]),
  );
  const apps = createMemorySlackAppStore({ secrets, agents });
  apps.seed({
    id: APP_ROW,
    workspaceId: WORKSPACE,
    kind: "agent",
    agentId: AGENT,
    state: "created",
    appId: APP_ID,
    clientId: "1.1",
    redirectUrl: "https://console.example/cb",
    createdByTokenUser: "U0ISSUER",
    createdAt: NOW,
    updatedAt: NOW,
  });
  const signingSecret = fakeSlackValue("signing");
  if (options.withSecret !== false) {
    secrets.write(
      {
        workspaceId: WORKSPACE,
        owner: { kind: "slack_app", id: APP_ROW },
        purpose: "slack_signing_secret",
      },
      signingSecret,
    );
  }
  const lookups = { findAgentApp: 0 };
  const counted = {
    findAgentApp: (agentId: string) => {
      lookups.findAgentApp += 1;
      return apps.store.findAgentApp(agentId);
    },
  };
  let clock = NOW;
  const installs = createMemorySlackInstallStore({ now: () => clock });
  const identities = createMemoryAgentIdentityStore(installs.installations);
  const inbox = createMemorySlackInboundEventStore();
  const marks = createMemorySlackSourceMarkStore();
  const people = createMemorySlackPeopleKindStore(() => clock.getTime());
  const accountsSeen: unknown[] = [];
  const signingSecrets = createSlackSigningSecrets({
    apps: counted,
    secrets: secrets.store,
    now: () => clock.getTime(),
  });
  const pendingChannels = new Set<string>();
  const leftChannels = new Set<string>();
  const goneChannels = new Set<string>();
  const readyChannels = new Map<string, "public_channel" | "private_channel">();
  const rejectedChannels = new Set<string>();
  const echoes: unknown[] = [];
  /** The thread of the work each message is of, for an emoji that stops. */
  const workThreads = new Map<string, string>();
  const bells: Record<string, unknown>[] = [];
  const held = options.hold ?? {};
  const service = createSlackEventsService({
    gate: openSlackEventsGate,
    signingSecrets,
    inbox: {
      ...inbox.store,
      seen: async (...args) => {
        await held.seen;
        return inbox.store.seen(...args);
      },
      record: async (row) => {
        await held.record;
        return inbox.store.record(row);
      },
    },
    ...(options.ackDeadlineMs === undefined
      ? {}
      : { ackDeadlineMs: options.ackDeadlineMs }),
    codeChannels: {
      isOpen: async (_app, channelId) => channelId === options.codeChannel,
    },
    apps: apps.store,
    identities: {
      ...identities.store,
      resolveSlackEvent: async (...args) => {
        await held.resolve;
        return identities.store.resolveSlackEvent(...args);
      },
    },
    installs: installs.store,
    sourceMarks: marks.store,
    emoji: {
      stopThread: async ({ ts }) => workThreads.get(ts) ?? null,
      tellWhenDone: async (bell) => void bells.push(bell),
    },
    mirrorEchoes: {
      matchMirrorEcho: async (echo) => {
        echoes.push(echo);
        return "no_candidate";
      },
    },
    people: people.store,
    accountsSeen: (seen) => {
      accountsSeen.push(seen);
      return Promise.resolve();
    },
    searchPasses: {
      seal: async (agentId, value) => `${agentId}:${value.length}`,
    },
    bindings: {
      findLiveSlackChannel: async (_installationId, channelId) => {
        const kind = readyChannels.get(channelId);
        if (leftChannels.has(channelId)) {
          return {
            status: "left",
            channelKind: "private_channel",
          } as SurfaceBindingRecord;
        }
        if (goneChannels.has(channelId)) {
          return {
            status: "gone",
            channelKind: "public_channel",
          } as SurfaceBindingRecord;
        }
        if (pendingChannels.has(channelId)) {
          return {
            status: "pending_approval",
            channelKind: "private_channel",
          } as SurfaceBindingRecord;
        }
        return kind === undefined
          ? null
          : ({ status: "ready", channelKind: kind } as SurfaceBindingRecord);
      },
      wasRejected: async (_installationId, channelId) =>
        rejectedChannels.has(channelId),
      ensureDmBinding: async () =>
        ({ mode: options.dm ?? "on" }) as SurfaceBindingRecord,
    },
    now: () => clock,
  });

  async function install() {
    await installs.store.recordInstallation({
      workspaceId: WORKSPACE,
      appId: APP_ID,
      teamId: TEAM,
      botUserId: BOT_USER,
    });
    await identities.store.link({
      principal: callerFor(
        {
          kind: "user",
          id: crypto.randomUUID(),
          workspace_id: WORKSPACE,
          role: "owner",
          scopes: [...scopesForRole("owner")],
        },
        { kind: "web" },
        crypto.randomUUID(),
      ),
      workspaceId: WORKSPACE,
      agentId: options.linkTo ?? AGENT,
      key: { appId: APP_ID, teamId: TEAM },
      credentialRef: `slack_app:${APP_ROW}/slack_bot_token`,
    });
  }

  function signed(
    body: string,
    options: { at?: number; secret?: string; agentId?: string } = {},
  ) {
    const headers = signSlackRequest(
      options.secret ?? signingSecret,
      body,
      options.at ?? NOW_SECONDS,
    );
    return {
      agentId: options.agentId ?? AGENT,
      rawBody: new TextEncoder().encode(body),
      timestamp: headers["X-Slack-Request-Timestamp"] ?? null,
      signature: headers["X-Slack-Signature"] ?? null,
    };
  }

  const event = (
    fields: Record<string, unknown>,
    envelope: Partial<{
      appId: string;
      teamId: string;
      eventId: string;
      eventTime: number;
    }> = {},
  ) =>
    JSON.stringify(
      slackEventEnvelope({
        appId: envelope.appId ?? APP_ID,
        teamId: envelope.teamId ?? TEAM,
        event: fields,
        eventTime: envelope.eventTime ?? NOW_SECONDS,
        ...(envelope.eventId ? { eventId: envelope.eventId } : {}),
      }),
    );

  return {
    service,
    echoes,
    workThreads,
    bells,
    signingSecrets,
    inbox,
    marks,
    people,
    accountsSeen,
    installs,
    identities,
    apps,
    secrets,
    lookups,
    pendingChannels,
    leftChannels,
    goneChannels,
    readyChannels,
    rejectedChannels,
    install,
    signed,
    event,
    signingSecret,
    advance(ms: number) {
      clock = new Date(clock.getTime() + ms);
    },
  };
}

const MENTION = {
  type: "app_mention",
  user: "U0PERSON",
  text: "hello",
  channel: "C0CHAN",
  ts: "1761300000.000100",
};

describe("verifySlackSignature", () => {
  test("checks the HMAC before the clock", () => {
    const body = new TextEncoder().encode("{}");
    const secret = fakeSlackValue("signing");
    const old = signSlackRequest(secret, "{}", NOW_SECONDS - 301);
    expect(
      verifySlackSignature({
        signingSecret: secret,
        timestamp: old["X-Slack-Request-Timestamp"] ?? null,
        signature: old["X-Slack-Signature"] ?? null,
        rawBody: body,
        nowSeconds: NOW_SECONDS,
      }),
    ).toBe("stale");
    expect(
      verifySlackSignature({
        signingSecret: fakeSlackValue("other"),
        timestamp: old["X-Slack-Request-Timestamp"] ?? null,
        signature: old["X-Slack-Signature"] ?? null,
        rawBody: body,
        nowSeconds: NOW_SECONDS,
      }),
    ).toBe("bad_signature");
  });
});

describe("Slack events service", () => {
  test("a bad, old, future or missing signature is refused and stores nothing", async () => {
    const w = world();
    await w.install();
    const body = w.event(MENTION);
    const refused = [
      w.signed(body, { secret: fakeSlackValue("wrong") }),
      w.signed(body, { at: NOW_SECONDS - 301 }),
      w.signed(body, { at: NOW_SECONDS + 301 }),
      { ...w.signed(body), signature: null },
      { ...w.signed(body), timestamp: null },
    ];
    for (const request of refused) {
      expect(await w.service.receive(request)).toEqual({
        kind: "unauthorized",
      });
    }
    expect(w.inbox.rows.size).toBe(0);
    expect(w.inbox.calls.record).toBe(0);
    expect(
      (await w.service.receive(w.signed(body, { at: NOW_SECONDS - 300 }))).kind,
    ).toBe("ack");
  });

  test("an event is stored with its search pass sealed, and with none where it has none of its own", async () => {
    const w = world();
    await w.install();
    w.readyChannels.set("C0CHAN", "public_channel");
    w.pendingChannels.add("G0WAIT");
    const pass = `mock-action-${crypto.randomUUID()}`;
    const sent = [
      { ...MENTION, action_token: pass },
      {
        type: "message",
        user: "U0PERSON",
        text: "hi",
        channel: "D0DM",
        channel_type: "im",
        ts: "1761300000.000200",
        action_token: pass,
        assistant_thread: { action_token: pass },
      },
      // A channel waiting for approval: only its place is kept.
      { ...MENTION, channel: "G0WAIT", action_token: pass },
      // Nothing to seal, though one is somewhere in it.
      { ...MENTION, ts: "1761300000.000300", nested: [{ action_token: pass }] },
    ];
    for (const fields of sent)
      await w.service.receive(w.signed(w.event(fields)));
    for (let left = sent.length; left > 0; left -= 1) {
      for (const claim of await w.inbox.store.claim({
        limit: 10,
        leaseMs: 60_000,
        maxAttempts: 1,
      })) {
        expect(
          await w.inbox.store.fail(claim, { retryInMs: 0, maxAttempts: 1 }),
        ).toBe("failed");
      }
    }
    const kept = [...w.inbox.rows.values()].map((row) =>
      row.status === "dropped" ? null : row.payload,
    );
    expect(kept).toHaveLength(sent.length);
    expect(JSON.stringify(kept)).not.toContain(pass);
    expect(JSON.stringify(kept)).not.toContain("action_token");
    const sealed = `${AGENT}:${pass.length}`;
    expect(kept.map((payload) => payload?.search_pass)).toEqual([
      sealed,
      sealed,
      undefined,
      undefined,
    ]);
  });

  test("url_verification answers the challenge only when signed", async () => {
    const w = world();
    const body = JSON.stringify({
      token: "legacy",
      challenge: "challenge-value",
      type: "url_verification",
    });
    expect(
      await w.service.receive(
        w.signed(body, { secret: fakeSlackValue("wrong") }),
      ),
    ).toEqual({ kind: "unauthorized" });
    expect(await w.service.receive(w.signed(body))).toEqual({
      kind: "challenge",
      challenge: "challenge-value",
    });
  });

  test("the first signed callback verifies a pending or failed subscription once", async () => {
    const w = world();
    await w.install();
    const events = async () =>
      (await w.apps.store.find(WORKSPACE, APP_ROW))?.events;
    await w.apps.store.setEvents(WORKSPACE, APP_ROW, {
      state: "failed",
      checked_at: null,
      error: "events_registration_failed",
    });
    expect(
      (
        await w.service.receive(
          w.signed(w.event(MENTION), { secret: fakeSlackValue("wrong") }),
        )
      ).kind,
    ).toBe("unauthorized");
    expect((await events())?.state).toBe("failed");

    await w.service.receive(w.signed(w.event(MENTION, { eventId: "Ev0A" })));
    expect(await events()).toEqual({
      state: "verified",
      checked_at: NOW.toISOString(),
      url: null,
      last_received_at: NOW.toISOString(),
    });
    w.advance(60_000);
    await w.service.receive(w.signed(w.event(MENTION, { eventId: "Ev0B" })));
    expect((await events())?.checked_at).toBe(NOW.toISOString());
  });

  test.each([...SLACK_INBOUND_EVENT_TYPES, "an_event_not_known_here"])(
    "the first event verifies the app, signed alone: %s",
    async (type) => {
      const w = world();
      await w.install();
      const state = async () =>
        (await w.apps.store.find(WORKSPACE, APP_ROW))?.events?.state;
      await w.apps.store.registerEventsUrl(
        WORKSPACE,
        APP_ROW,
        "https://werft.example.test/events",
        NOW.toISOString(),
      );
      const body = w.event(
        type === "user_change" || type === "team_join"
          ? slackUserEvent(type, "U0PERSON", {
              teamId: TEAM,
              email: `person-${crypto.randomUUID()}@example.test`,
            })
          : { ...MENTION, type },
      );
      await w.service.receive(
        w.signed(body, { secret: fakeSlackValue("wrong") }),
      );
      expect(await state()).toBe("pending");
      await w.service.receive(w.signed(body));
      expect(await state()).toBe("verified");
    },
  );

  test("each signed request marks when the app was last reached, at most once a minute, and never moves its state", async () => {
    const w = world();
    await w.install();
    const events = async () =>
      (await w.apps.store.find(WORKSPACE, APP_ROW))?.events;
    await w.service.receive(
      w.signed(w.event(MENTION), { secret: fakeSlackValue("wrong") }),
    );
    expect((await events())?.last_received_at).toBeUndefined();

    const challenge = JSON.stringify({
      challenge: "challenge-value",
      type: "url_verification",
    });
    await w.service.receive(w.signed(challenge));
    expect(await events()).toEqual({
      state: "verified",
      checked_at: NOW.toISOString(),
      url: null,
      last_received_at: NOW.toISOString(),
    });
    w.advance(30_000);
    await w.service.receive(w.signed(w.event(MENTION, { eventId: "Ev0M1" })));
    expect((await events())?.last_received_at).toBe(NOW.toISOString());
    w.advance(31_000);
    // A signed body that is not an event still says Slack got through.
    expect((await w.service.receive(w.signed("{not json"))).kind).toBe(
      "bad_request",
    );
    expect(await events()).toEqual({
      state: "verified",
      checked_at: NOW.toISOString(),
      url: null,
      last_received_at: new Date(NOW.getTime() + 61_000).toISOString(),
    });
  });

  test("no app, no secret or an unknown agent answer as a bad signature; misses are not cached", async () => {
    const w = world({ withSecret: false });
    const body = w.event(MENTION);
    const uuids = [AGENT, BARE_AGENT, crypto.randomUUID()];
    for (const agentId of [...uuids, "not-a-uuid"]) {
      expect(await w.service.receive(w.signed(body, { agentId }))).toEqual({
        kind: "unauthorized",
      });
    }
    expect(w.lookups.findAgentApp).toBe(uuids.length);
    await w.service.receive(w.signed(body));
    expect(w.lookups.findAgentApp).toBe(4);
  });

  test("a found secret is cached until the app changes or the TTL passes", async () => {
    const w = world();
    await w.install();
    await w.service.receive(w.signed(w.event(MENTION)));
    await w.service.receive(w.signed(w.event(MENTION)));
    expect(w.lookups.findAgentApp).toBe(1);
    w.signingSecrets.invalidate(AGENT);
    await w.service.receive(w.signed(w.event(MENTION)));
    expect(w.lookups.findAgentApp).toBe(2);
    w.advance(61_000);
    await w.service.receive(
      w.signed(w.event(MENTION), { at: NOW_SECONDS + 61 }),
    );
    expect(w.lookups.findAgentApp).toBe(3);
  });

  test("the same event_id three times is one row", async () => {
    const w = world();
    await w.install();
    const body = w.event(MENTION, { eventId: "Ev0SAME" });
    const results = [];
    for (let i = 0; i < 3; i += 1) {
      results.push(await w.service.receive(w.signed(body)));
    }
    expect(
      results.map((result) => (result.kind === "ack" ? result.result : null)),
    ).toEqual(["recorded", "duplicate", "duplicate"]);
    expect(w.inbox.rows.size).toBe(1);
    const row = [...w.inbox.rows.values()][0];
    expect(row?.status).toBe("received");
    expect(row && "conversationKey" in row ? row.conversationKey : null).toBe(
      `${APP_ROW}:C0CHAN:1761300000.000100`,
    );
    expect(row && "payload" in row ? row.payload?.token : "none").toBe(
      undefined,
    );
  });

  test("`!restart` put to the agent is recorded as a stop; unmentioned in a channel, from a bot or any other command, it is not", async () => {
    const w = world();
    await w.install();
    const said = [
      { text: `<@${BOT_USER}> !restart` },
      {
        type: "message",
        channel: "D0DM",
        channel_type: "im",
        text: "!restart",
      },
      { type: "message", text: "!restart" },
      { text: `<@${BOT_USER}> !restart the server` },
      { text: `<@${BOT_USER}> !status` },
    ];
    for (const [i, extra] of said.entries()) {
      await w.service.receive(
        w.signed(w.event({ ...MENTION, ...extra }, { eventId: `Ev0RE${i}` })),
      );
    }
    expect(
      [...w.inbox.rows.values()].map((row) =>
        "stopWord" in row ? row.stopWord : undefined,
      ),
    ).toEqual([true, true, undefined, undefined, undefined]);
  });

  test("a stop word alone, its mention aside, is recorded as one; any other post is not", async () => {
    const w = world();
    await w.install();
    const said = [
      `<@${BOT_USER}> 멈춰!`,
      "stop",
      "stop the build",
      `<@${BOT_USER}> hello`,
    ];
    for (const [i, text] of said.entries()) {
      await w.service.receive(
        w.signed(w.event({ ...MENTION, text }, { eventId: `Ev0STOP${i}` })),
      );
    }
    expect(
      [...w.inbox.rows.values()].map((row) =>
        "stopWord" in row ? row.stopWord : undefined,
      ),
    ).toEqual([true, true, undefined, undefined]);
  });

  test("all said in a code channel, and its stop, is kept as one conversation", async () => {
    const w = world({ codeChannel: "C0CODE" });
    await w.install();
    w.readyChannels.set("C0CODE", "public_channel");
    const said = [
      { ...MENTION, channel: "C0CODE", type: "message", text: "and the docs" },
      { ...MENTION, channel: "C0CODE", thread_ts: "1761300000.000050" },
      {
        type: "agent_session_stopped",
        channel: "C0CODE",
        thread_ts: "1761300000.000050",
        user: "U0PRESSER",
        streaming_message_ts: [],
        event_ts: "1761300001.000100",
      },
    ];
    for (const [i, fields] of said.entries()) {
      await w.service.receive(
        w.signed(w.event(fields, { eventId: `Ev0CODE${i}` })),
      );
    }
    const keys = [...w.inbox.rows.values()].map((row) =>
      "conversationKey" in row ? row.conversationKey : undefined,
    );
    expect(keys).toEqual(
      said.map(() => `${APP_ROW}:C0CODE:${SLACK_CHANNEL_THREAD_TS}`),
    );
  });

  test("Slack's own stop button on a thread is kept for its thread, and is a stop", async () => {
    const w = world();
    await w.install();
    await w.service.receive(
      w.signed(
        w.event(
          {
            type: "agent_session_stopped",
            channel: "C0STOP",
            thread_ts: "1782234671.392669",
            user: "U0PRESSER",
            streaming_message_ts: [],
            event_ts: "1783536983.783769",
          },
          { eventId: "Ev0STOPBUTTON" },
        ),
      ),
    );
    expect([...w.inbox.rows.values()]).toMatchObject([
      {
        status: "received",
        stopWord: true,
        conversationKey: `${APP_ROW}:C0STOP:1782234671.392669`,
      },
    ]);
  });

  describe("an emoji on a message", () => {
    const POST = "1761300000.000100";
    const reaction = (over: Record<string, unknown> = {}) => ({
      type: "reaction_added",
      user: "U0PERSON",
      reaction: "robot_face",
      item: { type: "message", channel: "C0CHAN", ts: POST },
      item_user: "U0WRITER",
      event_ts: "1761300050.000200",
      ...over,
    });
    const received = async (event: Record<string, unknown>) => {
      const w = world();
      await w.install();
      w.workThreads.set(POST, "1761300000.000001");
      const answer = await w.service.receive(w.signed(w.event(event)));
      return { answer, rows: [...w.inbox.rows.values()], bells: w.bells };
    };

    test.each([
      "robot_face",
      "mag",
      "memo",
      "pencil",
      "robot_face::skin-tone-2",
      "memo::skin-tone-6",
    ])("%s asks: kept for its message", async (name) => {
      const { answer, rows } = await received(reaction({ reaction: name }));
      expect(answer).toMatchObject({ kind: "ack", result: "recorded" });
      expect(rows).toMatchObject([
        {
          status: "received",
          eventType: "reaction_added",
          conversationKey: `${APP_ROW}:C0CHAN:${POST}`,
          payload: { event: reaction({ reaction: name }) },
        },
      ]);
    });

    test.each([
      ["with no meaning", { reaction: "tada" }],
      ["for a yes, which answers nothing", { reaction: "+1" }],
      ["for a no", { reaction: "-1", item_user: BOT_USER }],
      ["of a check mark", { reaction: "white_check_mark" }],
      ["of the statuses the agent shows", { reaction: "eyes" }],
      ["put on by the agent itself", { user: BOT_USER }],
      ["put on by Slack", { user: "USLACK" }],
      ["put on by no one Slack names", { user: undefined }],
      ["on a message of the agent's own", { item_user: BOT_USER }],
      ["on a message of no person's", { item_user: undefined }],
      ["on a file", { item: { type: "file", file: "F0FILE" } }],
      [
        "that stops, on a message no work is of",
        {
          reaction: "octagonal_sign",
          item: { type: "message", channel: "C0CHAN", ts: "1761300000.000900" },
        },
      ],
      ["taken off", { type: "reaction_removed" }],
    ] as const)("one %s leaves no ask behind", async (_name, over) => {
      const { answer, rows, bells } = await received(reaction(over));
      expect(answer.kind).toBe("ack");
      expect(bells).toEqual([]);
      expect(rows.filter((row) => row.status === "received")).toEqual([]);
      if (!("type" in over)) expect(rows).toEqual([]);
    });

    test("one that stops work is kept as Slack's own stop of the work's thread", async () => {
      const { rows } = await received(
        reaction({ reaction: "octagonal_sign", item_user: BOT_USER }),
      );
      expect(rows).toMatchObject([
        {
          status: "received",
          stopWord: true,
          eventType: "agent_session_stopped",
          conversationKey: `${APP_ROW}:C0CHAN:1761300000.000001`,
          payload: {
            event: {
              type: "agent_session_stopped",
              channel: "C0CHAN",
              thread_ts: "1761300000.000001",
              user: "U0PERSON",
              emoji: true,
            },
          },
        },
      ]);
    });

    test.each([["U0WRITER"], [BOT_USER], [undefined]])(
      "a bell on a message of %p is kept as its person's wish, and as no event",
      async (writer) => {
        const { answer, rows, bells } = await received(
          reaction({ reaction: "bell", item_user: writer }),
        );
        expect(answer).toMatchObject({ kind: "ack", result: "ignored" });
        expect(rows).toEqual([]);
        expect(bells).toEqual([
          {
            workspaceId: WORKSPACE,
            teamId: TEAM,
            channelId: "C0CHAN",
            agentId: AGENT,
            ts: POST,
            slackUserId: "U0PERSON",
          },
        ]);
      },
    );

    test.each([
      ["the agent", { user: BOT_USER }],
      ["Slack", { user: "USLACK" }],
      ["no one, taken off", { type: "reaction_removed" }],
    ])("a bell of %s is no one's wish", async (_name, over) => {
      const { bells } = await received(reaction({ reaction: "bell", ...over }));
      expect(bells).toEqual([]);
    });

    test("one in a channel the agent left is not kept", async () => {
      const w = world();
      await w.install();
      w.leftChannels.add("C0CHAN");
      await w.service.receive(w.signed(w.event(reaction())));
      await w.service.receive(
        w.signed(w.event(reaction({ reaction: "bell" }))),
      );
      expect(w.inbox.rows.size).toBe(0);
      expect(w.bells).toEqual([]);
    });
  });

  test("the verified-envelope entry records what the HTTP path records", async () => {
    const overHttp = world();
    await overHttp.install();
    const direct = world();
    await direct.install();
    const body = overHttp.event(MENTION, { eventId: "Ev0ENTRY" });
    const app = { workspaceId: WORKSPACE, slackAppId: APP_ROW, appId: APP_ID };
    const viaEntry = await direct.service.receiveEnvelope({
      agentId: AGENT,
      app,
      body: JSON.parse(body),
    });
    expect(viaEntry).toEqual(
      await overHttp.service.receive(overHttp.signed(body)),
    );
    expect(viaEntry).toMatchObject({ kind: "ack", result: "recorded" });
    expect([...direct.inbox.rows.values()]).toEqual([
      ...overHttp.inbox.rows.values(),
    ]);
    expect(
      await direct.service.receiveEnvelope({
        agentId: AGENT,
        app,
        body: undefined,
      }),
    ).toEqual({ kind: "bad_request" });
  });

  test("a store slower than the deadline answers unavailable, records nothing, and the retry records once", async () => {
    let open = () => {};
    const seen = new Promise<void>((done) => {
      open = done;
    });
    const w = world({ ackDeadlineMs: 20, hold: { seen } });
    await w.install();
    const body = w.event(MENTION, { eventId: "Ev0SLOWSEEN" });
    expect(await w.service.receive(w.signed(body))).toEqual({
      kind: "unavailable",
      step: "seen",
      eventId: "Ev0SLOWSEEN",
      teamId: TEAM,
    });
    open();
    await Bun.sleep(5);
    expect(w.inbox.calls.record).toBe(0);
    expect(await w.service.receive(w.signed(body))).toMatchObject({
      kind: "ack",
      result: "recorded",
    });
    expect(w.inbox.rows.size).toBe(1);
  });

  test("a record that commits after the deadline is found by Slack's retry", async () => {
    let open = () => {};
    const record = new Promise<void>((done) => {
      open = done;
    });
    const w = world({ ackDeadlineMs: 20, hold: { record } });
    await w.install();
    const body = w.event(MENTION, { eventId: "Ev0SLOWRECORD" });
    expect(await w.service.receive(w.signed(body))).toMatchObject({
      kind: "unavailable",
      step: "record",
    });
    open();
    await Bun.sleep(5);
    expect(w.inbox.rows.size).toBe(1);
    expect(await w.service.receive(w.signed(body))).toMatchObject({
      kind: "ack",
      result: "duplicate",
    });
    expect(w.inbox.rows.size).toBe(1);
  });

  test("past the deadline no later store call starts, even inside classification", async () => {
    let open = () => {};
    const resolve = new Promise<void>((done) => {
      open = done;
    });
    const w = world({ ackDeadlineMs: 20, hold: { resolve } });
    await w.install();
    const body = w.event(DELETED, { eventId: "Ev0SLOWRESOLVE" });
    expect(await w.service.receive(w.signed(body))).toMatchObject({
      kind: "unavailable",
      step: "classify",
    });
    open();
    await Bun.sleep(5);
    expect(w.marks.deleted.size).toBe(0);
    expect(w.inbox.calls.record).toBe(0);
  });

  test("a 70 KiB event is stored", async () => {
    const w = world();
    await w.install();
    const body = w.event({ ...MENTION, text: "x".repeat(70 * 1024) });
    expect(body.length).toBeGreaterThan(70 * 1024);
    const result = await w.service.receive(w.signed(body));
    expect(result).toMatchObject({ kind: "ack", result: "recorded" });
    expect(w.inbox.rows.size).toBe(1);
  });

  test("another app, another team or another agent is dropped with its reason", async () => {
    const w = world({ linkTo: OTHER_AGENT });
    await w.install();
    const cases = [
      [w.event(MENTION, { appId: "A0OTHER" }), "app_mismatch"],
      [w.event(MENTION, { teamId: "T0OTHER" }), "not_installed"],
      [w.event(MENTION), "agent_mismatch"],
    ] as const;
    for (const [body, reason] of cases) {
      expect(await w.service.receive(w.signed(body))).toMatchObject({
        kind: "ack",
        result: "recorded",
        status: "dropped",
        reason,
      });
    }
    expect(w.inbox.rows.size).toBe(3);
    for (const row of w.inbox.rows.values()) {
      expect(row.status).toBe("dropped");
      expect("payload" in row).toBe(false);
    }
    const [body] = cases[0];
    expect(await w.service.receive(w.signed(body))).toMatchObject({
      result: "duplicate",
    });
    expect(w.inbox.rows.size).toBe(3);
  });

  test("the app's own events with a matching team are received", async () => {
    const w = world();
    await w.install();
    expect(await w.service.receive(w.signed(w.event(MENTION)))).toMatchObject({
      status: "received",
    });
  });

  test("events other than messages pass the bot rules: joins, leaves and the Home tab opening are received", async () => {
    const w = world();
    await w.install();
    w.readyChannels.set("C0CHAN", "public_channel");
    const cases = [
      { type: "member_joined_channel", user: BOT_USER, channel: "C0CHAN" },
      { type: "member_left_channel", user: BOT_USER, channel: "G0CHAN" },
      { type: "channel_left", channel: "C0CHAN" },
      { type: "group_left", channel: "G0CHAN" },
      {
        type: "app_home_opened",
        user: "U0P",
        channel: "D0HOME",
        tab: "home",
      },
    ] as const;
    for (const fields of cases) {
      const result = await w.service.receive(w.signed(w.event(fields)));
      expect(result).toMatchObject({ kind: "ack", status: "received" });
      expect(result.kind === "ack" ? result.reason : null).toBeUndefined();
    }
  });

  // Slack's message event shape for an instruction this app posts under its
  // sender's name.
  const OWN_MIRROR = {
    type: "message",
    subtype: "bot_message",
    channel: "C0CHAN",
    ts: "1.3",
    thread_ts: "1.1",
    bot_id: "B0OWN",
    app_id: APP_ID,
    username: "Mina Park (웹 콘솔)",
    text: "Run it",
  };
  const SLACKBOT_DM = {
    type: "message",
    channel: "D0SLACKBOT",
    channel_type: "im",
    user: "USLACK",
    ts: "1.4",
    text: "You were removed from #private by <@U0PERSON>.",
  };

  // Off the table below: which app a post names when the event and its bot
  // profile disagree, or only the profile names one.
  test("the event's own app_id wins over its bot profile, and a profile alone still names this app", async () => {
    const w = world();
    await w.install();
    w.readyChannels.set("C0CHAN", "public_channel");
    w.identities.allowedBots.set(AGENT, ["U0REVIEW"]);
    const cases = [
      [
        { ...OWN_MIRROR, app_id: "A0OTHER", bot_profile: { app_id: APP_ID } },
        "bot_message",
      ],
      [
        { ...OWN_MIRROR, app_id: undefined, bot_profile: { app_id: APP_ID } },
        "own_bot_user",
      ],
    ] as const;
    for (const [fields, reason] of cases) {
      expect(await w.service.receive(w.signed(w.event(fields)))).toMatchObject({
        status: "dropped",
        reason,
      });
    }
  });

  test("a dropped row keeps who posted it and its subtypes, never text, blocks or files", async () => {
    const w = world();
    await w.install();
    const body = {
      blocks: [{ type: "section", text: { type: "mrkdwn", text: "Run it" } }],
      attachments: [{ text: "Run it" }],
      files: [{ id: "F0FILE", name: "notes.txt" }],
    };
    const cases = [
      [
        { ...OWN_MIRROR, ...body },
        {
          bot_id: "B0OWN",
          app_id: APP_ID,
          subtype: "bot_message",
        },
      ],
      [{ ...SLACKBOT_DM, ...body }, { user: "USLACK" }],
      [
        {
          type: "message",
          subtype: "message_changed",
          channel: "C0CHAN",
          ts: "1.5",
          message: {
            subtype: "tombstone",
            text: "This message was deleted.",
            user: "U0P",
          },
          previous_message: { text: "secret plan", user: "U0P" },
        },
        { subtype: "message_changed", message: { subtype: "tombstone" } },
      ],
      [
        { type: "reaction_removed", user: "U0P", reaction: "eyes" },
        { user: "U0P" },
      ],
    ] as const;
    for (const [fields] of cases) {
      await w.service.receive(w.signed(w.event(fields)));
    }
    const rows = [...w.inbox.rows.values()];
    expect(rows.map((row) => row.status)).toEqual([
      "dropped",
      "dropped",
      "dropped",
      "dropped",
    ]);
    expect(
      rows.map((row) => (row.status === "dropped" ? row.dropFields : null)),
    ).toEqual(cases.map(([, kept]) => kept));
    for (const row of rows) {
      expect("payload" in row).toBe(false);
      expect(JSON.stringify(row)).not.toContain("Run it");
      expect(JSON.stringify(row)).not.toContain("secret plan");
      expect(JSON.stringify(row)).not.toContain("notes.txt");
      expect(JSON.stringify(row)).not.toContain("웹 콘솔");
    }
  });

  test("a dropped row keeps a message's metadata type and a mirror's correlation id, never the rest of its payload", async () => {
    const w = world();
    await w.install();
    const correlation = "019a0000-0000-7000-8000-0000000000c1";
    const cases = [
      [
        {
          ...OWN_MIRROR,
          metadata: {
            event_type: "werft_input_mirror",
            event_payload: { correlation_id: correlation, note: "Run it" },
          },
        },
        { event_type: "werft_input_mirror", correlation_id: correlation },
      ],
      // Another type's payload is never read.
      [
        {
          ...OWN_MIRROR,
          ts: "1.4",
          metadata: {
            event_type: "task_created",
            event_payload: { correlation_id: correlation, title: "Run it" },
          },
        },
        { event_type: "task_created" },
      ],
      // Not an id: the type alone.
      [
        {
          ...OWN_MIRROR,
          ts: "1.5",
          metadata: {
            event_type: "werft_input_mirror",
            event_payload: { correlation_id: "Run it" },
          },
        },
        { event_type: "werft_input_mirror" },
      ],
      [{ ...OWN_MIRROR, ts: "1.6" }, undefined],
    ] as const;
    for (const [fields] of cases) {
      await w.service.receive(w.signed(w.event(fields)));
    }
    const rows = [...w.inbox.rows.values()];
    expect(
      rows.map((row) =>
        row.status === "dropped" ? row.dropFields.metadata : null,
      ),
    ).toEqual(cases.map(([, kept]) => kept));
    for (const row of rows) {
      expect(JSON.stringify(row)).not.toContain("Run it");
    }
    // Only the post that names a mirror's request is matched, by its id.
    expect(w.echoes).toEqual([
      {
        workspaceId: WORKSPACE,
        slackAppId: APP_ROW,
        correlationId: correlation,
        channelId: "C0CHAN",
        ts: "1.3",
      },
    ]);
  });

  test("a person's message carrying a mirror's metadata is never matched", async () => {
    const w = world();
    await w.install();
    w.readyChannels.set("C0CHAN", "public_channel");
    await w.service.receive(
      w.signed(
        w.event({
          ...MENTION,
          metadata: {
            event_type: "werft_input_mirror",
            event_payload: {
              correlation_id: "019a0000-0000-7000-8000-0000000000c1",
            },
          },
        }),
      ),
    );
    expect(w.echoes).toEqual([]);
  });

  test("another agent's bot of this Werft install is dropped, even when the allow list still names it", async () => {
    const w = world();
    await w.install();
    w.readyChannels.set("C0CHAN", "public_channel");
    // Another agent's app, in another workspace of the same install.
    await w.installs.store.recordInstallation({
      workspaceId: crypto.randomUUID(),
      appId: "A0WRITER",
      teamId: TEAM,
      botUserId: "U0WRITER",
    });
    w.identities.allowedBots.set(AGENT, ["U0WRITER", "U0REVIEW", BOT_USER]);
    const writer = { user: "U0WRITER", bot_id: "B0WRITER" };
    const cases = [
      [{ ...MENTION, ...writer }, "dropped", "werft_agent_bot"],
      // The agent's own bot is blocked too, under its own reason.
      [
        { ...MENTION, user: BOT_USER, bot_id: "B0OWN" },
        "dropped",
        "own_bot_user",
      ],
      [
        {
          type: "message",
          channel: "C0CHAN",
          ts: "1.1",
          text: `<@${BOT_USER}> hi`,
          ...writer,
        },
        "dropped",
        "werft_agent_bot",
      ],
      // A bot outside Werft on the list still goes on.
      [
        { ...MENTION, user: "U0REVIEW", bot_id: "B0REVIEW" },
        "received",
        undefined,
      ],
    ] as const;
    for (const [fields, status, reason] of cases) {
      const result = await w.service.receive(w.signed(w.event(fields)));
      expect(result).toMatchObject({ kind: "ack", status });
      expect(result.kind === "ack" ? result.reason : null).toBe(reason);
    }
  });

  // The text these tests look for is a word, not digits: an event id is
  // random hex, and a digit run can turn up in one.
  test("in a channel waiting for approval, talk is dropped unread and a mention is kept without its text, files or blocks", async () => {
    const w = world();
    await w.install();
    w.pendingChannels.add("G0WAIT");
    const talk = await w.service.receive(
      w.signed(
        w.event({
          type: "message",
          user: "U0P",
          text: "the launch code is swordfish",
          channel: "G0WAIT",
          channel_type: "group",
          ts: "1.1",
        }),
      ),
    );
    expect(talk).toMatchObject({
      status: "dropped",
      reason: "channel_pending_approval",
    });
    for (const [type, text] of [
      ["app_mention", `<@${BOT_USER}> the launch code is swordfish`],
      ["message", `hey <@${BOT_USER}> the launch code is swordfish`],
    ] as const) {
      const mention = await w.service.receive(
        w.signed(
          w.event({
            type,
            user: "U0P",
            text,
            channel: "G0WAIT",
            channel_type: "group",
            ts: "1.2",
            thread_ts: "1.1",
            files: [{ id: "F1", name: "secret.txt" }],
            blocks: [{ type: "rich_text" }],
            attachments: [{ text: "secret" }],
          }),
        ),
      );
      expect(mention).toMatchObject({ status: "received" });
    }
    const kept = [...w.inbox.rows.values()].flatMap((row) =>
      row.status === "received" ? [row] : [],
    );
    expect(kept).toHaveLength(2);
    for (const row of kept) {
      const event = (row.payload as { event: Record<string, unknown> }).event;
      expect(Object.keys(event).sort()).toEqual([
        "channel",
        "channel_type",
        "text",
        "text_withheld",
        "thread_ts",
        "ts",
        "type",
        "user",
      ]);
      expect(event.text).toBe(`<@${BOT_USER}>`);
      expect(JSON.stringify(row.payload)).not.toContain("swordfish");
      expect(JSON.stringify(row.payload)).not.toContain("secret");
    }
  });

  test("in a channel waiting for approval, an allowed bot's mention keeps its bot id", async () => {
    const w = world();
    await w.install();
    w.identities.allowedBots.set(AGENT, ["U0REVIEW"]);
    w.pendingChannels.add("G0WAIT");
    const mention = await w.service.receive(
      w.signed(
        w.event({
          type: "app_mention",
          user: "U0REVIEW",
          bot_id: "B0REVIEW",
          text: `<@${BOT_USER}> the launch code is swordfish`,
          channel: "G0WAIT",
          channel_type: "group",
          ts: "1.2",
          thread_ts: "1.1",
        }),
      ),
    );
    expect(mention).toMatchObject({ status: "received" });
    const [row] = [...w.inbox.rows.values()].flatMap((item) =>
      item.status === "received" ? [item] : [],
    );
    const event = (row?.payload as { event: Record<string, unknown> }).event;
    expect(event.bot_id).toBe("B0REVIEW");
    expect(event.text).toBe(`<@${BOT_USER}>`);
    // Said on the row, so no edit of the message puts its text there.
    expect(event.text_withheld).toBe(true);
  });

  test("in a channel waiting for approval, a user whose id begins with the bot's is not a mention of it", async () => {
    const w = world();
    await w.install();
    w.pendingChannels.add("G0WAIT");
    const talk = await w.service.receive(
      w.signed(
        w.event({
          type: "message",
          user: "U0P",
          text: `hey <@${BOT_USER}X> the launch code is swordfish`,
          channel: "G0WAIT",
          channel_type: "group",
          ts: "1.2",
          thread_ts: "1.1",
        }),
      ),
    );
    expect(talk).toMatchObject({
      status: "dropped",
      reason: "channel_pending_approval",
    });
    expect(
      [...w.inbox.rows.values()].filter((row) => row.status === "received"),
    ).toHaveLength(0);
  });

  test("a channel made private or public is kept without its text, even while its binding waits for approval", async () => {
    // Both must reach the binding and the channel's sessions, not be dropped
    // as message_subtype.
    const w = world();
    await w.install();
    w.readyChannels.set("C0CHAN", "public_channel");
    w.pendingChannels.add("G0WAIT");
    for (const [subtype, channel, channelType, ts] of [
      ["channel_convert_to_private", "C0CHAN", "group", "1.1"],
      ["channel_convert_to_public", "G0WAIT", "channel", "1.2"],
    ] as const) {
      const outcome = await w.service.receive(
        w.signed(
          w.event({
            type: "message",
            subtype,
            user: "U0P",
            text: "made this channel private: the launch code is swordfish",
            channel,
            channel_type: channelType,
            ts,
          }),
        ),
      );
      expect(outcome).toMatchObject({ status: "received" });
    }
    const kept = [...w.inbox.rows.values()].flatMap((row) =>
      row.status === "received"
        ? [(row.payload as { event: Record<string, unknown> }).event]
        : [],
    );
    expect(
      kept.map((event) => [event.channel, event.subtype, event.text]),
    ).toEqual([
      ["C0CHAN", "channel_convert_to_private", ""],
      ["G0WAIT", "channel_convert_to_public", ""],
    ]);
    expect(JSON.stringify([...w.inbox.rows.values()])).not.toContain(
      "swordfish",
    );
  });

  test("a pending channel changes nothing for a DM, another channel, or once it is approved", async () => {
    const w = world();
    await w.install();
    w.pendingChannels.add("G0WAIT");
    for (const fields of [
      { type: "message", user: "U0P", channel: "D0DM", channel_type: "im" },
      {
        type: "message",
        user: "U0P",
        channel: "C0OTHER",
        channel_type: "channel",
      },
    ]) {
      expect(
        await w.service.receive(
          w.signed(w.event({ ...fields, text: "hi", ts: "1.1" })),
        ),
      ).toMatchObject({ status: "received" });
    }
    w.pendingChannels.delete("G0WAIT");
    w.readyChannels.set("G0WAIT", "private_channel");
    const result = await w.service.receive(
      w.signed(
        w.event({
          type: "message",
          user: "U0P",
          text: "hi",
          channel: "G0WAIT",
          ts: "1.3",
        }),
      ),
    );
    expect(result).toMatchObject({ status: "received" });
  });

  test("a channel the bot left drops every message and mention, with no text kept, whatever channel_type says", async () => {
    const w = world();
    await w.install();
    w.leftChannels.add("G0GONE");
    for (const [type, channelType] of [
      ["message", "group"],
      ["message", "channel"],
      ["app_mention", undefined],
    ] as const) {
      const outcome = await w.service.receive(
        w.signed(
          w.event({
            type,
            user: "U0P",
            text: `<@${BOT_USER}> the launch code is swordfish`,
            channel: "G0GONE",
            ...(channelType === undefined ? {} : { channel_type: channelType }),
            ts: "1.1",
          }),
        ),
      );
      expect(outcome).toMatchObject({
        status: "dropped",
        reason: "channel_left",
      });
    }
    expect(JSON.stringify([...w.inbox.rows.values()])).not.toContain(
      "swordfish",
    );
  });

  test("a private channel keeps no text unless a ready private binding holds it: rejected and unbound are dropped, bound as public is kept without text", async () => {
    const w = world();
    await w.install();
    w.readyChannels.set("G0PUBLIC", "public_channel");
    w.readyChannels.set("G0OK", "private_channel");
    const outcomes: Record<string, unknown> = {};
    for (const channel of ["G0REJECTED", "G0PUBLIC", "G0OK"]) {
      outcomes[channel] = await w.service.receive(
        w.signed(
          w.event({
            type: "message",
            user: "U0P",
            text: "the launch code is swordfish",
            channel,
            channel_type: "group",
            ts: "1.1",
          }),
        ),
      );
    }
    expect(outcomes.G0REJECTED).toMatchObject({
      status: "dropped",
      reason: "channel_pending_approval",
    });
    // Kept without its text, so the handler can still demote the binding.
    expect(outcomes.G0PUBLIC).toMatchObject({ status: "received" });
    const stored = [...w.inbox.rows.values()].flatMap((row) =>
      row.status === "received" &&
      (row.payload as { event: { channel: string } }).event.channel ===
        "G0PUBLIC"
        ? [row.payload]
        : [],
    );
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored[0])).not.toContain("swordfish");
    expect(outcomes.G0OK).toMatchObject({ status: "received" });

    w.rejectedChannels.add("G0REJECTED");
    const mention = await w.service.receive(
      w.signed(
        w.event({
          type: "app_mention",
          user: "U0P",
          text: `<@${BOT_USER}> the launch code is swordfish`,
          channel: "G0REJECTED",
          ts: "1.2",
        }),
      ),
    );
    expect(mention).toMatchObject({ status: "received" });
    // A channel the bot was just invited to has no binding yet: its first
    // mention keeps the text the invite handler's binding will need.
    await w.service.receive(
      w.signed(
        w.event({
          type: "app_mention",
          user: "U0P",
          text: `<@${BOT_USER}> summarize this incident`,
          channel: "C0NEW",
          ts: "1.3",
        }),
      ),
    );
    const texts = [...w.inbox.rows.values()].flatMap((row) =>
      row.status === "received" ? [JSON.stringify(row.payload)] : [],
    );
    expect(texts.some((text) => text.includes("summarize this incident"))).toBe(
      true,
    );
    const kept = [...w.inbox.rows.values()].flatMap((row) =>
      row.status === "received" &&
      (row.payload as { event: { channel: string } }).event.channel ===
        "G0REJECTED"
        ? [row.payload]
        : [],
    );
    expect(kept).toHaveLength(1);
    expect(JSON.stringify(kept[0])).not.toContain("swordfish");
  });

  test("channel archive, rename and delete events are received for the handler, whatever the binding", async () => {
    const w = world();
    await w.install();
    w.readyChannels.set("C0LIFE", "public_channel");
    for (const fields of [
      { type: "channel_archive", channel: "C0LIFE", user: "U0P" },
      { type: "channel_unarchive", channel: "C0LIFE", user: "U0P" },
      { type: "group_archive", channel: "G0LIFE" },
      { type: "group_unarchive", channel: "G0LIFE" },
      {
        type: "channel_rename",
        channel: { id: "C0LIFE", name: "renamed", created: 1 },
      },
      {
        type: "group_rename",
        channel: { id: "G0LIFE", name: "renamed", created: 1 },
      },
      { type: "channel_deleted", channel: "C0LIFE" },
      { type: "group_deleted", channel: "G0LIFE" },
    ]) {
      expect(
        await w.service.receive(
          w.signed(
            w.event(fields, { eventId: `Ev${fields.type.replace("_", "")}` }),
          ),
        ),
      ).toMatchObject({ status: "received", result: "recorded" });
    }
    // A deleted channel's own lifecycle events still reach the handler.
    w.goneChannels.add("C0GONE");
    expect(
      await w.service.receive(
        w.signed(
          w.event(
            { type: "channel_unarchive", channel: "C0GONE" },
            { eventId: "EvUnarchiveGone" },
          ),
        ),
      ),
    ).toMatchObject({ status: "received" });
  });

  test("a channel Slack deleted drops every message and mention, with no text kept", async () => {
    const w = world();
    await w.install();
    w.goneChannels.add("C0GONE");
    for (const [type, channelType] of [
      ["message", "channel"],
      ["app_mention", undefined],
    ] as const) {
      const outcome = await w.service.receive(
        w.signed(
          w.event({
            type,
            user: "U0P",
            text: `<@${BOT_USER}> the launch code is swordfish`,
            channel: "C0GONE",
            ...(channelType === undefined ? {} : { channel_type: channelType }),
            ts: "1.1",
          }),
        ),
      );
      expect(outcome).toMatchObject({
        status: "dropped",
        reason: "channel_gone",
      });
    }
    expect(JSON.stringify([...w.inbox.rows.values()])).not.toContain(
      "swordfish",
    );
  });

  test("app_uninstalled and tokens_revoked revoke the install", async () => {
    for (const fields of [
      { type: "app_uninstalled" },
      { type: "tokens_revoked", tokens: { bot: [BOT_USER] } },
    ]) {
      const w = world();
      await w.install();
      const result = await w.service.receive(w.signed(w.event(fields)));
      expect(result).toMatchObject({ status: "processed" });
      expect(w.installs.installations.get(`${APP_ID}|${TEAM}`)?.status).toBe(
        "revoked",
      );
      expect(await w.service.receive(w.signed(w.event(MENTION)))).toMatchObject(
        { status: "dropped", reason: "installation_revoked" },
      );
    }
  });

  test("an uninstall sent before the last install verified leaves that install", async () => {
    const w = world();
    await w.install();
    const late = await w.service.receive(
      w.signed(
        w.event({ type: "app_uninstalled" }, { eventTime: NOW_SECONDS - 60 }),
      ),
    );
    expect(late).toMatchObject({ status: "processed" });
    expect(w.installs.installations.get(`${APP_ID}|${TEAM}`)?.status).toBe(
      "verified",
    );
  });

  test("tokens_revoked for user tokens only leaves the install", async () => {
    const w = world();
    await w.install();
    const result = await w.service.receive(
      w.signed(
        w.event({ type: "tokens_revoked", tokens: { oauth: ["U0PERSON"] } }),
      ),
    );
    expect(result).toMatchObject({ reason: "user_tokens_only" });
    expect(w.installs.installations.get(`${APP_ID}|${TEAM}`)?.status).toBe(
      "verified",
    );
  });

  test("a failed inbox write throws, so Slack sends the event again", async () => {
    const w = world();
    await w.install();
    w.inbox.faults.record = 1;
    const body = w.event(MENTION);
    await expect(w.service.receive(w.signed(body))).rejects.toThrow();
    expect(await w.service.receive(w.signed(body))).toMatchObject({
      result: "recorded",
    });
  });

  test("a signed body that is not an envelope is a bad request", async () => {
    const w = world();
    const callback = JSON.parse(w.event(MENTION));
    const { team_id: _, ...noTeam } = callback;
    for (const body of [
      "not json",
      "[]",
      JSON.stringify({ type: 3 }),
      JSON.stringify(noTeam),
      JSON.stringify({ ...callback, event_id: "E".repeat(65) }),
      JSON.stringify({ ...callback, event: undefined }),
      JSON.stringify({ ...callback, event: { ...callback.event, user: 7 } }),
    ]) {
      expect(await w.service.receive(w.signed(body))).toEqual({
        kind: "bad_request",
      });
    }
    expect(
      await w.service.receive(
        w.signed(JSON.stringify({ type: "app_rate_limited" })),
      ),
    ).toEqual({ kind: "ack", result: "ignored" });
  });
});

// Slack's documented shapes: an edit, a delete, and the tombstone a parent
// with replies becomes when it is deleted.
// Every message the bot rules judge, in a ready public channel or a DM: who
// sent it, what the allow list holds, how it names the agent, and its shape.
const SENDERS = {
  person: { user: "U0PERSON" },
  own_reply: { user: BOT_USER, bot_id: "B0OWN" },
  own_mirror: {
    subtype: "bot_message",
    bot_id: "B0OWN",
    app_id: APP_ID,
    username: "Mina Park (웹 콘솔)",
  },
  slackbot: { user: "USLACK" },
  allowed_bot: { user: "U0REVIEW", bot_id: "B0REVIEW" },
  unlisted_bot: { user: "U0STRANGER", bot_id: "B0STRANGER" },
  // Another app's post under a borrowed name: no user to allow.
  nameless_bot: {
    subtype: "bot_message",
    bot_id: "B0OTHER",
    app_id: "A0OTHER",
    username: "Mina Park (웹 콘솔)",
  },
};
const ALLOW_LISTS = {
  empty: [],
  lists_it: ["U0REVIEW", BOT_USER],
  others_only: ["U0OTHERBOT"],
};
const MENTIONS = {
  none: { type: "message", text: "done" },
  app_mention: { type: "app_mention", text: "review this" },
  plain: { type: "message", text: `<@${BOT_USER}> review this` },
  labeled: { type: "message", text: `<@${BOT_USER}|notes> review this` },
  // Another user whose id begins with the bot's.
  longer_id: { type: "message", text: `<@${BOT_USER}X> review this` },
};
const PLACES = {
  channel: { channel: "C0CHAN", channel_type: "channel" },
  im: { channel: "D0DM", channel_type: "im" },
};
// "none" leaves a sender's own subtype (a mirror's bot_message) in place.
const SUBTYPES = [
  "none",
  "thread_broadcast",
  "file_share",
  "me_message",
  "message_changed",
];

type BotRuleCase = {
  sender: string;
  allow: string;
  mention: string;
  place: string;
  subtype: string;
  thread: boolean;
  outcome: string | undefined;
};

async function everyBotRuleCase(): Promise<BotRuleCase[]> {
  const w = world();
  await w.install();
  w.readyChannels.set("C0CHAN", "public_channel");
  const out: BotRuleCase[] = [];
  for (const [allow, list] of Object.entries(ALLOW_LISTS)) {
    w.identities.allowedBots.set(AGENT, list);
    for (const [sender, from] of Object.entries(SENDERS))
      for (const [mention, said] of Object.entries(MENTIONS))
        for (const [place, where] of Object.entries(PLACES))
          for (const subtype of SUBTYPES)
            for (const thread of [false, true]) {
              const fields = {
                ...from,
                ...said,
                ...where,
                ts: "1.1",
                ...(subtype === "none" ? {} : { subtype }),
                ...(thread ? { thread_ts: "1.0" } : {}),
              };
              const result = await w.service.receive(w.signed(w.event(fields)));
              const outcome =
                result.kind === "ack"
                  ? (result.reason ?? result.status)
                  : undefined;
              out.push({
                sender,
                allow,
                mention,
                place,
                subtype,
                thread,
                outcome,
              });
            }
  }
  return out;
}

describe("what a message comes to under the bot rules, every case (94S-2931)", () => {
  let cases: BotRuleCase[] = [];
  beforeAll(async () => {
    cases = await everyBotRuleCase();
  });
  const all = () => cases;
  const BOTS = ["allowed_bot", "unlisted_bot", "nameless_bot"];

  test("seven senders, three allow lists, five mentions, two places, five subtypes, in a thread or not: 2100 cases", async () => {
    const counts: Record<string, number> = {};
    for (const c of await all()) {
      counts[String(c.outcome)] = (counts[String(c.outcome)] ?? 0) + 1;
    }
    expect(counts).toEqual({
      own_bot_user: 600,
      slackbot: 300,
      bot_allowlist_empty: 300,
      bot_not_allowed: 300,
      bot_message: 270,
      message_subtype: 84,
      received: 246,
    });
  });

  test("this app's posts and Slackbot's drop under their own reasons, whatever the allow list holds", async () => {
    const own = (await all()).filter((c) =>
      ["own_reply", "own_mirror", "slackbot"].includes(c.sender),
    );
    expect(own).toHaveLength(900);
    const wrong = own.filter(
      (c) =>
        c.outcome !== (c.sender === "slackbot" ? "slackbot" : "own_bot_user"),
    );
    expect(wrong).toEqual([]);
  });

  test("with an empty allow list no bot is heard, under bot_allowlist_empty", async () => {
    const bots = (await all()).filter(
      (c) => BOTS.includes(c.sender) && c.allow === "empty",
    );
    expect(bots).toHaveLength(300);
    expect(bots.filter((c) => c.outcome !== "bot_allowlist_empty")).toEqual([]);
  });

  test("a bot missing from a non-empty allow list is dropped as bot_not_allowed", async () => {
    const missing = (await all()).filter(
      (c) =>
        (c.sender === "unlisted_bot" && c.allow !== "empty") ||
        (c.sender === "allowed_bot" && c.allow === "others_only"),
    );
    expect(missing).toHaveLength(300);
    expect(missing.filter((c) => c.outcome !== "bot_not_allowed")).toEqual([]);
  });

  test("an allowed bot is heard only when it mentions the agent directly outside a DM; else bot_message", async () => {
    const allowed = (await all()).filter(
      (c) =>
        (c.sender === "allowed_bot" && c.allow === "lists_it") ||
        (c.sender === "nameless_bot" && c.allow !== "empty"),
    );
    expect(allowed).toHaveLength(300);
    const wrong = allowed.filter((c) => {
      const direct =
        c.sender === "allowed_bot" &&
        c.place === "channel" &&
        ["app_mention", "plain", "labeled"].includes(c.mention);
      // A file or a /me line from a bot is dropped even when it mentions.
      const shaped =
        c.mention !== "app_mention" &&
        ["file_share", "me_message", "message_changed"].includes(c.subtype);
      const expected = !direct
        ? "bot_message"
        : shaped
          ? "message_subtype"
          : "received";
      return c.outcome !== expected;
    });
    expect(wrong).toEqual([]);
  });

  test("a person's message does not depend on the allow list: only a stray subtype drops it", async () => {
    const people = (await all()).filter((c) => c.sender === "person");
    expect(people).toHaveLength(300);
    const wrong = people.filter((c) => {
      // A post with files is heard as its text is; a /me line in a thread only.
      const stray =
        c.mention !== "app_mention" &&
        (c.subtype === "message_changed" ||
          (c.subtype === "me_message" && !c.thread));
      return c.outcome !== (stray ? "message_subtype" : "received");
    });
    expect(wrong).toEqual([]);
  });
});

const EDITED = {
  type: "message",
  subtype: "message_changed",
  hidden: true,
  channel: "C0CHAN",
  channel_type: "channel",
  ts: "1792800000.000900",
  event_ts: "1792800000.000900",
  message: {
    type: "message",
    user: "U0P",
    text: "the fixed plan",
    ts: "1792800000.000100",
    edited: { user: "U0P", ts: "1792800000.000900" },
  },
  previous_message: {
    type: "message",
    user: "U0P",
    text: "the secret plan",
    ts: "1792800000.000100",
  },
};
const DELETED = {
  type: "message",
  subtype: "message_deleted",
  hidden: true,
  channel: "C0CHAN",
  channel_type: "channel",
  ts: "1792800000.000800",
  deleted_ts: "1792800000.000100",
  event_ts: "1792800000.000800",
  previous_message: {
    type: "message",
    user: "U0P",
    text: "the secret plan",
    ts: "1792800000.000100",
  },
};
const TOMBSTONE = {
  type: "message",
  subtype: "message_changed",
  hidden: true,
  channel: "D0DM",
  channel_type: "im",
  ts: "1792800000.000700",
  event_ts: "1792800000.000700",
  message: {
    type: "message",
    subtype: "tombstone",
    user: "USLACKBOT",
    hidden: true,
    text: "This message was deleted.",
    ts: "1792800000.000200",
    thread_ts: "1792800000.000200",
    reply_count: 1,
  },
  previous_message: {
    type: "message",
    user: "U0P",
    text: "the secret plan",
    ts: "1792800000.000200",
    thread_ts: "1792800000.000200",
  },
};

describe("Slack edits and deletes", () => {
  const MARK = {
    workspaceId: WORKSPACE,
    teamId: TEAM,
    channelId: "C0CHAN",
    // Slack's own time of the change (event_ts, edited.ts), not the
    // envelope's, which the world sets to NOW.
    at: new Date(1792800000 * 1000),
  };

  test("[보안] a file deleted in Slack is forgotten, whichever channel had it", async () => {
    const w = world();
    await w.install();
    const gone = w.event({
      type: "file_deleted",
      file_id: "F0GONE",
      event_ts: "1792800000.000800",
    });
    expect(await w.service.receive(w.signed(gone))).toMatchObject({
      kind: "ack",
      status: "processed",
    });
    expect(w.marks.droppedFiles).toEqual(["F0GONE"]);
    expect(w.marks.deleted.size).toBe(0);
  });

  test("a delete leaves one mark and an inbox row processed without its payload", async () => {
    const w = world();
    await w.install();
    w.readyChannels.set("C0CHAN", "public_channel");
    const reply = {
      ...DELETED,
      deleted_ts: "1792800000.000300",
      previous_message: {
        ...DELETED.previous_message,
        ts: "1792800000.000300",
        thread_ts: "1792800000.000100",
      },
    };
    const bot = {
      ...DELETED,
      deleted_ts: "1792800000.000400",
      previous_message: {
        type: "message",
        subtype: "bot_message",
        bot_id: "B0OTHER",
        text: "the secret plan",
        ts: "1792800000.000400",
      },
    };
    for (const fields of [DELETED, reply, bot]) {
      expect(await w.service.receive(w.signed(w.event(fields)))).toMatchObject({
        kind: "ack",
        result: "recorded",
        status: "processed",
      });
    }
    // Slack's retry of one event, and another event for the same delete.
    const again = w.event(DELETED, { eventId: "Ev0AGAIN" });
    expect(await w.service.receive(w.signed(again))).toMatchObject({
      result: "recorded",
    });
    expect(await w.service.receive(w.signed(again))).toMatchObject({
      result: "duplicate",
    });
    expect([...w.marks.deleted.values()]).toEqual([
      { ...MARK, ts: "1792800000.000100" },
      { ...MARK, ts: "1792800000.000300" },
      { ...MARK, ts: "1792800000.000400" },
    ]);
    const rows = [...w.inbox.rows.values()];
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      expect(row).toMatchObject({
        status: "processed",
        eventSubtype: "message_deleted",
        payload: null,
        conversationKey: null,
      });
      expect(JSON.stringify(row)).not.toContain("plan");
    }
  });

  test("a parent's tombstone is a delete, in a channel and in a DM", async () => {
    const w = world();
    await w.install();
    w.readyChannels.set("C0CHAN", "public_channel");
    const inChannel = {
      ...TOMBSTONE,
      channel: "C0CHAN",
      channel_type: "channel",
      message: { ...TOMBSTONE.message, ts: "1792800000.000500" },
    };
    for (const fields of [TOMBSTONE, inChannel]) {
      expect(await w.service.receive(w.signed(w.event(fields)))).toMatchObject({
        status: "processed",
      });
    }
    expect([...w.marks.deleted.values()]).toEqual([
      { ...MARK, channelId: "D0DM", ts: "1792800000.000200" },
      { ...MARK, ts: "1792800000.000500" },
    ]);
    expect(w.marks.edited.size).toBe(0);
    for (const row of w.inbox.rows.values()) {
      expect(row).toMatchObject({ status: "processed", payload: null });
    }
  });

  test("the echo of a progress message the agent edited is no input", async () => {
    // chat.update's own message_changed, as Slack sends it back.
    const w = world();
    await w.install();
    w.readyChannels.set("C0CHAN", "public_channel");
    const own = {
      type: "message",
      bot_id: "B0OWN",
      app_id: APP_ID,
      subtype: "bot_message",
      ts: "1792800000.000100",
      thread_ts: "1792800000.000050",
    };
    const echo = {
      ...EDITED,
      message: {
        ...own,
        text: "Step 3 of 5",
        edited: { user: "U0BOT", ts: "1792800000.000900" },
      },
      previous_message: { ...own, text: "Step 2 of 5" },
    };
    const answer = await w.service.receive(w.signed(w.event(echo)));
    // As any edit: its mark alone, the row processed without its payload.
    expect(answer).toMatchObject({ result: "recorded", status: "processed" });
    for (const row of w.inbox.rows.values()) {
      expect(row).toMatchObject({ status: "processed", payload: null });
      expect(JSON.stringify(row)).not.toContain("Step");
    }
  });

  test("an edit leaves only its mark; a change no one made is dropped as before", async () => {
    const w = world();
    await w.install();
    w.readyChannels.set("C0CHAN", "public_channel");
    expect(await w.service.receive(w.signed(w.event(EDITED)))).toMatchObject({
      status: "processed",
    });
    // A later edit whose event Slack sent at the same envelope time.
    const later = new Date((1792800000 + 60) * 1000);
    await w.service.receive(
      w.signed(
        w.event(
          {
            ...EDITED,
            message: {
              ...EDITED.message,
              edited: { user: "U0P", ts: "1792800060.000100" },
            },
          },
          { eventId: "Ev0EDIT2" },
        ),
      ),
    );
    // An unfurl or a reply count: no `edited` on the message.
    const { edited: _, ...unfurled } = EDITED.message;
    expect(
      await w.service.receive(
        w.signed(w.event({ ...EDITED, message: unfurled })),
      ),
    ).toMatchObject({ status: "dropped", reason: "message_subtype" });
    expect([...w.marks.edited.values()]).toEqual([
      { ...MARK, ts: "1792800000.000100", at: later },
    ]);
    expect(w.marks.deleted.size).toBe(0);
    for (const row of w.inbox.rows.values()) {
      expect("payload" in row ? row.payload : null).toBeNull();
    }
    expect(JSON.stringify([...w.inbox.rows.values()])).not.toContain("plan");
    expect(JSON.stringify([...w.marks.edited.values()])).not.toContain("plan");
  });

  test("a change that repeats the edit and the text a message had is no edit; another text at that time is", async () => {
    const w = world();
    await w.install();
    w.readyChannels.set("C0CHAN", "public_channel");
    const { message } = EDITED;
    const preview = { ...EDITED, previous_message: message };
    expect(
      await w.service.receive(
        w.signed(
          w.event({
            ...preview,
            message: { ...message, attachments: [{ from_url: "https://a.b" }] },
          } as never),
        ),
      ),
    ).toMatchObject({ status: "dropped", reason: "message_subtype" });
    expect(w.marks.edited.size).toBe(0);

    await w.service.receive(
      w.signed(
        w.event(
          { ...preview, message: { ...message, text: "the final plan" } },
          { eventId: "Ev0EDIT2" },
        ),
      ),
    );
    expect(w.marks.edited.size).toBe(1);
  });

  test("an edit hands its new text to the mark store, for a buffered message only, and the inbox keeps none of it", async () => {
    const w = world();
    await w.install();
    w.readyChannels.set("C0CHAN", "public_channel");
    await w.service.receive(w.signed(w.event(EDITED)));
    await w.service.receive(
      w.signed(w.event(DELETED, { eventId: "Ev0DELETE" })),
    );
    expect(w.marks.editedBodies).toEqual(["the fixed plan"]);
    for (const row of w.inbox.rows.values()) {
      expect(row).toMatchObject({ status: "processed", payload: null });
    }
  });

  const JUST_NOW = `${NOW_SECONDS - 5}.000100`;

  const ASKS = `<@${BOT_USER}> a &amp; b`;
  const DM = { channel: "D0PERSON", channel_type: "im" };
  // Handed over only when a person of the team put the message to the agent.
  for (const [name, kept, edit] of [
    ["that names the agent", ASKS, { message: { text: ASKS } }],
    [
      "that named the agent before",
      "never mind",
      { message: { text: "never mind" }, previous_message: { text: ASKS } },
    ],
    ["in a DM that is on", "the fixed plan", { ...DM, dm: "on" }],
    ["in a DM that is off", null, { ...DM, dm: "off" }],
    ["that names no agent", null, {}],
    [
      "by a person of another organization",
      null,
      { message: { text: ASKS, user_team: "T0OTHER" } },
    ],
    [
      "by a person of another organization, in a DM",
      null,
      { ...DM, dm: "on", message: { team: "T0OTHER" } },
    ],
    [
      "by a bot the agent hears",
      null,
      { bots: ["U0P"], message: { text: ASKS, bot_id: "B0OTHER" } },
    ],
  ] as [string, string | null, Record<string, unknown>][]) {
    test(`${kept === null ? "[보안] " : ""}an edit of a message still to come ${name} hands over ${kept === null ? "no text" : "the text Slack wrote"}`, async () => {
      const { dm, bots, message, previous_message, ...event } = edit;
      const w = world({
        ...(dm === undefined ? {} : { dm: dm as "on" | "off" }),
      });
      await w.install();
      if (bots !== undefined) {
        w.identities.allowedBots.set(AGENT, bots as string[]);
      }
      w.readyChannels.set("C0CHAN", "public_channel");
      await w.service.receive(
        w.signed(
          w.event({
            ...EDITED,
            ...event,
            message: {
              ...EDITED.message,
              ...(message as object),
              ts: JUST_NOW,
            },
            previous_message: {
              ...EDITED.previous_message,
              ...(previous_message as object),
              ts: JUST_NOW,
            },
          }),
        ),
      );
      expect(w.marks.edited.size).toBe(1);
      const channel = String(event.channel ?? "C0CHAN");
      expect(w.marks.editedOriginals).toEqual(
        kept === null
          ? []
          : [
              {
                agentId: AGENT,
                text: kept,
                conversationKey: `${APP_ROW}:${channel}:${JUST_NOW}`,
                authorUserId: "U0P",
              },
            ],
      );
    });
  }

  test("an edit in a code channel names the thread its message is stored under", async () => {
    const w = world({ codeChannel: "C0CHAN" });
    await w.install();
    w.readyChannels.set("C0CHAN", "public_channel");
    const message = { ...EDITED.message, ts: JUST_NOW, text: ASKS };
    await w.service.receive(w.signed(w.event({ ...EDITED, message })));
    await w.service.receive(
      w.signed(
        w.event(
          { ...message, channel: "C0CHAN", channel_type: "channel" },
          { eventId: "Ev0MESSAGE" },
        ),
      ),
    );
    const keys = [...w.inbox.rows.values()].flatMap((row) =>
      row.status === "received" && row.conversationKey !== null
        ? [row.conversationKey]
        : [],
    );
    expect(keys).toHaveLength(1);
    expect(w.marks.editedOriginals.map((o) => o.conversationKey)).toEqual(keys);
  });

  // The message itself is stored without its text there, or not at all, so an
  // edit of it brings none in.
  for (const [name, arrange, event] of [
    [
      "a channel waiting for approval",
      (w: ReturnType<typeof world>) => w.pendingChannels.add("G0WAIT"),
      { channel: "G0WAIT", channel_type: "group" },
    ],
    [
      "a private channel with no approval",
      () => {},
      { channel: "G0NEW", channel_type: "group" },
    ],
    [
      "a channel the agent left",
      (w: ReturnType<typeof world>) => w.leftChannels.add("C0LEFT"),
      { channel: "C0LEFT", channel_type: "channel" },
    ],
  ] as const) {
    for (const text of ["the secret plan", `<@${BOT_USER}> the secret plan`]) {
      test(`[보안] an edit in ${name} hands over no text for its message${text.startsWith("<") ? ", mentioned or not" : ""}`, async () => {
        const w = world();
        await w.install();
        arrange(w);
        await w.service.receive(
          w.signed(
            w.event({
              ...EDITED,
              ...event,
              message: { ...EDITED.message, ts: JUST_NOW, text },
            }),
          ),
        );
        expect(w.marks.edited.size).toBe(1);
        expect(w.marks.editedOriginals).toEqual([]);
      });
    }
  }

  test("an edit of the agent's own post, or of one too old to still come, hands over no text for it", async () => {
    const w = world();
    await w.install();
    w.readyChannels.set("C0CHAN", "public_channel");
    const hourAgo = `${NOW_SECONDS - 3601}.000100`;
    const text = `<@${BOT_USER}> the fixed plan`;
    for (const [eventId, message] of [
      ["Ev0OWN", { text, ts: JUST_NOW, user: BOT_USER, bot_id: "B0BOT" }],
      ["Ev0OLD", { text, ts: hourAgo }],
    ] as const) {
      await w.service.receive(
        w.signed(
          w.event(
            { ...EDITED, message: { ...EDITED.message, ...message } },
            { eventId },
          ),
        ),
      );
    }
    expect(w.marks.edited.size).toBe(2);
    expect(w.marks.editedOriginals).toEqual([]);
  });

  test("an edit's new text is read from Slack's escapes once", async () => {
    const w = world();
    await w.install();
    w.readyChannels.set("C0CHAN", "public_channel");
    await w.service.receive(
      w.signed(
        w.event({
          ...EDITED,
          message: { ...EDITED.message, text: "a &amp;&amp; b &amp;lt;" },
        }),
      ),
    );
    // Its files stay said: the edit's text takes the held one's place.
    const files = { subtype: "file_share", files: [{ id: "F1" }] };
    await w.service.receive(
      w.signed(
        w.event(
          { ...EDITED, message: { ...EDITED.message, ...files } },
          { eventId: "Ev0FILE" },
        ),
      ),
    );
    expect(w.marks.editedBodies).toEqual([
      "a && b &lt;",
      "the fixed plan\n\n\u{1F4CE} F1",
    ]);
  });

  test("an edit's text keeps a typed mention apart from Slack's own", async () => {
    const w = world();
    await w.install();
    w.readyChannels.set("C0CHAN", "public_channel");
    const text = "<@U0A> and &lt;@U0B&gt;";
    await w.service.receive(
      w.signed(w.event({ ...EDITED, message: { ...EDITED.message, text } })),
    );
    expect(w.marks.editedBodies).toEqual(["<@U0A> and <\u2060@U0B>"]);
  });

  test("an edit's text for the agent's turn has the agent's own mention taken out, one with no words left has none, and who edited it is told", async () => {
    const w = world();
    await w.install();
    w.readyChannels.set("C0CHAN", "public_channel");
    const mention = `<@${BOT_USER}>`;
    const { ts } = EDITED.message.edited;
    for (const [text, edited] of [
      [`${mention} ship it to &lt;prod&gt;`, EDITED.message.edited],
      [mention, { user: "U0Q", ts }],
      ["ship it", { ts }],
    ] as const) {
      await w.service.receive(
        w.signed(
          w.event(
            { ...EDITED, message: { ...EDITED.message, text, edited } },
            { eventId: `Ev${text.length}` },
          ),
        ),
      );
    }
    expect(w.marks.editedInputs).toEqual([
      { by: "U0P", text: "ship it to <prod>" },
      { by: "U0Q", text: null },
      { by: null, text: "ship it" },
    ]);
  });

  test("an edit without its own time takes the envelope's", async () => {
    const w = world();
    await w.install();
    await w.service.receive(
      w.signed(
        w.event(
          {
            ...EDITED,
            message: { ...EDITED.message, edited: { user: "U0P" } },
          },
          { eventTime: NOW_SECONDS + 5 },
        ),
      ),
    );
    expect([...w.marks.edited.values()]).toEqual([
      {
        ...MARK,
        ts: "1792800000.000100",
        at: new Date((NOW_SECONDS + 5) * 1000),
      },
    ]);
  });

  test("a delete wins over an edit of the same message", async () => {
    const w = world();
    await w.install();
    w.readyChannels.set("C0CHAN", "public_channel");
    await w.service.receive(w.signed(w.event(EDITED)));
    expect(w.marks.edited.size).toBe(1);
    await w.service.receive(w.signed(w.event(DELETED)));
    expect(w.marks.edited.size).toBe(0);
    await w.service.receive(w.signed(w.event(EDITED, { eventId: "Ev0EDIT2" })));
    expect(w.marks.edited.size).toBe(0);
    expect(w.marks.deleted.size).toBe(1);
  });

  test("an edit or a delete for an app that is not this agent's is dropped and marks nothing", async () => {
    const w = world({ linkTo: OTHER_AGENT });
    await w.install();
    expect(await w.service.receive(w.signed(w.event(DELETED)))).toMatchObject({
      status: "dropped",
      reason: "agent_mismatch",
    });
    expect(w.marks.deleted.size).toBe(0);
  });
});

describe("user_change and team_join", () => {
  const email = () => `person-${crypto.randomUUID()}@example.test`;

  // The install read whole once, so events change its kinds.
  async function readWhole(
    w: ReturnType<typeof world>,
    people: SurfacePersonKind[] = [{ slackUserId: "U0PERSON", kind: "member" }],
  ) {
    await w.install();
    const agent = await w.identities.store.resolveSlackEvent({
      appId: APP_ID,
      teamId: TEAM,
    });
    if (agent.status !== "resolved") throw new Error("not installed");
    await w.people.store.rememberRead(
      agent.installationId,
      people,
      new Date(NOW.getTime() - 60_000),
    );
    return agent.installationId;
  }

  test("a guest made a member (user_change) reads absent from the next judgment; a member made a guest reads present", async () => {
    const w = world();
    const installationId = await readWhole(w, [
      { slackUserId: "U0PERSON", kind: "member" },
      { slackUserId: "U0GUEST", kind: "guest" },
    ]);
    const guests = createSlackChannelGuests({
      members: {
        cached: async () => ({
          memberIds: ["U0PERSON", "U0GUEST"],
          checkedAt: NOW,
          fetchedAt: NOW,
          voidedAt: null,
        }),
      },
      fillMembers: () => Promise.resolve(),
      people: w.people.store,
      slack: { listPeople: async () => ({ people: [], nextCursor: null }) },
      botToken: async () => null,
      logger: { warn: () => {} },
      now: () => NOW.getTime(),
    });
    const ask = () =>
      guests.guests({
        workspaceId: WORKSPACE,
        agentId: AGENT,
        installationId,
        teamId: TEAM,
        channelId: "C0CHAN",
      });
    const change = (id: string, guest: boolean, eventTime: number) =>
      w.service.receive(
        w.signed(
          w.event(
            slackUserEvent("user_change", id, {
              teamId: TEAM,
              email: email(),
              isRestricted: guest,
            }),
            { eventTime },
          ),
        ),
      );
    expect(await ask()).toBe("present");
    await change("U0GUEST", false, NOW_SECONDS);
    expect(await ask()).toBe("absent");
    await change("U0PERSON", true, NOW_SECONDS + 1);
    expect(await ask()).toBe("present");
  });

  test("a person's kind is taken where the event arrives; no row and nothing of the profile is kept", async () => {
    const w = world();
    const installationId = await readWhole(w);
    const address = email();
    const changed = await w.service.receive(
      w.signed(
        w.event(
          slackUserEvent("user_change", "U0PERSON", {
            teamId: TEAM,
            email: address,
            isRestricted: true,
          }),
        ),
      ),
    );
    expect(changed).toMatchObject({ kind: "ack", result: "applied" });
    const joined = await w.service.receive(
      w.signed(
        w.event(
          slackUserEvent("team_join", "U0NEWGUEST", {
            teamId: TEAM,
            email: email(),
            isUltraRestricted: true,
          }),
        ),
      ),
    );
    expect(joined).toMatchObject({ kind: "ack", result: "applied" });
    const known = await w.people.store.kindsOf(installationId, [
      "U0PERSON",
      "U0NEWGUEST",
    ]);
    expect(Object.fromEntries(known.kinds)).toEqual({
      U0PERSON: "guest",
      U0NEWGUEST: "guest",
    });
    expect(w.inbox.rows.size).toBe(0);
    expect(w.inbox.calls.record).toBe(0);
    const kept = JSON.stringify(
      [...w.people.people.values()].map((m) => [...m]),
    );
    expect(kept).not.toContain(address);
    expect(kept).not.toContain("In a meeting");
  });

  test("whether the account is deactivated is told on, with when and nothing of the profile", async () => {
    const w = world();
    await readWhole(w);
    const send = (deleted: boolean, eventTime: number) =>
      w.service.receive(
        w.signed(
          w.event(
            slackUserEvent("user_change", "U0PERSON", {
              teamId: TEAM,
              email: email(),
              deleted,
            }),
            { eventTime },
          ),
        ),
      );
    await send(true, NOW_SECONDS);
    await send(false, NOW_SECONDS + 5);
    const seen = (deactivated: boolean, second: number) => ({
      workspaceId: WORKSPACE,
      teamId: TEAM,
      at: new Date((second + 1) * 1000),
      accounts: [{ slackUserId: "U0PERSON", deactivated }],
    });
    expect(w.accountsSeen).toEqual([
      seen(true, NOW_SECONDS),
      seen(false, NOW_SECONDS + 5),
    ]);
  });

  test("a word older than the kind kept does not replace it", async () => {
    const w = world();
    const installationId = await readWhole(w);
    const send = (eventTime: number, guest: boolean) =>
      w.service.receive(
        w.signed(
          w.event(
            slackUserEvent("user_change", "U0PERSON", {
              teamId: TEAM,
              email: email(),
              isRestricted: guest,
            }),
            { eventTime },
          ),
        ),
      );
    await send(NOW_SECONDS, true);
    await send(NOW_SECONDS - 30, false);
    const known = await w.people.store.kindsOf(installationId, ["U0PERSON"]);
    expect(known.kinds.get("U0PERSON")).toBe("guest");
  });

  test("an event's second counts to its end: a read the database began within the next second does not undo a demotion", async () => {
    const w = world();
    await w.install();
    const agent = await w.identities.store.resolveSlackEvent({
      appId: APP_ID,
      teamId: TEAM,
    });
    if (agent.status !== "resolved") throw new Error("not installed");
    await w.service.receive(
      w.signed(
        w.event(
          slackUserEvent("user_change", "U0PERSON", {
            teamId: TEAM,
            email: email(),
            isRestricted: true,
          }),
          { eventTime: NOW_SECONDS },
        ),
      ),
    );
    // Slack's clock and the database's differ: this first whole read may
    // have listed the person before the change.
    await w.people.store.rememberRead(
      agent.installationId,
      [{ slackUserId: "U0PERSON", kind: "member" }],
      new Date((NOW_SECONDS + 1) * 1000 + 500),
    );
    const known = await w.people.store.kindsOf(agent.installationId, [
      "U0PERSON",
    ]);
    expect(known.kinds.get("U0PERSON")).toBe("guest");
  });

  test("another app's event or another agent's install changes nothing", async () => {
    const event = (w: ReturnType<typeof world>, appId = APP_ID) =>
      w.event(
        slackUserEvent("user_change", "U0PERSON", {
          teamId: TEAM,
          email: email(),
          isRestricted: true,
        }),
        { appId },
      );
    const read = world();
    await readWhole(read);
    await read.service.receive(read.signed(event(read, "A0OTHERAPP")));
    const mismatched = world({ linkTo: OTHER_AGENT });
    await readWhole(mismatched);
    await mismatched.service.receive(mismatched.signed(event(mismatched)));
    for (const w of [read, mismatched]) {
      const [kinds] = [...w.people.people.values()];
      expect(kinds?.get("U0PERSON")?.kind).toBe("member");
    }
  });

  test("every other event is judged by the envelope schema as before: a user object elsewhere is still refused", async () => {
    const w = world();
    await w.install();
    const objectUser = { id: "U0PERSON", team_id: TEAM, real_name: "Person" };
    for (const type of ["app_mention", "message", "user_profile_changed"]) {
      expect(
        await w.service.receive(
          w.signed(w.event({ ...MENTION, type, user: objectUser })),
        ),
      ).toEqual({ kind: "bad_request" });
    }
    // A user_change without its user object is taken nowhere.
    expect(
      await w.service.receive(w.signed(w.event({ type: "user_change" }))),
    ).toEqual({ kind: "bad_request" });
    expect(w.inbox.rows.size).toBe(0);
    expect(await w.service.receive(w.signed(w.event(MENTION)))).toMatchObject({
      kind: "ack",
      result: "recorded",
      status: "received",
    });
    expect(w.people.calls.applyChange).toBe(0);
  });
});
