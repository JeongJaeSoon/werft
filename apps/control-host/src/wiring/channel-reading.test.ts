import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { Database } from "@werft-ai/db";
import {
  createPostgresChannelMemberStore,
  createPostgresSlackOutboxStore,
  createPostgresSlackPeopleKindStore,
  registerSlackInstallation,
  verifySlackInstallation,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { withGuestUseOpen } from "@werft-ai/db/testing/linked-slack";
import { StructuredLogger } from "@werft-ai/observability";
import { SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { wireAuthorization } from "./authorization.ts";
import {
  slackOutboxSharing,
  wireChannelReadAudience,
  wireOutboxReadChecks,
} from "./channel-reading.ts";
import { type createRowDelivery, drainSlackOutbox } from "./chat-slack.ts";

type RowDelivery = ReturnType<typeof createRowDelivery>;

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterEach(async () => {
  await client.close();
});

describe("a line for the company's members alone", () => {
  const WORKSPACE = crypto.randomUUID();
  const AGENT = crypto.randomUUID();
  const INSTALL = crypto.randomUUID();
  const APP = crypto.randomUUID();
  let calls: string[] = [];
  let slack: (method: string, form: URLSearchParams) => Response;

  const members =
    (ids: string[], people: object[]) =>
    (method: string): Response =>
      Response.json(
        method === "conversations.members"
          ? { ok: true, members: ids }
          : { ok: true, members: people },
      );
  const person = (id: string, over = {}) => ({
    id,
    team_id: "T0LINE",
    ...over,
  });

  beforeEach(async () => {
    calls = [];
    // Only the rows the outbox and the checks read.
    await client.exec("SET session_replication_role = replica");
    await client.query(
      `INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
         client_id, redirect_url)
       VALUES ($1, $2, 'agent', $3, 'created', 'A0LINE', 'A0LINE.c',
         'https://example.invalid/slack/callback')`,
      [APP, WORKSPACE, AGENT],
    );
    await client.query(
      `INSERT INTO slack_installations (id, workspace_id, app_id, team_id,
         bot_user_id, status, verified_at)
       VALUES ($1, $2, 'A0LINE', 'T0LINE', 'U0BOT', 'verified',
         now() - interval '1 hour')`,
      [INSTALL, WORKSPACE],
    );
    // A public channel, its member list never read.
    await client.query(
      `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
         installation_id, external_surface_id, surface_kind, status,
         external_shared, external_shared_at, mode, ceiling_actions,
         ceiling_disclosure)
       VALUES (gen_random_uuid(), $1, $2, 'slack', $3, 'C0OPEN',
         'public_channel', 'ready', false, now(), 'on', '{}', 'full')`,
      [WORKSPACE, AGENT, INSTALL],
    );
  });

  const failures = async () =>
    (await client.query("SELECT cause FROM slack_member_check_failures")).rows;

  let rows = 0;
  /** One pass over `count` new rows; what went out, in order. */
  async function pass(count: number, over = new AbortController()) {
    const outbox = createPostgresSlackOutboxStore(db);
    for (let i = 0; i < count; i += 1) {
      rows += 1;
      expect(
        await outbox.enqueue({
          workspaceId: WORKSPACE,
          agentId: AGENT,
          appId: APP,
          installationId: INSTALL,
          kind: "failure_notice",
          channelId: "C0OPEN",
          threadTs: "1700000000.000100",
          surfaceUserId: null,
          sessionId: null,
          sessionLinkId: null,
          body: {
            tells: "outsideStopped",
            text: `${i}`,
            for_members: `${i}, by Kim`,
            locale: "en",
          },
          dedupeKey: `line:${rows}`,
        }),
      ).toBe("enqueued");
    }
    const posted: string[] = [];
    const send = async ({
      row,
      begin,
    }: Parameters<RowDelivery["direct"]>[0]) => {
      expect(await begin()).toBeTruthy();
      posted.push(row.body.text);
      return { kind: "sent" as const, ref: `1700000000.${100_000 + rows}` };
    };
    await drainSlackOutbox({
      outbox,
      slack: {} as Parameters<typeof drainSlackOutbox>[0]["slack"],
      botToken: async () => null,
      delivery: {
        direct: send,
        notifiable: { notify: send },
        approvable: { requestDecision: send },
      } as unknown as RowDelivery,
      sharingOf: async () => "internal",
      ...wireOutboxReadChecks(
        {
          db,
          apiUrl: "http://slack.invalid/api/",
          fetch: (async (input: string | URL, init?: RequestInit) => {
            const method = new URL(input).pathname.split("/").at(-1) ?? "";
            calls.push(method);
            await Bun.sleep(5);
            return slack(method, new URLSearchParams(String(init?.body)));
          }) as typeof fetch,
          appStore: { findForAgent: async () => ({ id: APP }) } as never,
          secrets: () =>
            ({ get: async () => crypto.randomUUID() }) as unknown as never,
          logger: new StructuredLogger({ sinks: [] }),
        },
        over.signal,
      ),
      membersWaitMs: 2_000,
      logger: { info: () => {}, warn: () => {} },
      consoleOrigin: null,
      batchSize: 10,
      leaseMs: 30_000,
      deadline: Date.now() + 20_000,
    });
    return posted;
  }

  test("a public channel whose member list was never read says it, asking once for the posts that follow each other", async () => {
    slack = members(["U0A", "U0B"], [person("U0A"), person("U0B")]);
    expect(await pass(2)).toEqual(["0, by Kim", "1, by Kim"]);
    expect(calls.sort()).toEqual(["conversations.members", "users.list"]);
    calls = [];
    expect(await pass(2)).toEqual(["0, by Kim", "1, by Kim"]);
    expect(calls).toEqual([]);
  });

  test("[보안] a guest, a person of another organization or one nobody knows there leaves it out", async () => {
    for (const other of [
      [person("U0B", { is_restricted: true })],
      [person("U0B", { is_stranger: true })],
      [],
    ]) {
      await client.exec(
        "DELETE FROM slack_channel_member_cache; DELETE FROM slack_people_kinds; DELETE FROM slack_people_reads",
      );
      slack = members(["U0A", "U0B"], [person("U0A"), ...other]);
      expect(await pass(1)).toEqual(["0"]);
    }
  });

  test("a rate limit, no answer, or a channel too large to read in time leaves it out, and every post still goes in this pass", async () => {
    const people = members([], [person("U0A")]);
    let page = 0;
    for (const answer of [
      () =>
        new Response(null, { status: 429, headers: { "retry-after": "60" } }),
      () => new Response(null, { status: 503 }),
      () => {
        page += 1;
        return Response.json({
          ok: true,
          members: [`U0P${page}`],
          response_metadata: { next_cursor: `${page}` },
        });
      },
    ]) {
      slack = (method) =>
        method === "conversations.members" ? answer() : people(method);
      const over = new AbortController();
      expect(await pass(3, over)).toEqual(["0", "1", "2"]);
      over.abort();
      await Bun.sleep(50);
      // Nothing more is read for a pass that ended.
      const asked = calls.length;
      await Bun.sleep(50);
      expect(calls.length).toBe(asked);
    }
    expect(page).toBeGreaterThan(1);
    // A pass ends its own reads, which says nothing of the app.
    expect(await failures()).toEqual([]);
  }, 30_000);

  test("[보안] whoever had a post made is looked for in its private channel as Slack says now, whatever list is kept", async () => {
    const [sessionId, person] = [crypto.randomUUID(), crypto.randomUUID()];
    await client.query(
      `INSERT INTO thread_personal_sessions (session_id, workspace_id,
         agent_id, installation_id, channel_id, thread_ts, requester_user_id,
         post_mode)
       VALUES ($1, $2, $3, $4, 'C0OPEN', '1700000000.000100', $5, 'allow')`,
      [sessionId, WORKSPACE, AGENT, INSTALL, person],
    );
    await db.insert(schema.agentIdentities).values({
      id: crypto.randomUUID(),
      workspaceId: WORKSPACE,
      agentId: AGENT,
      provider: "slack_bot",
      externalPrincipalId: "U0BOT",
      credentialRef: crypto.randomUUID(),
      installationId: INSTALL,
      status: "active",
    });
    await client.query(
      `INSERT INTO linked_accounts (id, workspace_id, user_id, provider,
         external_tenant, external_user_id, verified_via, verified_at)
       VALUES (gen_random_uuid(), $1, $2, 'slack', 'T0LINE', 'U0A',
         'slack_oidc', now())`,
      [WORKSPACE, person],
    );
    await client.query(
      `INSERT INTO slack_channel_member_cache (installation_id, channel_id,
         member_ids, fetched_at)
       VALUES ($1, 'C0OPEN', ARRAY['U0A'], now())`,
      [INSTALL],
    );
    let status = 200;
    let there = ["U0A"];
    calls = [];
    const { posterInChannel } = wireOutboxReadChecks(
      {
        db,
        apiUrl: "http://slack.invalid/api/",
        fetch: (async () => {
          calls.push("asked");
          return status === 200
            ? Response.json({ ok: true, members: there })
            : new Response(null, { status });
        }) as unknown as typeof fetch,
        appStore: { findForAgent: async () => ({ id: APP }) } as never,
        secrets: () =>
          ({ get: async () => crypto.randomUUID() }) as unknown as never,
        logger: new StructuredLogger({ sinks: [] }),
      },
      new AbortController().signal,
    );
    const row = { sessionId, agentId: AGENT, channelId: "C0OPEN" };
    // A public channel: nobody is asked about.
    expect(await posterInChannel(row)).toBe("yes");
    expect(calls).toEqual([]);

    // A private one, and then one whose kind nobody knows.
    for (const change of [
      "UPDATE surface_bindings SET surface_kind = 'private_channel'",
      "UPDATE surface_bindings SET surface_kind = 'public_channel', status = 'revoked', revoked_at = now()",
    ]) {
      await client.exec(change);
      there = ["U0A"];
      expect(await posterInChannel(row)).toBe("yes");
      there = ["U0B"];
      expect(await posterInChannel(row)).toBe("no");
    }
    status = 503;
    expect(await posterInChannel(row)).toBe("unknown");
    status = 200;
    there = ["U0A"];
    expect(await posterInChannel(row)).toBe("yes");

    // No session, or one attached to no thread, has nobody to look for.
    expect(await posterInChannel({ ...row, sessionId: null })).toBe("no");
    await client.exec("DELETE FROM thread_personal_sessions");
    expect(await posterInChannel(row)).toBe("no");
  });

  test("a member read for a decision keeps why the app could not answer", async () => {
    const { channelMembers } = wireAuthorization({
      db,
      apiUrl: "http://slack.invalid/api/",
      fetch: (async () =>
        new Response(null, { status: 503 })) as unknown as typeof fetch,
      appStore: { findForAgent: async () => ({ id: APP }) } as never,
      secrets: () =>
        ({ get: async () => crypto.randomUUID() }) as unknown as never,
      logger: new StructuredLogger({ sinks: [] }),
    });
    await channelMembers.fill({
      workspaceId: WORKSPACE,
      agentId: AGENT,
      installationId: INSTALL,
      channelId: "C0OPEN",
    });
    expect(await failures()).toEqual([{ cause: "unreadable" }]);
  });
});

test("a turn that began before another organization came into the channel posts nothing there", async () => {
  const at = {
    workspaceId: crypto.randomUUID(),
    agentId: crypto.randomUUID(),
    channelId: "C0SHARED",
  };
  const [before, after] = [crypto.randomUUID(), crypto.randomUUID()];
  // The agent, install and conversation the rows name are not under test.
  await client.exec("SET session_replication_role = replica");
  await db.insert(schema.workspaces).values({
    id: at.workspaceId,
    slug: `ws-${at.workspaceId}`,
    name: "ws",
  });
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
       installation_id, external_surface_id, surface_kind, status,
       external_shared, external_shared_at, shared_since, mode,
       ceiling_actions, ceiling_disclosure)
     VALUES (gen_random_uuid(), $1, $2, 'slack', gen_random_uuid(), $3,
       'public_channel', 'ready', true, now(), now() - interval '1 minute',
       'on', '{}', 'full')`,
    [at.workspaceId, at.agentId, at.channelId],
  );
  for (const [id, minutes] of [
    [before, 2],
    [after, 0],
  ] as const) {
    await client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id,
         conversation_id, topic_id, origin, state, requester_kind,
         requester_id, created_at)
       VALUES ($1, $2, $3, gen_random_uuid(), gen_random_uuid(), 'm2',
         'running', 'slack_user', 'U0ASKER', now() - make_interval(mins => $4))`,
      [id, at.workspaceId, at.agentId, minutes],
    );
  }
  // Heard just now, so Slack is not asked.
  const sharingOf = slackOutboxSharing({
    db,
    secretKey: SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
    slack: {} as never,
  });
  const ofTurn = (conversationTurnId: string | null) =>
    sharingOf(
      { ...at, conversationTurnId } as Parameters<typeof sharingOf>[0],
      "call",
    );
  expect(await ofTurn(after)).toBe("internal");
  expect(await ofTurn(null)).toBe("internal");
  expect(await ofTurn(before)).toBe("external");
});

