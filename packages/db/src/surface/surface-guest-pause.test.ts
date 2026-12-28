import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  DEFAULT_SURFACE_CEILING,
  SLACK_NOTICE_MESSAGES,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import { type Caller, callerFor } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresAgentIdentityStore } from "../access-control/agent-identities.ts";
import { agentAdminDmHolds } from "../access-control/approval-wait-recipients.ts";
import { createPostgresAgentEmergencyStopStore } from "../agents/agent-emergency-stop.ts";
import { createPostgresAgentStore } from "../agents/agents.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentAdmins,
  agents,
  linkedAccounts,
  memberships,
  receipts,
  slackApps,
  slackOutbox,
  surfaceBindings,
  users,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import {
  fixtureTeam,
  holdFixtureTeam,
  joinFixtureTeam,
} from "../testing/fixture-team.ts";
import {
  PUBLISHED_NOTICE_LOCALE_CASES,
  publishForNotice,
} from "../testing/notice-locale-cases.ts";
import { externalSharingRecords } from "./external-sharing.ts";
import { createPostgresSlackInstallStore } from "./slack-install-states.ts";
import {
  registerSlackInstallation,
  verifySlackInstallation,
} from "./slack-installations.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import { createPostgresSurfaceBindingStore } from "./surface-bindings.ts";
import { createPostgresSurfaceGuestPauseStore } from "./surface-guest-pause.ts";

// Whether a channel's MCP calls may use the agent's own account: off unless
// one of the agent's admins turns it on, there or in every public channel,
// never where another organization shares the channel, and paused once a guest
// is in it.

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

const store = () => createPostgresSurfaceBindingStore(db);

