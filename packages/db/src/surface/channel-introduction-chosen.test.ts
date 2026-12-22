import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  DEFAULT_SURFACE_CEILING,
  type SurfaceChannelKind,
  scopesForRole,
} from "@werft-ai/contracts";
import { type Caller, callerFor } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresAgentIdentityStore } from "../access-control/agent-identities.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  agents,
  agentVersions,
  memberships,
  slackApps,
  surfaceBindings,
  users,
  workspaces,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
} from "../testing/spec-pins.ts";
import { createPostgresChannelIntroductionTurns } from "./channel-introduction-turns.ts";
import {
  registerSlackInstallation,
  verifySlackInstallation,
} from "./slack-installations.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import { createPostgresSurfaceBindingStore } from "./surface-bindings.ts";
import { createPostgresWelcomeDueStore } from "./welcome-due.ts";

type Save = {
  channelId: string | null;
  channelKind?: SurfaceChannelKind;
  mode?: "off" | "on";
  listen?: "free" | "mention" | "off";
  home?: boolean;
};

describe("a channel chosen in the console", () => {
  let client: PGlite;
  let db: Database;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  }, 120_000);
  afterAll(async () => {
    await client.close();
  });

  const turns = () =>
    createPostgresChannelIntroductionTurns(db, {
      noticeText: "notice",
      openForMs: async () => 60_000,
      greetingText: (name) => `Hi, I'm ${name}`,
    });

  /** An admin, an agent installed in a Slack team, and a release if asked. */
  async function world(options: { released?: boolean } = {}) {
    const { released = true } = options;
    const workspaceId = randomUUID();
    const slug = `ws-${workspaceId.slice(0, 8)}`;
    await db.insert(workspaces).values({ id: workspaceId, slug, name: slug });
    const userId = randomUUID();
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: "admin",
    });
    await db.insert(memberships).values({ workspaceId, userId, role: "admin" });
    const owner: Caller = callerFor(
      {
        kind: "user",
        id: userId,
        workspace_id: workspaceId,
        role: "admin",
        scopes: [...scopesForRole("admin")],
      },
      { kind: "web" },
      randomUUID(),
    );
    const agentId = randomUUID();
    await fixtureAgent(db, {
      id: agentId,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: `a-${agentId.slice(0, 8)}`,
      name: "bot",
      conversationRollout: "on",
    });
    const key = {
      appId: `A${randomUUID().slice(0, 8).toUpperCase()}`,
      teamId: "T0CHOSEN",
    };
    await registerSlackInstallation(db, { ...key, workspaceId });
    await verifySlackInstallation(db, { ...key, botUserId: "B0BOT" });
    const linked = await createPostgresAgentIdentityStore(db).link({
      principal: owner,
      workspaceId,
      agentId,
      key,
      credentialRef: `slack-bot-${agentId.slice(0, 8)}`,
      managerRoles: ["admin", "admin"],
    });
    if (linked.outcome !== "linked") throw new Error(linked.outcome);
    const { installationId } = linked.identity;
    const appRowId = randomUUID();
    await db.insert(slackApps).values({
      id: appRowId,
      workspaceId,
      kind: "agent",
      agentId,
      state: "created",
      appId: key.appId,
      clientId: `1.${agentId.slice(0, 8)}`,
      redirectUrl: "https://example.invalid/slack/callback",
      botTokenRef: `slack_app:${agentId}/slack_bot_token`,
      eventsState: "verified",
      eventsUrl: "https://example.invalid/slack/events",
    });
    if (released) {
      const versionId = randomUUID();
      await db.insert(agentVersions).values({
        id: versionId,
        agentId,
        versionNo: 1,
        card: { capabilities: { mcp: null } },
        contentSha256: "a".repeat(64),
      });
      const releaseId = `rel-${randomUUID()}`;
      await db.insert(agentReleases).values({
        id: releaseId,
        agentId,
        versionId,
        cardSha256: "a".repeat(64),
        connectionId: TEST_CONNECTION_ID,
        ...releaseSpecColumns(),
        runtimeConfigSnapshot: {},
        effectiveTools: [],
      });
      await db
        .update(agents)
        .set({ activeReleaseId: releaseId, activationRevision: 0 })
        .where(eq(agents.id, agentId));
    }

    const save = (channel: Save) =>
      createPostgresSurfaceBindingStore(db).set({
        principal: owner,
        workspaceId,
        agentId,
        channelId: channel.channelId,
        channelKind:
          channel.channelKind ??
          (channel.channelId === null ? "dm" : "public_channel"),
        mode: channel.mode ?? "on",
        ...(channel.listen === undefined ? {} : { listen: channel.listen }),
        home: channel.home ?? false,
        ceiling: DEFAULT_SURFACE_CEILING,
        managerRoles: ["admin", "admin"],
      });
    /** A binding a release before the console's save wrote, with no introduction. */
    const older = (channelId: string) =>
      db.insert(surfaceBindings).values({
        id: randomUUID(),
        workspaceId,
        agentId,
        surface: "slack",
        installationId,
        externalSurfaceId: channelId,
        surfaceKind: "public_channel",
        mode: "on",
        ceilingActions: [],
        ceilingDisclosure: "summary",
      });
    const bindingOf = (channelId: string) =>
      sql`installation_id = ${installationId}::uuid AND external_surface_id = ${channelId}`;
    const botJoined = (channelId: string) =>
      db.execute(
        sql`UPDATE surface_bindings SET membership = 'joined' WHERE ${bindingOf(channelId)}`,
      );
    const stored = async () =>
      rowsOf<{
        channel_id: string;
        state: string;
        inviter: string | null;
        queued_at: Date | null;
      }>(
        await db.execute(sql`
          SELECT channel_id, state, inviter_slack_user_id AS inviter, queued_at
          FROM channel_introductions
          WHERE installation_id = ${installationId}::uuid
          ORDER BY channel_id`),
      );
    const states = async () =>
      (await stored()).map((row) => [row.channel_id, row.state]);
    const welcomed = async (channelId: string) => {
      const [home] = await db
        .select({ id: surfaceBindings.id })
        .from(surfaceBindings)
        .where(eq(surfaceBindings.externalSurfaceId, channelId));
      return createPostgresSlackOutboxStore(db).enqueue({
        workspaceId,
        agentId,
        appId: appRowId,
        installationId,
        kind: "welcome",
        channelId,
        threadTs: "",
        surfaceUserId: null,
        sessionId: null,
        sessionLinkId: null,
        body: { text: "hello" },
        dedupeKey: `deployment-welcome:${agentId}:${home?.id}`,
      });
    };
    const welcomeDue = async () =>
      (await createPostgresWelcomeDueStore(db).due(100, null)).filter(
        (target) => target.agentId === agentId,
      ).length;
    const posts = async (kind: string) =>
      rowsOf<{ n: number }>(
        await db.execute(sql`
          SELECT count(*)::int AS n FROM slack_outbox
          WHERE agent_id = ${agentId}::uuid AND kind = ${kind}`),
      )[0]?.n;
    return {
      agentId,
      installationId,
      save,
      older,
      bindingOf,
      botJoined,
      stored,
      states,
      welcomed,
      welcomeDue,
      posts,
    };
  }

  test("a channel the console saves new is written as an introduction awaiting its join, with no inviter and no queue time", async () => {
    const w = await world();
    const saved = await w.save({ channelId: "C0NEW" });
    expect(saved.outcome).toBe("set");
    expect(await w.stored()).toEqual([
      {
        channel_id: "C0NEW",
        state: "awaiting_join",
        inviter: null,
        queued_at: null,
      },
    ]);
  });

  test.each<[string, Save]>([
    ["the DM", { channelId: null }],
    ["a channel saved off", { channelId: "C0OFF", mode: "off" }],
    [
      "a channel that listens to nothing",
      { channelId: "C0DEAF", listen: "off" },
    ],
  ])("%s is not written", async (_name, channel) => {
    const w = await world();
    expect((await w.save(channel)).outcome).toBe("set");
    expect(await w.stored()).toEqual([]);
  });

  test("a channel that was there before, saved again with other settings, writes nothing", async () => {
    const w = await world();
    await w.older("C0OLD");
    expect(
      (await w.save({ channelId: "C0OLD", listen: "mention" })).outcome,
    ).toBe("set");
    expect((await w.save({ channelId: "C0OLD", listen: "free" })).outcome).toBe(
      "set",
    );
    expect(await w.stored()).toEqual([]);
  });

  test("a channel newly chosen as the home is written once; the home moved to another channel and back leaves one introduction a channel", async () => {
    const w = await world();
    await w.older("C0HOME");
    await w.save({ channelId: "C0HOME", home: true });
    expect(await w.states()).toEqual([["C0HOME", "awaiting_join"]]);
    await w.save({ channelId: "C0OTHER", home: true });
    await w.save({ channelId: "C0HOME", home: true });
    await w.save({ channelId: "C0HOME", home: true, listen: "mention" });
    expect(await w.states()).toEqual([
      ["C0HOME", "awaiting_join"],
      ["C0OTHER", "awaiting_join"],
    ]);
  });

  test("a channel that heard the agent's welcome is not written, as a channel an older release welcomed", async () => {
    const w = await world();
    await w.older("C0HEARD");
    expect(await w.welcomed("C0HEARD")).toBe("enqueued");
    await w.save({ channelId: "C0HEARD", home: true });
    expect(await w.stored()).toEqual([]);
  });

  test("it queues once the app is in the channel and the agent is published, counting its day from then", async () => {
    const w = await world();
    await w.save({ channelId: "C0JOIN" });
    await w.botJoined("C0JOIN");
    await client.query(
      "UPDATE channel_introductions SET created_at = now() - interval '30 hours'",
    );
    await turns().joined(10);
    const [row] = await w.stored();
    expect(row?.state).toBe("queued");
    const [age] = rowsOf<{ queued_ago: number; created_ago: number }>(
      await db.execute(sql`
        SELECT extract(epoch FROM now() - queued_at)::int AS queued_ago,
          extract(epoch FROM now() - created_at)::int AS created_ago
        FROM channel_introductions
        WHERE installation_id = ${w.installationId}::uuid`),
    );
    expect(age?.queued_ago).toBeLessThan(60);
    expect(age?.created_ago).toBeGreaterThan(29 * 3600);
    const due = (await turns().due(100)).filter(
      (intro) => intro.installationId === w.installationId,
    );
    expect(
      due.map((intro) => [intro.channelId, intro.state, intro.invited]),
    ).toEqual([["C0JOIN", "queued", false]]);
  });

  test("a channel already introduced stays one row and one post when the agent is published again and the join pass runs again", async () => {
    const w = await world();
    await w.save({ channelId: "C0ONCE" });
    await w.botJoined("C0ONCE");
    await turns().joined(10);
    expect(await w.states()).toEqual([["C0ONCE", "queued"]]);
    // Its greeting went up: the outbox holds it and the row closed greeted.
    await db.execute(sql`
      INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
        installation_id, kind, channel_id, thread_ts, body, dedupe_key, status)
      SELECT gen_random_uuid(), sa.workspace_id, sa.agent_id, sa.id,
        ${w.installationId}::uuid, 'channel_introduction', 'C0ONCE', '',
        '{"text":"hi"}', ${`introduction_greeting:${w.installationId}:C0ONCE`},
        'sent'
      FROM slack_apps sa WHERE sa.agent_id = ${w.agentId}::uuid`);
    await db.execute(sql`
      UPDATE channel_introductions SET state = 'greeted'
      WHERE installation_id = ${w.installationId}::uuid`);

    // Published again: a new release, and the console saves the channel again.
    const versionId = randomUUID();
    await db.insert(agentVersions).values({
      id: versionId,
      agentId: w.agentId,
      versionNo: 2,
      card: { capabilities: { mcp: null } },
      contentSha256: "b".repeat(64),
    });
    const releaseId = `rel-${randomUUID()}`;
    await db.insert(agentReleases).values({
      id: releaseId,
      agentId: w.agentId,
      versionId,
      cardSha256: "b".repeat(64),
      connectionId: TEST_CONNECTION_ID,
      ...releaseSpecColumns(),
      runtimeConfigSnapshot: {},
      effectiveTools: [],
    });
    await db
      .update(agents)
      .set({ activeReleaseId: releaseId, activationRevision: 1 })
      .where(eq(agents.id, w.agentId));
    await w.save({ channelId: "C0ONCE", listen: "mention" });
    await w.save({ channelId: "C0ONCE", listen: "free" });
    await turns().joined(10);

    expect(await w.states()).toEqual([["C0ONCE", "greeted"]]);
    expect(
      (await turns().due(100)).filter(
        (intro) => intro.installationId === w.installationId,
      ),
    ).toEqual([]);
    expect(await w.posts("channel_introduction")).toBe(1);
  });

  test("it keeps waiting while the app is not in the channel", async () => {
    const w = await world();
    await w.save({ channelId: "C0WAIT" });
    await turns().joined(10);
    expect(await w.states()).toEqual([["C0WAIT", "awaiting_join"]]);
  });

  test("it keeps waiting while the agent has no release", async () => {
    const w = await world({ released: false });
    await w.save({ channelId: "C0DRAFT" });
    await w.botJoined("C0DRAFT");
    await turns().joined(10);
    expect(await w.states()).toEqual([["C0DRAFT", "awaiting_join"]]);
  });

  test("a private channel waits for its approval once the app is in it", async () => {
    const w = await world();
    await w.save({ channelId: "C0PRIVATE", channelKind: "private_channel" });
    await w.botJoined("C0PRIVATE");
    await turns().joined(10);
    const [row] = await w.stored();
    expect([row?.state, row?.queued_at]).toEqual(["awaiting_approval", null]);
  });

  test("a channel deleted or turned off before it was joined is removed, and a new choice writes it again", async () => {
    const w = await world();
    await w.save({ channelId: "C0GONE" });
    await w.save({ channelId: "C0OFFLATER" });
    await client.query(
      "UPDATE surface_bindings SET revoked_at = now(), status = 'revoked' WHERE external_surface_id = 'C0GONE'",
    );
    await client.query(
      "UPDATE surface_bindings SET mode = 'off' WHERE external_surface_id = 'C0OFFLATER'",
    );
    await w.botJoined("C0OFFLATER");
    await turns().joined(10);
    expect(await w.stored()).toEqual([]);
    await w.save({ channelId: "C0GONE" });
    expect(await w.states()).toEqual([["C0GONE", "awaiting_join"]]);
  });

  test("a channel the bot left stays as it is, not ready", async () => {
    const w = await world();
    await w.save({ channelId: "C0LEFT", channelKind: "private_channel" });
    await w.botJoined("C0LEFT");
    await client.query(
      "UPDATE surface_bindings SET status = 'left', approved_at = NULL WHERE external_surface_id = 'C0LEFT'",
    );
    await turns().joined(10);
    expect(await w.states()).toEqual([["C0LEFT", "awaiting_join"]]);
  });

  test("a home chosen in the console is introduced and not welcomed: one post, no welcome", async () => {
    const w = await world();
    await w.save({ channelId: "C0HOMEINTRO", home: true });
    await w.botJoined("C0HOMEINTRO");
    // The welcome waits while the introduction does.
    expect(await w.welcomeDue()).toBe(0);
    await turns().joined(10);
    expect(await w.welcomeDue()).toBe(0);
    const intro = (await turns().due(100)).find(
      (due) => due.installationId === w.installationId,
    );
    if (intro === undefined) throw new Error("not due");
    expect(await turns().greetAtomic(intro)).toBe("greeted");
    expect(await w.welcomeDue()).toBe(0);
    expect(await w.posts("channel_introduction")).toBe(1);
    expect(await w.posts("welcome")).toBe(0);
  });

  test("a home of an agent that does not speak first is greeted, not welcomed: one post, no welcome", async () => {
    const w = await world();
    await db
      .update(agents)
      .set({ proactiveEnabled: false })
      .where(eq(agents.id, w.agentId));
    await w.save({ channelId: "C0HOMEQUIET", home: true });
    await w.botJoined("C0HOMEQUIET");
    await turns().joined(10);
    const intro = (await turns().due(100)).find(
      (due) => due.installationId === w.installationId,
    );
    expect(intro?.quiet).toBe(true);
    if (intro === undefined) throw new Error("not due");
    expect(await turns().greetAtomic(intro)).toBe("greeted");
    expect(await w.posts("channel_introduction")).toBe(1);
    expect(await w.posts("welcome")).toBe(0);
    expect(await w.welcomeDue()).toBe(0);
  });

  test("a home whose introduction was removed hears the welcome", async () => {
    const w = await world();
    await w.save({ channelId: "C0HOMESKIP", home: true });
    await w.botJoined("C0HOMESKIP");
    await db
      .update(agents)
      .set({
        conversationRollout: "shadow",
        conversationShadowAwaitsInvite: false,
      })
      .where(eq(agents.id, w.agentId));
    await turns().joined(10);
    expect(await w.stored()).toEqual([]);
    expect(await w.welcomeDue()).toBe(1);
  });
});
