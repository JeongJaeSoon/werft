import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  DEFAULT_SURFACE_CEILING,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import { type Caller, callerFor } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentAdmins,
  memberships,
  receipts,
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
import { createPostgresSurfaceBindingStore } from "./surface-bindings.ts";

// Whether a channel's MCP calls may use the agent's own account: off unless
// one of the agent's admins turns it on, and never where another
// organization shares the channel. Nothing reads it yet.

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
    admin,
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

/** What the guest notice will write; nothing in this change writes it. */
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