async function person(workspaceId: string, role: WorkspaceRole) {
  const userId = randomUUID();
  await db.insert(users).values({
    id: userId,
    email: `${userId}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName: role,
  });
  await db.insert(memberships).values({ workspaceId, userId, role });
  const caller = callerFor(
    {
      kind: "user",
      id: userId,
      workspace_id: workspaceId,
      role,
      scopes: [...scopesForRole(role)],
    },
    { kind: "web" },
    randomUUID(),
  );
  return Object.assign(caller, { userId });
}

/** An agent linked to its own Slack app, and one of its admins. */
async function world() {
  const workspaceId = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
  const owner = await person(workspaceId, "admin");
  const agentId = randomUUID();
  await fixtureAgent(db, {
    id: agentId,
    workspaceId,
    managingTeamId: await fixtureTeam(db, workspaceId),
    slug: `a-${agentId.slice(0, 8)}`,
    name: "bot",
  });
  const key = {
    appId: `A${randomUUID().slice(0, 8).toUpperCase()}`,
    teamId: `T${randomUUID().slice(0, 8).toUpperCase()}`,
  };
  await registerSlackInstallation(db, { ...key, workspaceId });
  await verifySlackInstallation(db, { ...key, botUserId: "B0BOT" });
  const linked = await createPostgresAgentIdentityStore(db).link({
    principal: owner,
    workspaceId,
    agentId,
    key,
    credentialRef: `slack-bot-${agentId.slice(0, 8)}`,
  });
  if (linked.outcome !== "linked") throw new Error(linked.outcome);
  const admin = await person(workspaceId, "member");
  await db
    .insert(agentAdmins)
    .values({ workspaceId, agentId, userId: admin.userId });
  return {
    workspaceId,
    agentId,
    owner,
    admin,
    key,
    installationId: linked.identity.installationId,
  };
}

function set(
  caller: Caller,
  agentId: string,
  channelId: string | null,
  agentAccount?: boolean,
) {
  return store().set({
    principal: caller,
    workspaceId: caller.ownerId,
    agentId,
    channelId,
    channelKind: channelId === null ? "dm" : "public_channel",
    mode: "on",
    ...(agentAccount === undefined ? {} : { agentAccount }),
    home: false,
    ceiling: DEFAULT_SURFACE_CEILING,
  });
}

async function stored(bindingId: string) {
  const [row] = await db
    .select({ agentAccount: surfaceBindings.agentAccount })
    .from(surfaceBindings)
    .where(eq(surfaceBindings.id, bindingId));
  return row?.agentAccount;
}

async function pausedAt(bindingId: string) {
  const [row] = await db
    .select({ at: surfaceBindings.agentAccountGuestPausedAt })
    .from(surfaceBindings)
    .where(eq(surfaceBindings.id, bindingId));
  return row?.at?.toISOString() ?? null;
}

/** A guest's pause at a time the test fixes, written as the pause writes it. */
async function pauseForGuest(bindingId: string, at: Date) {
  await db
    .update(surfaceBindings)
    .set({ agentAccountGuestPausedAt: at })
    .where(eq(surfaceBindings.id, bindingId));
}

describe("a channel's agent account switch", () => {
  test("a new channel saved without it, a channel the bot is invited to and the DM binding all read off", async () => {
    const { agentId, admin, installationId } = await world();
    const saved = await set(admin, agentId, "C0NEW");
    if (saved.outcome !== "set") throw new Error(saved.outcome);
    expect(saved.binding.agentAccount).toBe(false);
    expect(await stored(saved.binding.id)).toBeNull();

    const invited = await store().ensureInvitedChannel(
      installationId,
      "C0INVITED",
      "public_channel",
    );
    expect(invited?.agentAccount).toBe(false);
    expect(await stored(invited?.id ?? "")).toBeNull();

    const dm = await store().ensureDmBinding(installationId);
    expect(dm?.agentAccount).toBe(false);
    expect(
      (await store().resolveSlackChannel(installationId, "C0INVITED"))
        ?.agentAccount,
    ).toBe(false);
  });

  test("a row an older image writes, naming no such column, reads off and not paused", async () => {
    const { agentId, admin, installationId } = await world();
    const saved = await set(admin, agentId, "C0SOURCE", true);
    if (saved.outcome !== "set") throw new Error(saved.outcome);
    await pauseForGuest(saved.binding.id, new Date());
    const named = (
      await client.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
         WHERE table_name = 'surface_bindings'
           AND column_name NOT IN ('id', 'external_surface_id', 'agent_account',
             'agent_account_guest_paused_at')
         ORDER BY ordinal_position`,
      )
    ).rows
      .map((row) => `"${row.column_name}"`)
      .join(", ");
    const oldId = randomUUID();
    await client.query(
      `INSERT INTO surface_bindings (id, external_surface_id, ${named})
       SELECT $1, 'C0OLDIMAGE', ${named}
       FROM surface_bindings WHERE id = $2`,
      [oldId, saved.binding.id],
    );
    expect(await stored(oldId)).toBeNull();
    expect(await pausedAt(oldId)).toBeNull();
    expect(
      (await store().resolveSlackChannel(installationId, "C0OLDIMAGE"))
        ?.agentAccount,
    ).toBe(false);
  });

  test("an agent's admin turns it on and off; a save that does not name it keeps it, and each receipt says which", async () => {
    const { agentId, admin } = await world();
    const on = await set(admin, agentId, "C0OPS", true);
    if (on.outcome !== "set") throw new Error(on.outcome);
    expect(on.binding.agentAccount).toBe(true);
    const kept = await set(admin, agentId, "C0OPS");
    if (kept.outcome !== "set") throw new Error(kept.outcome);
    expect(kept.binding.agentAccount).toBe(true);
    const off = await set(admin, agentId, "C0OPS", false);
    if (off.outcome !== "set") throw new Error(off.outcome);
    expect(off.binding.agentAccount).toBe(false);
    expect(await stored(on.binding.id)).toBe(false);
    const said = [];
    for (const receiptId of [on.receiptId, kept.receiptId, off.receiptId]) {
      const [receipt] = await db
        .select({ result: receipts.result })
        .from(receipts)
        .where(eq(receipts.id, receiptId));
      said.push((receipt?.result as { agent_account?: unknown }).agent_account);
    }
    expect(said).toEqual([true, true, false]);
  });

  test("someone inside the agent who is not its admin, and a member who only shares the channel, are refused", async () => {
    const { workspaceId, agentId, admin } = await world();
    const bound = await set(admin, agentId, "C0OPS");
    if (bound.outcome !== "set") throw new Error(bound.outcome);
    const inside = await person(workspaceId, "member");
    await joinFixtureTeam(db, workspaceId, inside.userId);
    await holdFixtureTeam(db, workspaceId);
    const channelMember = await person(workspaceId, "member");
    for (const caller of [inside, channelMember]) {
      expect(await set(caller, agentId, "C0OPS", true)).toEqual({
        outcome: "outranked",
      });
    }
    expect(await stored(bound.binding.id)).toBeNull();
  });

  test("on is refused where Slack last said another organization shares the channel, and the row stays as it was", async () => {
    const { agentId, admin } = await world();
    const bound = await set(admin, agentId, "C0SHARED");
    if (bound.outcome !== "set") throw new Error(bound.outcome);
    await store().recordExternalShared(agentId, "C0SHARED", true, new Date());
    expect(await set(admin, agentId, "C0SHARED", true)).toEqual({
      outcome: "external_shared",
    });
    expect(await stored(bound.binding.id)).toBeNull();
    // Off, and a save that leaves it as it is, still go through.
    expect(await set(admin, agentId, "C0SHARED", false)).toMatchObject({
      outcome: "set",
      binding: { agentAccount: false },
    });
    expect(await set(admin, agentId, "C0SHARED")).toMatchObject({
      outcome: "set",
    });
  });

  test("a guest's pause outlasts every save but an admin's turn-on, which alone ends it", async () => {
    const { workspaceId, agentId, admin, installationId } = await world();
    const on = await set(admin, agentId, "C0GUEST", true);
    if (on.outcome !== "set") throw new Error(on.outcome);
    expect(await pausedAt(on.binding.id)).toBeNull();
    const invited = await store().ensureInvitedChannel(
      installationId,
      "C0INVITED",
      "public_channel",
    );
    expect(await pausedAt(invited?.id ?? "")).toBeNull();

    await pauseForGuest(on.binding.id, new Date("2026-12-16T09:00:00.000Z"));
    // A save that does not name the switch, as an older console's does.
    expect(await set(admin, agentId, "C0GUEST")).toMatchObject({
      outcome: "set",
    });
    expect(await pausedAt(on.binding.id)).toBe("2026-12-16T09:00:00.000Z");
    const member = await person(workspaceId, "member");
    expect(await set(member, agentId, "C0GUEST", true)).toEqual({
      outcome: "outranked",
    });
    expect(await pausedAt(on.binding.id)).toBe("2026-12-16T09:00:00.000Z");
    expect(await set(admin, agentId, "C0GUEST", false)).toMatchObject({
      outcome: "set",
      binding: { agentAccount: false },
    });
    expect(await pausedAt(on.binding.id)).toBe("2026-12-16T09:00:00.000Z");

    expect(await set(admin, agentId, "C0GUEST", true)).toMatchObject({
      outcome: "set",
      binding: { agentAccount: true },
    });
    expect(await pausedAt(on.binding.id)).toBeNull();
  });

  test("a turn-on refused for a shared channel leaves the guest's pause in place", async () => {
    const { agentId, admin } = await world();
    const on = await set(admin, agentId, "C0SHAREDGUEST", true);
    if (on.outcome !== "set") throw new Error(on.outcome);
    await pauseForGuest(on.binding.id, new Date("2026-12-16T09:00:00.000Z"));
    await store().recordExternalShared(
      agentId,
      "C0SHAREDGUEST",
      true,
      new Date(),
    );
    expect(await set(admin, agentId, "C0SHAREDGUEST", true)).toEqual({
      outcome: "external_shared",
    });
    expect(await pausedAt(on.binding.id)).toBe("2026-12-16T09:00:00.000Z");
  });
});