test("[보안] a guest in the channel is seen whether or not the workspace lets guests use its agents", async () => {
  const workspaceId = crypto.randomUUID();
  await db
    .insert(schema.workspaces)
    .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
  const place = { appId: "A0READS", teamId: "T0READS" };
  const registered = await registerSlackInstallation(db, {
    ...place,
    workspaceId,
  });
  if (registered.outcome === "app_deleted") throw new Error("app deleted");
  await verifySlackInstallation(db, { ...place, botUserId: "U0BOT" });
  const installationId = registered.installation.id;
  // Read times are milliseconds: one in the verify's millisecond is refused.
  await Bun.sleep(2);
  const people = createPostgresSlackPeopleKindStore(db);
  const { checkedAt } = await people.kindsOf(installationId, []);
  await people.rememberRead(
    installationId,
    [
      { slackUserId: "U0MEMBER", kind: "member" },
      { slackUserId: "U0GUEST", kind: "guest" },
    ],
    checkedAt,
  );
  const members = createPostgresChannelMemberStore(db);
  for (const [channelId, ids] of [
    ["C0OURS", ["U0MEMBER"]],
    ["C0MIXED", ["U0MEMBER", "U0GUEST"]],
  ] as const) {
    const read = await members.cached(installationId, channelId);
    await members.remember(installationId, channelId, ids, read.checkedAt);
  }
  const audience = wireChannelReadAudience({
    db,
    apiUrl: "http://slack.invalid/api/",
    fetch: (() => {
      throw new Error("Slack was asked");
    }) as unknown as typeof fetch,
    appStore: {} as never,
    secrets: () => ({}) as never,
    logger: new StructuredLogger({ sinks: [] }),
    access: {
      channelMembers: {
        fill: () => {
          throw new Error("the member list was read again");
        },
      } as never,
    },
  });
  const outsidersIn = (channelId: string) =>
    audience.outsidersIn({
      workspaceId,
      agentId: crypto.randomUUID(),
      installationId,
      teamId: place.teamId,
      channelId,
    });

  for (const slack_guest_enabled of [false, true]) {
    await db
      .update(schema.workspaces)
      .set({ settings: { slack_guest_enabled } })
      .where(eq(schema.workspaces.id, workspaceId));
    await withGuestUseOpen(async () => {
      expect(await outsidersIn("C0MIXED")).toBe("present");
      expect(await outsidersIn("C0OURS")).toBe("absent");
    });
  }
});
