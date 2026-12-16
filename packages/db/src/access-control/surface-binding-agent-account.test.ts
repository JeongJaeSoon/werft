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
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentAdmins,
  linkedAccounts,
  memberships,
  receipts,
  slackApps,
  slackOutbox,
  surfaceBindings,
  users,
  workspaces,
} from "../schema.ts";
import {
  registerSlackInstallation,
  verifySlackInstallation,
} from "../surface/slack-installations.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import {
  fixtureTeam,
  holdFixtureTeam,
  joinFixtureTeam,
} from "../testing/fixture-team.ts";
import { createPostgresAgentIdentityStore } from "./agent-identities.ts";
import { createPostgresSurfaceGuestPauseStore } from "./surface-binding-guest-pause.ts";
import { createPostgresSurfaceBindingStore } from "./surface-bindings.ts";

// Whether a channel's MCP calls may use the agent's own account: off unless
// one of the agent's admins turns it on, never where another organization
// shares the channel, and paused while a guest is in it. Nothing reads it yet.

const MANAGERS: readonly WorkspaceRole[] = ["admin"];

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
    managerRoles: MANAGERS,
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
    managerRoles: MANAGERS,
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
    expect(await stored(saved.binding.id)).toBe(false);

    const invited = await store().ensureInvitedChannel(
      installationId,
      "C0INVITED",
      "public_channel",
    );
    expect(invited?.agentAccount).toBe(false);
    expect(await stored(invited?.id ?? "")).toBe(false);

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
    expect(await stored(oldId)).toBe(false);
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
    expect(await stored(bound.binding.id)).toBe(false);
  });

  test("on is refused where Slack last said another organization shares the channel, and the row stays as it was", async () => {
    const { agentId, admin } = await world();
    const bound = await set(admin, agentId, "C0SHARED");
    if (bound.outcome !== "set") throw new Error(bound.outcome);
    await store().recordExternalShared(agentId, "C0SHARED", true, new Date());
    expect(await set(admin, agentId, "C0SHARED", true)).toEqual({
      outcome: "external_shared",
    });
    expect(await stored(bound.binding.id)).toBe(false);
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

/** The world with the agent's app row, and Slack accounts linked to its admins. */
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
  const slackIds = new Map<string, string>();
  for (const userId of [at.owner.userId, at.admin.userId]) {
    const slackUserId = `U${randomUUID().slice(0, 8).toUpperCase()}`;
    slackIds.set(userId, slackUserId);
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
  // A member who is no admin, with a linked account, is never told.
  const bystander = await person(at.workspaceId, "member");
  await db.insert(linkedAccounts).values({
    id: randomUUID(),
    workspaceId: at.workspaceId,
    userId: bystander.userId,
    provider: "slack",
    externalTenant: at.key.teamId,
    externalUserId: `U${randomUUID().slice(0, 8).toUpperCase()}`,
    verifiedVia: "slack_oidc",
    verifiedAt: new Date(),
  });
  return { ...at, slackIds };
}

async function told() {
  return (
    await db
      .select({
        channelId: slackOutbox.channelId,
        threadTs: slackOutbox.threadTs,
        text: sql<string>`${slackOutbox.body} ->> 'text'`,
        look: sql<string>`${slackOutbox.body} ->> 'look'`,
      })
      .from(slackOutbox)
      .where(eq(slackOutbox.kind, "agent_account_notice"))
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
      look: "notice",
    }));
    expect(await told()).toEqual(
      [
        {
          channelId: "C0GUEST",
          threadTs: "",
          text: en.agentAccountGuestPaused,
          look: "notice",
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

  test("the outbox CHECKs take the new kind at a channel and at a person, and still take an older image's rows", async () => {
    const { workspaceId, agentId, installationId } = await toldWorld();
    const insert = (kind: string, channelId: string) =>
      client.query(
        `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
           installation_id, kind, channel_id, thread_ts, body, dedupe_key)
         SELECT $1, $2, $3, a.id, $4, $5, $6, '', '{"text":"x"}'::jsonb, $7
         FROM slack_apps a WHERE a.agent_id = $3`,
        [
          randomUUID(),
          workspaceId,
          agentId,
          installationId,
          kind,
          channelId,
          randomUUID(),
        ],
      );
    await insert("agent_account_notice", "C0GUEST");
    await insert("agent_account_notice", "U0ADMIN");
    // What an image before this change writes.
    await insert("approval_dm", "U0APPROVER");
    await insert("emergency_stop_notice", "C0OPS");
    await expect(insert("emergency_stop_notice", "U0PERSON")).rejects.toThrow();
    await expect(insert("later_kind", "C0OPS")).rejects.toThrow();
  });
});