describe("the agent's account in every public channel", () => {
  const everyPublicChannel = (
    caller: Caller & { userId: string },
    agentId: string,
    on: boolean,
  ) =>
    createPostgresAgentStore(db).update({
      principal: caller,
      workspaceId: caller.ownerId,
      agentId,
      updatedBy: caller.userId,
      agentAccountPublicChannels: on,
    });
  const reads = async (installationId: string, channelId: string) =>
    (await store().resolveSlackChannel(installationId, channelId))
      ?.agentAccount;

  test("on, public channels before and after it read on; private ones, the DM and a shared one do not", async () => {
    const { agentId, admin, installationId } = await world();
    await set(admin, agentId, "C0BEFORE");
    await set(admin, agentId, "C0SHARED");
    await store().recordExternalShared(agentId, "C0SHARED", true, new Date());
    const saved = await everyPublicChannel(admin, agentId, true);
    expect(saved).toMatchObject({
      outcome: "updated",
      detail: { agent: { agent_account_public_channels: true } },
    });
    await store().ensureInvitedChannel(
      installationId,
      "C0AFTER",
      "public_channel",
    );
    const closed = await store().ensureInvitedChannel(
      installationId,
      "G0PRIVATE",
      "private_channel",
    );
    expect(await reads(installationId, "C0BEFORE")).toBe(true);
    expect(await reads(installationId, "C0AFTER")).toBe(true);
    expect(await reads(installationId, "C0SHARED")).toBe(false);
    expect(closed?.agentAccount).toBe(false);
    expect((await store().ensureDmBinding(installationId))?.agentAccount).toBe(
      false,
    );

    await everyPublicChannel(admin, agentId, false);
    expect(await reads(installationId, "C0BEFORE")).toBe(false);
    expect(await reads(installationId, "C0AFTER")).toBe(false);
  });

  test("a channel turned off by hand stays off, and one turned on by hand stays on after the setting goes", async () => {
    const { agentId, admin, installationId } = await world();
    await everyPublicChannel(admin, agentId, true);
    await set(admin, agentId, "C0OFF", false);
    await set(admin, agentId, "C0ON", true);
    expect(await reads(installationId, "C0OFF")).toBe(false);
    await everyPublicChannel(admin, agentId, false);
    expect(await reads(installationId, "C0ON")).toBe(true);
  });

  test("a guest's pause holds through the setting: only turning that channel on ends it", async () => {
    const { agentId, admin, installationId } = await world();
    await everyPublicChannel(admin, agentId, true);
    const bound = await set(admin, agentId, "C0GUEST");
    if (bound.outcome !== "set") throw new Error(bound.outcome);
    const channel = { installationId, channelId: "C0GUEST" };
    const pauses = createPostgresSurfaceGuestPauseStore(db);
    expect(await pauses.pause(channel)).toBe("paused");
    const at = await pausedAt(bound.binding.id);
    await pauses.guestsLeft(channel);
    await everyPublicChannel(admin, agentId, false);
    await everyPublicChannel(admin, agentId, true);
    expect(await pausedAt(bound.binding.id)).toBe(at);
    await set(admin, agentId, "C0GUEST", true);
    expect(await pauses.agentAccountOf(channel)).toEqual({
      on: true,
      guestPausedAt: null,
    });
  });

  describe("once the Slack app is removed and installed again", () => {
    const reinstall = async ({
      workspaceId,
      agentId,
      owner,
      key,
    }: Awaited<ReturnType<typeof world>>) => {
      await createPostgresSlackInstallStore(db).revokeInstallation(key, null);
      await registerSlackInstallation(db, { ...key, workspaceId });
      await verifySlackInstallation(db, { ...key, botUserId: "B0BOT" });
      const linked = await createPostgresAgentIdentityStore(db).link({
        principal: owner,
        workspaceId,
        agentId,
        key,
        credentialRef: `slack-bot-${randomUUID().slice(0, 8)}`,
      });
      if (linked.outcome !== "linked") throw new Error(linked.outcome);
      return linked;
    };
    const setting = async (agentId: string) =>
      (
        await db
          .select({ on: agents.agentAccountPublicChannels })
          .from(agents)
          .where(eq(agents.id, agentId))
      )[0]?.on;

    test("it and every channel's switch start off, whatever each was, until an admin turns them on", async () => {
      const at = await world();
      const { agentId, admin } = at;
      await everyPublicChannel(admin, agentId, true);
      await set(admin, agentId, "C0ON", true);
      await set(admin, agentId, "C0OFF", false);
      await set(admin, agentId, "C0GUEST");
      const pauses = createPostgresSurfaceGuestPauseStore(db);
      const paused = {
        installationId: at.installationId,
        channelId: "C0GUEST",
      };
      expect(await pauses.pause(paused)).toBe("paused");
      await pauses.guestsLeft(paused);

      const { identity, receiptId } = await reinstall(at);
      expect(await setting(agentId)).toBe(false);
      const [receipt] = await db
        .select({ result: receipts.result })
        .from(receipts)
        .where(eq(receipts.id, receiptId));
      expect(receipt?.result).toMatchObject({
        agent_account_public_channels: false,
      });
      const channels = ["C0ON", "C0OFF", "C0GUEST", "C0NEW"];
      for (const channelId of channels) {
        await store().ensureInvitedChannel(
          identity.installationId,
          channelId,
          "public_channel",
        );
        expect(await reads(identity.installationId, channelId)).toBe(false);
      }

      await everyPublicChannel(admin, agentId, true);
      for (const channelId of channels) {
        expect(await reads(identity.installationId, channelId)).toBe(true);
      }
    });

    test("an agent linked for the first time keeps what an admin set before", async () => {
      const at = await world();
      const other = randomUUID();
      await fixtureAgent(db, {
        id: other,
        workspaceId: at.workspaceId,
        managingTeamId: await fixtureTeam(db, at.workspaceId),
        slug: `a-${other.slice(0, 8)}`,
        name: "bot",
      });
      await everyPublicChannel(at.owner, other, true);
      await everyPublicChannel(at.admin, at.agentId, true);
      await reinstall({
        ...at,
        agentId: other,
        key: { ...at.key, appId: `A${randomUUID().slice(0, 8).toUpperCase()}` },
      });
      expect(await setting(other)).toBe(true);
      expect(await setting(at.agentId)).toBe(true);
    });
  });

  test("someone who does not manage the agent is refused, a change keeps a receipt, and no one is told", async () => {
    const { workspaceId, agentId, admin } = await world();
    const member = await person(workspaceId, "member");
    expect(await everyPublicChannel(member, agentId, true)).toEqual({
      outcome: "outranked",
    });
    await everyPublicChannel(admin, agentId, true);
    await everyPublicChannel(admin, agentId, true);
    const said = await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(eq(receipts.operation, "update_agent"));
    expect(said.map((row) => row.result)).toMatchObject([
      { agent_account_public_channels: true },
    ]);
    expect(await db.select().from(slackOutbox)).toEqual([]);
  });
});

/**
 * The world with the agent's app row, and Slack accounts linked to its admin
 * and to people who are told nothing: a workspace admin and a member.
 */
async function toldWorld() {
  const at = await world();
  await db.insert(slackApps).values({
    id: randomUUID(),
    workspaceId: at.workspaceId,
    kind: "agent",
    agentId: at.agentId,
    state: "created",
    appId: at.key.appId,
    clientId: `1.${randomUUID().slice(0, 8)}`,
    redirectUrl: "https://example.invalid/slack/callback",
  });
  const second = await person(at.workspaceId, "member");
  await db.insert(agentAdmins).values({
    workspaceId: at.workspaceId,
    agentId: at.agentId,
    userId: second.userId,
  });
  const bystander = await person(at.workspaceId, "member");
  const slackIds = new Map<string, string>();
  for (const { userId } of [at.admin, second, at.owner, bystander]) {
    const slackUserId = `U${randomUUID().slice(0, 8).toUpperCase()}`;
    if (userId === at.admin.userId || userId === second.userId) {
      slackIds.set(userId, slackUserId);
    }
    await db.insert(linkedAccounts).values({
      id: randomUUID(),
      workspaceId: at.workspaceId,
      userId,
      provider: "slack",
      externalTenant: at.key.teamId,
      externalUserId: slackUserId,
      verifiedVia: "slack_oidc",
      verifiedAt: new Date(),
    });
  }
  return { ...at, slackIds };
}

async function told() {
  return (
    await db
      .select({
        channelId: slackOutbox.channelId,
        threadTs: slackOutbox.threadTs,
        text: sql<string>`${slackOutbox.body} ->> 'text'`,
        kind: slackOutbox.kind,
      })
      .from(slackOutbox)
  ).sort((a, b) =>
    `${a.channelId}${a.text}`.localeCompare(`${b.channelId}${b.text}`),
  );
}

const en = SLACK_NOTICE_MESSAGES.en;

describe("a guest's pause of a channel's agent account", () => {
  const pauses = () => createPostgresSurfaceGuestPauseStore(db);

  test("pauses an account that is on once, with a receipt, the channel's line and one direct message to each admin", async () => {
    const { agentId, admin, installationId, slackIds } = await toldWorld();
    const on = await set(admin, agentId, "C0GUEST", true);
    if (on.outcome !== "set") throw new Error(on.outcome);
    const channel = { installationId, channelId: "C0GUEST" };

    expect(await pauses().pause(channel)).toBe("paused");
    const at = await pausedAt(on.binding.id);
    expect(at).not.toBeNull();
    expect(await pauses().agentAccountOf(channel)).toEqual({
      on: true,
      guestPausedAt: new Date(at ?? ""),
    });
    // A second guest, or the same event again, writes and tells nothing.
    expect(await pauses().pause(channel)).toBe("not_on");
    expect(await pausedAt(on.binding.id)).toBe(at);

    const admins = [...slackIds.values()].map((channelId) => ({
      channelId,
      threadTs: "",
      text: en.agentAccountGuestPausedAdmin,
      kind: "agent_admin_dm" as const,
    }));
    expect(await told()).toEqual(
      [
        {
          channelId: "C0GUEST",
          threadTs: "",
          text: en.agentAccountGuestPaused,
          kind: "channel_scope_notice" as const,
        },
        ...admins,
      ].sort((a, b) =>
        `${a.channelId}${a.text}`.localeCompare(`${b.channelId}${b.text}`),
      ),
    );
    const said = await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(
        sql`${receipts.result} ->> 'agent_account_guest_paused_at' IS NOT NULL`,
      );
    expect(said.map((row) => row.result)).toMatchObject([
      {
        surface_binding_id: on.binding.id,
        agent_account: true,
        agent_account_guest_paused_at: at,
      },
    ]);
  });

  test("the channel's line is in the language the release fixed, else its publisher's, else English", async () => {
    for (const at of PUBLISHED_NOTICE_LOCALE_CASES) {
      const { agentId, admin, installationId } = await toldWorld();
      await publishForNotice(client, agentId, at);
      await set(admin, agentId, "C0GUEST", true);
      await pauses().pause({ installationId, channelId: "C0GUEST" });
      const lines = (await told()).filter(
        ({ kind }) => kind === "channel_scope_notice",
      );
      expect(lines.map(({ text }) => text)).toEqual([
        SLACK_NOTICE_MESSAGES[at.expected].agentAccountGuestPaused,
      ]);
      await db.delete(slackOutbox);
    }
  });

  test("an account that is off, and a channel with no binding, are not paused and no one is told", async () => {
    const { agentId, admin, installationId } = await toldWorld();
    const off = await set(admin, agentId, "C0OFF");
    if (off.outcome !== "set") throw new Error(off.outcome);
    expect(await pauses().pause({ installationId, channelId: "C0OFF" })).toBe(
      "not_on",
    );
    expect(
      await pauses().pause({ installationId, channelId: "C0NOBINDING" }),
    ).toBe("not_on");
    expect(
      await pauses().agentAccountOf({
        installationId,
        channelId: "C0NOBINDING",
      }),
    ).toBeNull();
    expect(await pausedAt(off.binding.id)).toBeNull();
    expect(await told()).toEqual([]);
  });

  test("guests leaving tell each admin once a pause and keep it; an admin's turn-on ends it, and the next guest pauses and tells again", async () => {
    const { agentId, admin, installationId, slackIds } = await toldWorld();
    const on = await set(admin, agentId, "C0GUEST", true);
    if (on.outcome !== "set") throw new Error(on.outcome);
    const channel = { installationId, channelId: "C0GUEST" };
    expect(await pauses().guestsLeft(channel)).toBe("not_paused");

    expect(await pauses().pause(channel)).toBe("paused");
    const first = await pausedAt(on.binding.id);
    expect(await pauses().guestsLeft(channel)).toBe("told");
    // A guest who comes and goes again while it stays paused.
    expect(await pauses().guestsLeft(channel)).toBe("told");
    expect(await pausedAt(on.binding.id)).toBe(first);
    const left = (await told()).filter(
      (row) => row.text === en.agentAccountGuestsLeftAdmin,
    );
    expect(left.map((row) => row.channelId).sort()).toEqual(
      [...slackIds.values()].sort(),
    );

    expect(await set(admin, agentId, "C0GUEST", true)).toMatchObject({
      outcome: "set",
    });
    expect(await pausedAt(on.binding.id)).toBeNull();
    expect(await pauses().guestsLeft(channel)).toBe("not_paused");
    expect(await pauses().pause(channel)).toBe("paused");
    expect(await pausedAt(on.binding.id)).not.toBe(first);
    const rows = await told();
    expect(rows.filter((row) => row.channelId === "C0GUEST")).toHaveLength(2);
    expect(
      rows.filter((row) => row.text === en.agentAccountGuestPausedAdmin),
    ).toHaveLength(2 * slackIds.size);
    expect(
      rows.filter((row) => row.text === en.agentAccountGuestsLeftAdmin),
    ).toHaveLength(slackIds.size);
  });

  test("[보안] while the agent is emergency-stopped the pause, which its settings show, is told to no admin, and guests leaving, which nothing else says, is", async () => {
    const { workspaceId, agentId, owner, admin, installationId } =
      await toldWorld();
    await set(admin, agentId, "C0GUEST", true);
    const stop = await createPostgresAgentEmergencyStopStore(db).stop({
      principal: owner,
      workspaceId,
      agentId,
      reason: "a drill",
    });
    expect(stop.outcome).toBe("stopped");
    const channel = { installationId, channelId: "C0GUEST" };
    expect(await pauses().pause(channel)).toBe("paused");
    expect(await pauses().guestsLeft(channel)).toBe("told");
    const sent = await createPostgresSlackOutboxStore(db).claim({
      limit: 10,
      leaseMs: 30_000,
    });
    expect(sent.map(({ kind, body }) => [kind, body.text])).toEqual(
      Array(2).fill(["agent_admin_dm", en.agentAccountGuestsLeftAdmin]),
    );
  });

  test("[보안] a share turns the channel's own switches off under an emergency stop of the agent too, and tells its admins only with none", async () => {
    for (const stopped of [false, true]) {
      const { workspaceId, agentId, owner, admin, slackIds } =
        await toldWorld();
      const on = await set(admin, agentId, "C0SHARED", true);
      if (on.outcome !== "set") throw new Error(on.outcome);
      const bound = eq(surfaceBindings.id, on.binding.id);
      await db
        .update(surfaceBindings)
        .set({ externalShared: false, sharedTools: true, sharedFiles: true })
        .where(bound);
      if (stopped) {
        await createPostgresAgentEmergencyStopStore(db).stop({
          principal: owner,
          workspaceId,
          agentId,
          reason: "a drill",
        });
      }
      const heard = await externalSharingRecords(db).recordExternalShared(
        agentId,
        "C0SHARED",
        true,
        new Date(Date.now() + 1_000),
        ["T0OTHER"],
      );
      expect(heard).toBe("external");
      const [now] = await db
        .select({
          tools: surfaceBindings.sharedTools,
          files: surfaceBindings.sharedFiles,
        })
        .from(surfaceBindings)
        .where(bound);
      expect(now).toEqual({ tools: false, files: false });
      const sent = (
        await createPostgresSlackOutboxStore(db).claim({
          limit: 50,
          leaseMs: 30_000,
        })
      ).filter((row) => row.agentId === agentId);
      expect([stopped, sent.map(({ body }) => body.text)]).toEqual([
        stopped,
        stopped ? [] : Array(slackIds.size).fill(en.channelSharedAdmin),
      ]);
    }
  });

  test("a line to an admin goes only while that person is one", async () => {
    const { agentId, admin, installationId, slackIds } = await toldWorld();
    await set(admin, agentId, "C0GUEST", true);
    await pauses().pause({ installationId, channelId: "C0GUEST" });
    await db.delete(agentAdmins).where(eq(agentAdmins.userId, admin.userId));
    const rows = await db
      .select({ channelId: slackOutbox.channelId })
      .from(slackOutbox)
      .where(
        and(
          eq(slackOutbox.kind, "agent_admin_dm"),
          agentAdminDmHolds(db, sql`${slackOutbox}`),
        ),
      );
    expect(rows.map((row) => row.channelId)).toEqual(
      [...slackIds].filter(([id]) => id !== admin.userId).map(([, id]) => id),
    );
  });
});
