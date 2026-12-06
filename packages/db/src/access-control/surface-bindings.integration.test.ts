import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  DEFAULT_SURFACE_CEILING,
  type SurfaceChannelKind,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import { type Caller, callerFor } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq, inArray } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createPostgresConversationStore } from "../conversations/conversation-store.ts";
import { holdBufferedInput } from "../conversations/judgment-buffer.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agents,
  memberships,
  receipts,
  slackChannelLifecycle,
  surfaceBindings,
  users,
  workspaces,
} from "../schema.ts";
import {
  registerSlackInstallation,
  verifySlackInstallation,
} from "../surface/slack-installations.ts";
import { emptyAdminTeam } from "../testing/empty-admin-team.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { waitsOn } from "../testing/lock-wait.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { createDatabaseAgentAuthority } from "./agent-authority.ts";
import { createPostgresAgentIdentityStore } from "./agent-identities.ts";
import { createPostgresSurfaceBindingStore } from "./surface-bindings.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

const MANAGERS: readonly WorkspaceRole[] = ["admin", "admin"];

async function refusal(query: PromiseLike<unknown>): Promise<string> {
  try {
    await query;
  } catch (error) {
    return String((error as { cause?: Error }).cause?.message ?? error);
  }
  return "accepted";
}

integration("surface bindings on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "surface_bindings_it" });
    pool = new Pool({ connectionString: database.url, max: 8 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  const store = () => createPostgresSurfaceBindingStore(db);

  async function workspace() {
    const workspaceId = randomUUID();
    const slug = `ws-${workspaceId.slice(0, 8)}`;
    await db.insert(workspaces).values({ id: workspaceId, slug, name: slug });
    return workspaceId;
  }

  async function person(
    workspaceId: string,
    role: WorkspaceRole,
  ): Promise<Caller> {
    const userId = randomUUID();
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: role,
    });
    await db.insert(memberships).values({ workspaceId, userId, role });
    return callerFor(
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
  }

  // An agent linked to its own Slack app; fixture ids shaped like Slack's.
  async function slackAgent(owner: Caller, teamId?: string) {
    const workspaceId = owner.ownerId;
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
      teamId: teamId ?? `T${randomUUID().slice(0, 8).toUpperCase()}`,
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
    return {
      agentId,
      key,
      identityId: linked.identity.id,
      installationId: linked.identity.installationId,
    };
  }

  const setAs = (
    caller: Caller,
    agentId: string,
    channel: {
      channelId: string | null;
      channelKind?: SurfaceChannelKind;
      mode?: "off" | "on";
      listen?: "free" | "mention" | "off";
      reportMode?: "notify_only" | "progress" | "per_step" | null;
      home?: boolean;
    },
  ) =>
    store().set({
      principal: caller,
      workspaceId: caller.ownerId,
      agentId,
      channelId: channel.channelId,
      channelKind:
        channel.channelKind ??
        (channel.channelId === null ? "dm" : "public_channel"),
      mode: channel.mode ?? "on",
      ...(channel.listen === undefined ? {} : { listen: channel.listen }),
      ...(channel.reportMode === undefined
        ? {}
        : { reportMode: channel.reportMode }),
      home: channel.home ?? false,
      ceiling: DEFAULT_SURFACE_CEILING,
      managerRoles: MANAGERS,
    });

  test("a new binding listens to every message, even for an agent that waits for a mention", async () => {
    const owner = await person(await workspace(), "admin");
    const { agentId, installationId } = await slackAgent(owner);
    await db
      .update(agents)
      .set({ slackMentionOnly: true })
      .where(eq(agents.id, agentId));

    const set = await setAs(owner, agentId, { channelId: "C0NEWSET" });
    const invited = await store().ensureInvitedChannel(
      installationId,
      "C0NEWINVITE",
      "public_channel",
    );
    const dm = await store().ensureDmBinding(installationId);
    expect([
      set.outcome === "set" ? set.binding.listen : set.outcome,
      invited?.listen,
      dm?.listen,
    ]).toEqual(["free", "free", "free"]);
    const [agent] = await db
      .select({ mentionOnly: agents.slackMentionOnly })
      .from(agents)
      .where(eq(agents.id, agentId));
    expect(agent).toEqual({ mentionOnly: true });
  });

  test("a save without listen keeps the channel's; a save with it changes it and its receipt says so", async () => {
    const owner = await person(await workspace(), "admin");
    const { agentId } = await slackAgent(owner);
    const first = await setAs(owner, agentId, { channelId: "C0KEEP" });
    if (first.outcome !== "set") throw new Error(first.outcome);
    // As migration 0317 leaves a channel of an agent that waits for a mention.
    await db
      .update(surfaceBindings)
      .set({ listen: "mention" })
      .where(eq(surfaceBindings.id, first.binding.id));

    // The web console sends no listen.
    const kept = await setAs(owner, agentId, {
      channelId: "C0KEEP",
      mode: "off",
    });
    expect(kept).toMatchObject({
      outcome: "set",
      binding: { id: first.binding.id, mode: "off", listen: "mention" },
    });

    const changed = await setAs(owner, agentId, {
      channelId: "C0KEEP",
      listen: "off",
    });
    expect(changed).toMatchObject({
      outcome: "set",
      binding: { mode: "on", listen: "off" },
    });
    const [receipt] = await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(
        eq(receipts.id, changed.outcome === "set" ? changed.receiptId : ""),
      );
    expect(receipt?.result).toMatchObject({ mode: "on", listen: "off" });
  });

  test("a new channel picks no report mode; a save without one keeps the channel's, null picks none again, and the receipt says which", async () => {
    const owner = await person(await workspace(), "admin");
    const { agentId } = await slackAgent(owner);
    const first = await setAs(owner, agentId, { channelId: "C0REPORT" });
    expect(first).toMatchObject({
      outcome: "set",
      binding: { reportMode: null },
    });
    const picked = await setAs(owner, agentId, {
      channelId: "C0REPORT",
      reportMode: "notify_only",
    });
    expect(picked).toMatchObject({
      outcome: "set",
      binding: { reportMode: "notify_only" },
    });
    // Every other save of the web console sends no report mode.
    const kept = await setAs(owner, agentId, {
      channelId: "C0REPORT",
      mode: "off",
    });
    expect(kept).toMatchObject({
      outcome: "set",
      binding: { mode: "off", reportMode: "notify_only" },
    });
    const unset = await setAs(owner, agentId, {
      channelId: "C0REPORT",
      reportMode: null,
    });
    expect(unset).toMatchObject({
      outcome: "set",
      binding: { reportMode: null },
    });
    const results = await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(
        inArray(
          receipts.id,
          [picked, unset].map((set) =>
            set.outcome === "set" ? set.receiptId : "",
          ),
        ),
      );
    expect(
      results.map(
        ({ result }) => (result as { report_mode: unknown }).report_mode,
      ),
    ).toEqual(expect.arrayContaining(["notify_only", null]));
  });

  test("a save that listens to less says how many held messages it dropped", async () => {
    const owner = await person(await workspace(), "admin");
    const { agentId, key } = await slackAgent(owner);
    await db
      .update(agents)
      .set({ conversationRollout: "shadow" })
      .where(eq(agents.id, agentId));
    const free = await setAs(owner, agentId, { channelId: "C0HEARD" });
    expect(free).toMatchObject({ outcome: "set", droppedBuffered: 0 });
    const conversations = createPostgresConversationStore(db);
    const conversation = await conversations.findOrCreateConversation({
      kind: "channel",
      workspaceId: owner.ownerId,
      agentId,
      teamId: key.teamId,
      channelId: "C0HEARD",
    });
    const topic = await conversations.findOrCreateThreadTopic(conversation.id, {
      teamId: key.teamId,
      channelId: "C0HEARD",
      threadTs: "100.000100",
    });
    for (const ts of ["100.000100", "100.000200"]) {
      const held = await db.transaction((tx) =>
        holdBufferedInput(
          tx as unknown as Database,
          { workspaceId: owner.ownerId, agentId, teamId: key.teamId },
          {
            topicId: topic.id,
            channelId: "C0HEARD",
            ts,
            buffered: { body: "unmentioned", slackUserId: "U0PERSON" },
          },
          100,
        ),
      );
      expect(held.outcome).toBe("held");
    }

    expect(
      await setAs(owner, agentId, { channelId: "C0HEARD", listen: "mention" }),
    ).toMatchObject({ outcome: "set", droppedBuffered: 2 });
    // Nothing is left to drop.
    expect(
      await setAs(owner, agentId, { channelId: "C0HEARD", listen: "off" }),
    ).toMatchObject({ outcome: "set", droppedBuffered: 0 });
  });

  test("a channel's binding is stored, resolved and replaced in place", async () => {
    const owner = await person(await workspace(), "admin");
    const { agentId, installationId } = await slackAgent(owner);

    const first = await setAs(owner, agentId, {
      channelId: "C0TEST",
      home: true,
    });
    expect(first.outcome).toBe("set");
    if (first.outcome !== "set") return;
    expect(first.binding).toMatchObject({
      agentId,
      installationId,
      channelId: "C0TEST",
      channelKind: "public_channel",
      mode: "on",
      home: true,
      ceiling: DEFAULT_SURFACE_CEILING,
      status: "ready",
      revision: 1,
    });
    expect(await store().resolveSlackChannel(installationId, "C0TEST")).toEqual(
      first.binding,
    );

    const off = await setAs(owner, agentId, {
      channelId: "C0TEST",
      mode: "off",
    });
    expect(off).toMatchObject({
      outcome: "set",
      binding: { id: first.binding.id, mode: "off", home: false, revision: 2 },
    });
    const [receipt] = await db
      .select()
      .from(receipts)
      .where(eq(receipts.id, off.outcome === "set" ? off.receiptId : ""));
    expect(receipt).toMatchObject({
      operation: "set_surface_binding",
      targetRef: {
        resource: { kind: "surface_binding", id: first.binding.id },
      },
      result: { mode: "off", channel_id: "C0TEST", revision: 2 },
    });
  });

  test("agentOf a binding is its agent, and nobody's from another workspace", async () => {
    const owner = await person(await workspace(), "admin");
    const { agentId } = await slackAgent(owner);
    const set = await setAs(owner, agentId, { channelId: "C0AGENT" });
    if (set.outcome !== "set") throw new Error(set.outcome);
    const authority = createDatabaseAgentAuthority(db);
    const resource = { kind: "surface_binding" as const, id: set.binding.id };

    expect(await authority.agentOf(owner.ownerId, resource)).toBe(agentId);
    expect(await authority.agentOf(await workspace(), resource)).toBeNull();
    expect(
      await authority.agentOf(owner.ownerId, {
        kind: "surface_binding",
        id: randomUUID(),
      }),
    ).toBeNull();
  });

  test("a channel and an install's DMs have one live binding each", async () => {
    const owner = await person(await workspace(), "admin");
    const { agentId, installationId } = await slackAgent(owner);
    const row = (externalSurfaceId: string | null) => ({
      id: randomUUID(),
      workspaceId: owner.ownerId,
      agentId,
      installationId,
      externalSurfaceId,
      surfaceKind: (externalSurfaceId === null
        ? "dm"
        : "private_channel") as SurfaceChannelKind,
      mode: "on" as const,
      ceilingActions: ["session.read"],
      ceilingDisclosure: "full" as const,
    });

    await db.insert(surfaceBindings).values(row("C0DUP"));
    expect(
      await refusal(db.insert(surfaceBindings).values(row("C0DUP"))),
    ).toContain("surface_bindings_channel_live_uniq");
    await db.insert(surfaceBindings).values(row(null));
    expect(
      await refusal(db.insert(surfaceBindings).values(row(null))),
    ).toContain("surface_bindings_dm_live_uniq");
    // Through the store the DM row is found again, not added twice.
    const dm = await setAs(owner, agentId, { channelId: null });
    expect(dm).toMatchObject({
      outcome: "set",
      binding: { channelId: null, channelKind: "dm", revision: 2 },
    });
    // A revoked row frees its channel for a new one.
    await db
      .update(surfaceBindings)
      .set({ status: "revoked", revokedAt: new Date() })
      .where(eq(surfaceBindings.externalSurfaceId, "C0DUP"));
    await db.insert(surfaceBindings).values(row("C0DUP"));
  });

  test("an agent has one home: setting another moves it", async () => {
    const owner = await person(await workspace(), "admin");
    const { agentId, installationId } = await slackAgent(owner);
    const first = await setAs(owner, agentId, {
      channelId: "C0HOME1",
      home: true,
    });
    const second = await setAs(owner, agentId, {
      channelId: "C0HOME2",
      home: true,
    });
    expect(second).toMatchObject({ outcome: "set", binding: { home: true } });
    expect(
      await store().resolveSlackChannel(installationId, "C0HOME1"),
    ).toMatchObject({ home: false, revision: 2 });
    const listed = await store().list(owner.ownerId, agentId, 10);
    expect(listed.map((b) => [b.channelId, b.home])).toEqual([
      ["C0HOME2", true],
      ["C0HOME1", false],
    ]);
    // Written around the store, a second home is a unique violation.
    expect(
      await refusal(
        db
          .update(surfaceBindings)
          .set({ home: true })
          .where(
            eq(
              surfaceBindings.id,
              first.outcome === "set" ? first.binding.id : "",
            ),
          ),
      ),
    ).toContain("surface_bindings_home_live_uniq");
    // A DM is nobody's channel, so never home.
    expect(
      await refusal(
        db.insert(surfaceBindings).values({
          id: randomUUID(),
          workspaceId: owner.ownerId,
          agentId: (await slackAgent(owner)).agentId,
          installationId,
          surfaceKind: "dm",
          mode: "on",
          home: true,
          ceilingActions: [],
          ceilingDisclosure: "full",
        }),
      ),
    ).toContain("surface_bindings_dm_check");
  });

  test("a binding needs the agent's live identity and the caller's right", async () => {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "admin");
    const member = await person(workspaceId, "member");
    const { agentId } = await slackAgent(owner);
    const unlinked = randomUUID();
    await fixtureAgent(db, {
      id: unlinked,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: `a-${unlinked.slice(0, 8)}`,
      name: "bot",
    });

    expect(await setAs(member, agentId, { channelId: "C0X" })).toEqual({
      outcome: "outranked",
    });
    expect(await setAs(owner, unlinked, { channelId: "C0X" })).toEqual({
      outcome: "not_installed",
    });
    const stranger = await person(await workspace(), "admin");
    expect(await setAs(stranger, agentId, { channelId: "C0X" })).toEqual({
      outcome: "agent_not_found",
    });
  });

  test("an install linked to another agent starts with none of the old agent's channels", async () => {
    const owner = await person(await workspace(), "admin");
    const first = await slackAgent(owner);
    await setAs(owner, first.agentId, { channelId: "C0X", home: true });
    await setAs(owner, first.agentId, { channelId: null });
    const identities = createPostgresAgentIdentityStore(db);
    await identities.revoke({
      principal: owner,
      workspaceId: owner.ownerId,
      agentId: first.agentId,
      identityId: first.identityId,
      managerRoles: MANAGERS,
    });
    expect(
      await store().resolveSlackChannel(first.installationId, "C0X"),
    ).toBeNull();
    expect(await store().list(owner.ownerId, first.agentId, 10)).toEqual([]);

    const next = randomUUID();
    await fixtureAgent(db, {
      id: next,
      workspaceId: owner.ownerId,
      managingTeamId: await fixtureTeam(db, owner.ownerId),
      slug: `a-${next.slice(0, 8)}`,
      name: "bot",
    });
    const relinked = await identities.link({
      principal: owner,
      workspaceId: owner.ownerId,
      agentId: next,
      key: first.key,
      credentialRef: `slack-bot-${next.slice(0, 8)}`,
      managerRoles: MANAGERS,
    });
    expect(relinked.outcome).toBe("linked");
    const set = await setAs(owner, next, { channelId: "C0X", mode: "off" });
    expect(set).toMatchObject({
      outcome: "set",
      binding: { agentId: next, mode: "off", revision: 1 },
    });

    // A live row another agent kept from before is never rewritten.
    await db
      .update(surfaceBindings)
      .set({ agentId: first.agentId })
      .where(
        eq(surfaceBindings.id, set.outcome === "set" ? set.binding.id : ""),
      );
    expect(await setAs(owner, next, { channelId: "C0X" })).toEqual({
      outcome: "conflict",
    });
  });

  test("an invite binds an unbound channel once and leaves a bound one as it is", async () => {
    const owner = await person(await workspace(), "admin");
    const { agentId, installationId } = await slackAgent(owner);
    const invited = await store().ensureInvitedChannel(
      installationId,
      "G0INVITE",
      "private_channel",
    );
    expect(invited).toMatchObject({
      agentId,
      channelId: "G0INVITE",
      channelKind: "private_channel",
      status: "pending_approval",
      approvedAt: null,
      mode: "on",
      home: false,
      ceiling: DEFAULT_SURFACE_CEILING,
      membership: { state: "joined" },
      revision: 1,
    });
    expect(
      await store().ensureInvitedChannel(
        installationId,
        "G0INVITE",
        "private_channel",
      ),
    ).toEqual(invited);
    // Nobody set it, so nothing was receipted.
    const written = await db
      .select()
      .from(receipts)
      .where(eq(receipts.operation, "set_surface_binding"));
    expect(
      written.filter(
        (receipt) =>
          (receipt.targetRef as { resource?: { id?: string } }).resource?.id ===
          invited?.id,
      ),
    ).toEqual([]);

    await setAs(owner, agentId, { channelId: "C0OFF", mode: "off" });
    expect(
      await store().ensureInvitedChannel(
        installationId,
        "C0OFF",
        "public_channel",
      ),
    ).toMatchObject({ channelId: "C0OFF", mode: "off", revision: 1 });
    expect(await store().list(owner.ownerId, agentId, 10)).toHaveLength(2);
    expect(
      await store().ensureInvitedChannel(
        randomUUID(),
        "C0NONE",
        "public_channel",
      ),
    ).toBeNull();
  });

  test("a member's turn-on of one install's binding ends its stop alone: the other install's narrowed ceiling, its off and its stop stay (PostgreSQL)", async () => {
    const owner = await person(await workspace(), "admin");
    const member = await person(owner.ownerId, "member");
    const { agentId, key } = await slackAgent(owner);
    const first = await setAs(owner, agentId, { channelId: "C0TWO" });
    if (first.outcome !== "set") throw new Error(first.outcome);
    const secondKey = {
      appId: `A${randomUUID().slice(0, 8).toUpperCase()}`,
      teamId: key.teamId,
    };
    await registerSlackInstallation(db, {
      ...secondKey,
      workspaceId: owner.ownerId,
    });
    await verifySlackInstallation(db, { ...secondKey, botUserId: "B0TWO" });
    const linked = await createPostgresAgentIdentityStore(db).link({
      principal: owner,
      workspaceId: owner.ownerId,
      agentId,
      key: secondKey,
      credentialRef: `slack-bot-two-${agentId.slice(0, 8)}`,
      managerRoles: MANAGERS,
    });
    if (linked.outcome !== "linked") throw new Error(linked.outcome);
    const narrowedCeiling = {
      ...DEFAULT_SURFACE_CEILING,
      actions: DEFAULT_SURFACE_CEILING.actions.slice(0, 1),
    };
    const narrowed = await store().set({
      principal: owner,
      workspaceId: owner.ownerId,
      agentId,
      channelId: "C0TWO",
      channelKind: "public_channel",
      mode: "on",
      home: false,
      ceiling: narrowedCeiling,
      managerRoles: MANAGERS,
    });
    if (narrowed.outcome !== "set") throw new Error(narrowed.outcome);
    expect(narrowed.binding.id).not.toBe(first.binding.id);
    const stopped = await store().emergencyStop({
      principal: owner,
      workspaceId: owner.ownerId,
      agentId,
      bindingId: first.binding.id,
      reason: "a leak suspected",
      text: "stopped",
      managerRoles: MANAGERS,
    });
    expect(stopped.outcome).toBe("stopped");
    const rows = () =>
      db
        .select({
          id: surfaceBindings.id,
          mode: surfaceBindings.mode,
          actions: surfaceBindings.ceilingActions,
          stopped: surfaceBindings.emergencyStoppedAt,
          revision: surfaceBindings.revision,
        })
        .from(surfaceBindings)
        .where(eq(surfaceBindings.workspaceId, owner.ownerId));
    const receiptCount = async () =>
      (
        await db
          .select({ id: receipts.id })
          .from(receipts)
          .where(eq(receipts.ownerId, owner.ownerId))
      ).length;
    const before = await rows();
    const receiptsBefore = await receiptCount();

    const ended = await store().endEmergencyStop({
      principal: member,
      workspaceId: owner.ownerId,
      agentId,
      bindingId: first.binding.id,
      reason: "checked it",
      managerRoles: ["admin", "member"],
    });
    expect(ended).toMatchObject({
      outcome: "ended",
      bindingId: first.binding.id,
    });
    const after = await rows();
    expect(after).toHaveLength(before.length);
    const other = (list: typeof after) =>
      list.find((row) => row.id === narrowed.binding.id);
    expect(other(after)).toEqual(other(before));
    expect(other(after)).toMatchObject({
      mode: "off",
      actions: narrowedCeiling.actions,
    });
    expect(other(after)?.stopped).not.toBeNull();
    expect(after.find((row) => row.id === first.binding.id)).toMatchObject({
      mode: "on",
      actions: [...DEFAULT_SURFACE_CEILING.actions],
      stopped: null,
    });
    expect(await receiptCount()).toBe(receiptsBefore + 1);
  });

  test("a channel its admin turned on and then saved off stays off when a member ends an older version's stop of it (PostgreSQL)", async () => {
    const owner = await person(await workspace(), "admin");
    const member = await person(owner.ownerId, "member");
    const { agentId } = await slackAgent(owner);
    const bound = await setAs(owner, agentId, { channelId: "C0OLD" });
    if (bound.outcome !== "set") throw new Error(bound.outcome);
    const bindingId = bound.binding.id;
    const row = async () => {
      const [found] = await db
        .select({
          mode: surfaceBindings.mode,
          stopped: surfaceBindings.emergencyStoppedAt,
          prior: surfaceBindings.emergencyStopPriorMode,
        })
        .from(surfaceBindings)
        .where(eq(surfaceBindings.id, bindingId));
      return found;
    };
    const stopped = await store().emergencyStop({
      principal: owner,
      workspaceId: owner.ownerId,
      agentId,
      bindingId,
      reason: "a leak suspected",
      text: "stopped",
      managerRoles: MANAGERS,
    });
    expect(stopped.outcome).toBe("stopped");
    const on = await store().set({
      principal: owner,
      workspaceId: owner.ownerId,
      agentId,
      channelId: "C0OLD",
      channelKind: "public_channel",
      mode: "on",
      home: false,
      ceiling: DEFAULT_SURFACE_CEILING,
      managerRoles: MANAGERS,
      reason: "checked it",
    });
    expect(on.outcome).toBe("set");
    expect(await row()).toEqual({ mode: "on", stopped: null, prior: null });
    expect(
      (await setAs(owner, agentId, { channelId: "C0OLD", mode: "off" }))
        .outcome,
    ).toBe("set");
    expect(await row()).toEqual({ mode: "off", stopped: null, prior: null });
    // An older version's stop writes the mode and its marks, not the mode
    // it found.
    await db
      .update(surfaceBindings)
      .set({
        mode: "off",
        emergencyStoppedAt: new Date(),
        emergencyStoppedBy: owner.actor?.userId,
        emergencyStopReason: "stopped by an older version",
      })
      .where(eq(surfaceBindings.id, bindingId));
    const ended = await store().endEmergencyStop({
      principal: member,
      workspaceId: owner.ownerId,
      agentId,
      bindingId,
      reason: "checked it",
      managerRoles: ["admin", "member"],
    });
    expect(ended.outcome).toBe("ended");
    expect(await row()).toEqual({ mode: "off", stopped: null, prior: null });
  });

  describe("a private channel waits for one of the agent's admins", () => {
    const approve = (
      caller: Caller,
      agentId: string,
      bindingId: string,
      revision: number,
    ) =>
      store().approve({
        principal: caller,
        workspaceId: caller.ownerId,
        agentId,
        bindingId,
        revision,
      });
    const reject = (
      caller: Caller,
      agentId: string,
      bindingId: string,
      revision: number,
    ) =>
      store().reject({
        principal: caller,
        workspaceId: caller.ownerId,
        agentId,
        bindingId,
        revision,
      });

    async function waiting() {
      const owner = await person(await workspace(), "admin");
      const world = await slackAgent(owner);
      // As createAgent does: whoever makes the agent administers it.
      await db.insert(schema.agentAdmins).values({
        workspaceId: owner.ownerId,
        agentId: world.agentId,
        userId: owner.actor?.userId ?? "",
      });
      const saved = await setAs(owner, world.agentId, {
        channelId: "G0SECRET",
        channelKind: "private_channel",
      });
      if (saved.outcome !== "set") throw new Error(saved.outcome);
      return { owner, ...world, binding: saved.binding };
    }

    const operations = async (bindingId: string) =>
      (await db.select().from(receipts))
        .filter(
          (receipt) =>
            (receipt.targetRef as { resource?: { id?: string } }).resource
              ?.id === bindingId,
        )
        .map((receipt) => receipt.operation)
        .sort();

    test("a new private channel is saved waiting, with a set and a request receipt, and input does not resolve it", async () => {
      const { installationId, binding } = await waiting();
      expect(binding).toMatchObject({
        status: "pending_approval",
        approvedAt: null,
        channelKind: "private_channel",
        home: false,
        revision: 1,
      });
      expect(await operations(binding.id)).toEqual([
        "request_surface_binding",
        "set_surface_binding",
      ]);
      expect(
        await store().resolveSlackChannel(installationId, "G0SECRET"),
      ).toBeNull();
      expect(
        await store().findPendingApproval(installationId, "G0SECRET"),
      ).toEqual({ id: binding.id, revision: 1 });
      expect(
        await store().findLiveSlackChannel(installationId, "G0SECRET"),
      ).toEqual(binding);
    });

    test("saving a public channel stays ready; a pending one stays pending when edited", async () => {
      const { owner, agentId, installationId, binding } = await waiting();
      const open = await setAs(owner, agentId, { channelId: "C0OPEN" });
      expect(open).toMatchObject({
        outcome: "set",
        binding: { status: "ready" },
      });
      const edited = await setAs(owner, agentId, {
        channelId: "G0SECRET",
        channelKind: "private_channel",
        mode: "off",
      });
      expect(edited).toMatchObject({
        outcome: "set",
        binding: { id: binding.id, status: "pending_approval", revision: 2 },
      });
      expect(await operations(binding.id)).toEqual([
        "request_surface_binding",
        "set_surface_binding",
        "set_surface_binding",
      ]);
      expect(
        await store().resolveSlackChannel(installationId, "C0OPEN"),
      ).not.toBeNull();
    });

    test("a waiting channel cannot be the home, and the refusal leaves the old home alone", async () => {
      const { owner, agentId } = await waiting();
      await setAs(owner, agentId, { channelId: "C0HOME", home: true });
      expect(
        await setAs(owner, agentId, {
          channelId: "G0SECRET",
          channelKind: "private_channel",
          home: true,
        }),
      ).toEqual({ outcome: "pending_home" });
      expect((await store().list(owner.ownerId, agentId, 10))[0]).toMatchObject(
        { channelId: "C0HOME", home: true },
      );
      expect(
        await refusal(
          db
            .update(surfaceBindings)
            .set({ home: true })
            .where(eq(surfaceBindings.externalSurfaceId, "G0SECRET")),
        ),
      ).toContain("surface_bindings_pending_check");
    });

    test("approving makes it ready, stamps approved_at, bumps the revision and receipts the decision", async () => {
      const { owner, agentId, installationId, binding } = await waiting();
      const done = await approve(owner, agentId, binding.id, 1);
      expect(done).toMatchObject({
        outcome: "resolved",
        binding: { status: "ready", revision: 2 },
      });
      if (done.outcome !== "resolved") return;
      expect(done.binding.approvedAt).toBeInstanceOf(Date);
      expect(
        await store().resolveSlackChannel(installationId, "G0SECRET"),
      ).toEqual(done.binding);
      const [receipt] = await db
        .select()
        .from(receipts)
        .where(eq(receipts.id, done.receiptId));
      expect(receipt).toMatchObject({
        operation: "resolve_surface_binding",
        result: {
          decision: "approve",
          requested_by_user_id: owner.actor?.userId,
          revision: 2,
        },
      });
    });

    test("rejecting revokes it, frees the slot, and the bot is not asked to leave", async () => {
      const { owner, agentId, installationId, binding } = await waiting();
      const done = await reject(owner, agentId, binding.id, 1);
      expect(done).toMatchObject({
        outcome: "resolved",
        binding: { status: "revoked", revision: 2 },
      });
      expect(
        await store().findLiveSlackChannel(installationId, "G0SECRET"),
      ).toBeNull();
      const again = await setAs(owner, agentId, {
        channelId: "G0SECRET",
        channelKind: "private_channel",
      });
      expect(again).toMatchObject({
        outcome: "set",
        binding: { status: "pending_approval", revision: 1 },
      });
      if (again.outcome === "set") {
        expect(again.binding.id).not.toBe(binding.id);
      }
    });

    test("the same decision again replays with no new receipt; the other one, or a stale revision, is a conflict", async () => {
      const { owner, agentId, binding } = await waiting();
      const first = await approve(owner, agentId, binding.id, 1);
      expect(first.outcome).toBe("resolved");
      const before = await operations(binding.id);
      expect(await approve(owner, agentId, binding.id, 1)).toMatchObject({
        outcome: "replayed",
        binding: { status: "ready", revision: 2 },
      });
      expect(await operations(binding.id)).toEqual(before);
      expect(await reject(owner, agentId, binding.id, 1)).toEqual({
        outcome: "conflict",
      });
      expect(await approve(owner, agentId, binding.id, 0)).toEqual({
        outcome: "conflict",
      });

      const other = await waiting();
      expect(
        await approve(other.owner, other.agentId, other.binding.id, 7),
      ).toEqual({ outcome: "conflict" });
    });

    test("approve and reject racing take exactly one decision", async () => {
      const { owner, agentId, binding } = await waiting();
      const results = await Promise.all([
        approve(owner, agentId, binding.id, 1),
        reject(owner, agentId, binding.id, 1),
      ]);
      expect(results.map((result) => result.outcome).sort()).toEqual([
        "conflict",
        "resolved",
      ]);
      expect(
        (await operations(binding.id)).filter(
          (operation) => operation === "resolve_surface_binding",
        ),
      ).toHaveLength(1);
    });

    test("only the agent's admins decide: a workspace owner or admin who is not one, and a stranger, cannot", async () => {
      const { owner, agentId, binding } = await waiting();
      const workspaceId = owner.ownerId;
      const otherOwner = await person(workspaceId, "admin");
      const admin = await person(workspaceId, "admin");
      for (const caller of [otherOwner, admin]) {
        expect(await approve(caller, agentId, binding.id, 1)).toEqual({
          outcome: "outranked",
        });
        expect(await reject(caller, agentId, binding.id, 1)).toEqual({
          outcome: "outranked",
        });
      }
      const stranger = await person(await workspace(), "admin");
      expect(
        await store().approve({
          principal: stranger,
          workspaceId,
          agentId,
          bindingId: binding.id,
          revision: 1,
        }),
      ).toEqual({ outcome: "actor_inactive" });
      const member = await person(workspaceId, "member");
      await db
        .insert(schema.agentAdmins)
        .values({ workspaceId, agentId, userId: member.actor?.userId ?? "" });
      // A key its admin creator made decides nothing: only the person does.
      const memberKey = callerFor(
        {
          kind: "api_key",
          id: randomUUID(),
          owner_id: workspaceId,
          workspace_id: workspaceId,
          scopes: ["sessions:read", "sessions:write", "sessions:approve"],
        },
        { kind: "api" },
        randomUUID(),
        { creatorId: member.actor?.userId ?? null, kind: "personal" },
      );
      expect(await approve(memberKey, agentId, binding.id, 1)).toEqual({
        outcome: "outranked",
      });
      expect(await reject(memberKey, agentId, binding.id, 1)).toEqual({
        outcome: "outranked",
      });
      expect(await approve(member, agentId, binding.id, 1)).toMatchObject({
        outcome: "resolved",
      });
    });

    test("a live member of a team that administers the agent decides", async () => {
      const { owner, agentId, installationId, binding } = await waiting();
      const workspaceId = owner.ownerId;
      const member = await person(workspaceId, "member");
      const teamId = randomUUID();
      await db
        .insert(schema.memberTeams)
        .values({ id: teamId, workspaceId, name: "approvers" });
      await db.insert(schema.memberTeamMembers).values({
        id: randomUUID(),
        workspaceId,
        teamId,
        userId: member.actor?.userId ?? "",
      });
      expect(await approve(member, agentId, binding.id, 1)).toEqual({
        outcome: "outranked",
      });
      await db
        .insert(schema.agentAdminTeams)
        .values({ workspaceId, agentId, teamId });
      expect(await approve(member, agentId, binding.id, 1)).toMatchObject({
        outcome: "resolved",
      });
      expect(
        await store().resolveSlackChannel(installationId, "G0SECRET"),
      ).not.toBeNull();
    });

    test("an admin removed after the policy decided is refused when the transaction reads the admins", async () => {
      const { owner, agentId, installationId, binding } = await waiting();
      await emptyAdminTeam(db, owner.ownerId, agentId);
      await db
        .delete(schema.agentAdmins)
        .where(eq(schema.agentAdmins.agentId, agentId));
      expect(await approve(owner, agentId, binding.id, 1)).toEqual({
        outcome: "outranked",
      });
      expect(
        await store().findPendingApproval(installationId, "G0SECRET"),
      ).not.toBeNull();
    });

    test("a binding of another agent or workspace, or an unknown id, is not found", async () => {
      const { owner, agentId, binding } = await waiting();
      const elsewhere = await waiting();
      expect(await approve(owner, elsewhere.agentId, binding.id, 1)).toEqual({
        outcome: "not_found",
      });
      expect(await approve(owner, agentId, randomUUID(), 1)).toEqual({
        outcome: "not_found",
      });
      expect(await approve(owner, "not-a-uuid", binding.id, 1)).toEqual({
        outcome: "not_found",
      });
    });

    test("an invite makes a private channel wait, once, with an installation receipt; a bound channel is returned as it is", async () => {
      const owner = await person(await workspace(), "admin");
      const { installationId } = await slackAgent(owner);
      const first = await store().ensureInvitedChannel(
        installationId,
        "G0INVITED",
        "private_channel",
      );
      expect(first).toMatchObject({ status: "pending_approval" });
      const again = await store().ensureInvitedChannel(
        installationId,
        "G0INVITED",
        "private_channel",
      );
      expect(again).toEqual(first);
      const [request] = (await db.select().from(receipts)).filter(
        (receipt) =>
          receipt.operation === "request_surface_binding" &&
          (receipt.targetRef as { resource?: { id?: string } }).resource?.id ===
            first?.id,
      );
      expect(request).toMatchObject({
        actor: { principal: { kind: "installation", id: installationId } },
      });
      expect(await operations(first?.id ?? "")).toEqual([
        "request_surface_binding",
      ]);
      const open = await store().ensureInvitedChannel(
        installationId,
        "C0INVITED",
        "public_channel",
      );
      expect(open).toMatchObject({ status: "ready" });
    });

    test("a ready public channel that Slack calls private waits again, loses its home, and an approved private one is left alone", async () => {
      const owner = await person(await workspace(), "admin");
      const { agentId, installationId } = await slackAgent(owner);
      const open = await setAs(owner, agentId, {
        channelId: "C0TURNED",
        home: true,
      });
      if (open.outcome !== "set") throw new Error(open.outcome);
      const turned = await store().requireApproval(open.binding.id);
      expect(turned).toMatchObject({
        status: "pending_approval",
        channelKind: "private_channel",
        home: false,
        revision: 2,
      });
      expect(
        await store().resolveSlackChannel(installationId, "C0TURNED"),
      ).toBeNull();
      expect(await store().requireApproval(open.binding.id)).toBeNull();
      expect(await operations(open.binding.id)).toContain(
        "request_surface_binding",
      );
    });

    test("saving a channel bound as public with Slack's private kind waits again, whatever the old kind", async () => {
      const owner = await person(await workspace(), "admin");
      const { agentId } = await slackAgent(owner);
      await setAs(owner, agentId, { channelId: "G0KIND" });
      const redo = await setAs(owner, agentId, {
        channelId: "G0KIND",
        channelKind: "private_channel",
      });
      expect(redo).toMatchObject({
        outcome: "set",
        binding: { status: "pending_approval", channelKind: "private_channel" },
      });
    });

    test("an approved private channel keeps its approval through edits and an invite", async () => {
      const { owner, agentId, installationId, binding } = await waiting();
      await approve(owner, agentId, binding.id, 1);
      const edited = await setAs(owner, agentId, {
        channelId: "G0SECRET",
        channelKind: "private_channel",
        home: true,
      });
      expect(edited).toMatchObject({
        outcome: "set",
        binding: { status: "ready", home: true, revision: 3 },
      });
      expect(
        await store().ensureInvitedChannel(
          installationId,
          "G0SECRET",
          "private_channel",
        ),
      ).toMatchObject({ status: "ready", home: true });
    });

    // Slack times, in microseconds, after any approval made in these tests.
    const AFTER = (Date.now() + 60_000) * 1000;
    const at = (seconds: number) => AFTER + seconds * 1_000_000;

    async function approved() {
      const world = await waiting();
      const done = await approve(
        world.owner,
        world.agentId,
        world.binding.id,
        world.binding.revision,
      );
      if (done.outcome !== "resolved") throw new Error(done.outcome);
      return { ...world, binding: done.binding };
    }

    test("the bot leaving an approved private channel leaves it inactive, keeping its mode and ceiling", async () => {
      const { owner, agentId, installationId, binding } = await approved();
      const home = await setAs(owner, agentId, {
        channelId: "G0SECRET",
        channelKind: "private_channel",
        home: true,
        mode: "on",
      });
      if (home.outcome !== "set") throw new Error(home.outcome);
      expect(home.binding).toMatchObject({ status: "ready", home: true });

      expect(await store().botLeft(installationId, "G0SECRET", at(2))).toBe(
        true,
      );

      const after = await store().findLiveSlackChannel(
        installationId,
        "G0SECRET",
      );
      expect(after).toMatchObject({
        id: binding.id,
        status: "left",
        home: false,
        approvedAt: null,
        mode: "on",
        ceiling: binding.ceiling,
        membership: { state: "awaiting_invite", error: null },
        revision: home.binding.revision + 1,
      });
      expect(
        await store().resolveSlackChannel(installationId, "G0SECRET"),
      ).toBeNull();
      // Nothing waits for approval: there is no one to approve.
      expect(
        await store().findPendingApproval(installationId, "G0SECRET"),
      ).toBeNull();
      const receipt = (await db.select().from(receipts)).find(
        (row) =>
          row.operation === "set_surface_binding" &&
          (row.result as { reason?: string }).reason === "bot_left_channel",
      );
      expect(receipt?.actor).toMatchObject({
        principal: { kind: "installation", id: installationId },
        actor_user_id: null,
      });
      expect(receipt?.result).toMatchObject({
        status: "left",
        previous_status: "ready",
        lifecycle_us: at(2),
      });
      // A retried leave changes nothing and writes no second receipt.
      expect(await store().botLeft(installationId, "G0SECRET", at(2))).toBe(
        true,
      );
      expect(
        await store().findLiveSlackChannel(installationId, "G0SECRET"),
      ).toMatchObject({ status: "left", revision: home.binding.revision + 1 });
      expect(
        (await operations(binding.id)).filter(
          (op) => op === "set_surface_binding",
        ),
      ).toHaveLength(3);
    });

    test("an invite after the leave brings a left binding back to waiting, and it takes a new approval", async () => {
      const { owner, agentId, installationId, binding } = await approved();
      await store().botLeft(installationId, "G0SECRET", at(2));
      // The invite only finds the binding: it is still inactive until the
      // join is ordered against the leave.
      const invited = await store().ensureInvitedChannel(
        installationId,
        "G0SECRET",
        "private_channel",
      );
      expect(invited).toMatchObject({ id: binding.id, status: "left" });
      expect(
        await store().observeLifecycle(installationId, "G0SECRET", at(3)),
      ).toBe(true);
      expect(
        await store().recordJoin(installationId, "G0SECRET", binding.id, at(3)),
      ).toBe(true);
      const back = await store().findLiveSlackChannel(
        installationId,
        "G0SECRET",
      );
      expect(back).toMatchObject({
        id: binding.id,
        status: "pending_approval",
        home: false,
        approvedAt: null,
        membership: { state: "joined", error: null },
        // `binding` is the approved row: left (+1), then back to waiting (+1)
        revision: binding.revision + 2,
      });
      expect(
        await store().resolveSlackChannel(installationId, "G0SECRET"),
      ).toBeNull();
      // The same join again (a retry) does not wait a second time.
      expect(
        await store().recordJoin(installationId, "G0SECRET", binding.id, at(3)),
      ).toBe(true);
      expect(
        (await store().findLiveSlackChannel(installationId, "G0SECRET"))
          ?.revision,
      ).toBe(binding.revision + 2);
      const again = await approve(
        owner,
        agentId,
        binding.id,
        back?.revision ?? 0,
      );
      expect(again).toMatchObject({
        outcome: "resolved",
        binding: { status: "ready" },
      });
      expect(await operations(binding.id)).toEqual([
        "request_surface_binding",
        "request_surface_binding",
        "resolve_surface_binding",
        "resolve_surface_binding",
        "set_surface_binding",
        "set_surface_binding",
      ]);
    });

    test("a join that ties the leave, or has no time, cannot be ordered: the channel stays left", async () => {
      const { installationId, binding } = await approved();
      await store().botLeft(installationId, "G0SECRET", at(2));
      expect(
        await store().recordJoin(installationId, "G0SECRET", binding.id, at(2)),
      ).toBe(false);
      expect(
        await store().recordJoin(installationId, "G0SECRET", binding.id, null),
      ).toBe(false);
      expect(
        await store().findLiveSlackChannel(installationId, "G0SECRET"),
      ).toMatchObject({
        status: "left",
        membership: { state: "awaiting_invite", error: null },
      });
    });

    test("a leave of a channel already waiting leaves it, and a left channel can be neither approved nor rejected", async () => {
      const { owner, agentId, installationId, binding } = await waiting();
      expect(await store().botLeft(installationId, "G0SECRET", at(2))).toBe(
        true,
      );
      const left = await store().findLiveSlackChannel(
        installationId,
        "G0SECRET",
      );
      expect(left).toMatchObject({
        status: "left",
        revision: binding.revision + 1,
        membership: { state: "awaiting_invite", error: null },
      });
      expect(
        await approve(owner, agentId, binding.id, left?.revision ?? 0),
      ).toMatchObject({ outcome: "conflict" });
      expect(
        await reject(owner, agentId, binding.id, left?.revision ?? 0),
      ).toMatchObject({ outcome: "conflict" });
      expect(await operations(binding.id)).toEqual([
        "request_surface_binding",
        "set_surface_binding",
        "set_surface_binding",
      ]);
    });

    test("a console save keeps a left channel left, refuses it as home, and a channel found public is in use again", async () => {
      const { owner, agentId, installationId, binding } = await approved();
      await store().botLeft(installationId, "G0SECRET", at(2));
      const edited = await setAs(owner, agentId, {
        channelId: "G0SECRET",
        channelKind: "private_channel",
        mode: "off",
      });
      expect(edited).toMatchObject({
        outcome: "set",
        binding: { status: "left", mode: "off", approvedAt: null },
      });
      expect(
        await setAs(owner, agentId, {
          channelId: "G0SECRET",
          channelKind: "private_channel",
          home: true,
        }),
      ).toEqual({ outcome: "pending_home" });
      // Slack's answer in flight when the bot left must not write over it.
      await store().setMembership(binding.id, { state: "joined", error: null });
      expect(
        await store().findLiveSlackChannel(installationId, "G0SECRET"),
      ).toMatchObject({
        status: "left",
        membership: { state: "awaiting_invite", error: null },
      });
      const opened = await setAs(owner, agentId, {
        channelId: "G0SECRET",
        channelKind: "public_channel",
        mode: "on",
      });
      expect(opened).toMatchObject({
        outcome: "set",
        binding: { status: "ready", channelKind: "public_channel" },
      });
    });

    test("a join older than the newest noted event is refused; an equal time runs again, down to the microsecond", async () => {
      const { installationId } = await approved();
      expect(
        await store().observeLifecycle(installationId, "G0SECRET", at(6)),
      ).toBe(true);
      expect(
        await store().observeLifecycle(installationId, "G0SECRET", at(6) - 1),
      ).toBe(false);
      expect(
        await store().observeLifecycle(installationId, "G0SECRET", at(6)),
      ).toBe(true);
      // Two events in one millisecond are still told apart.
      const [noted] = await db
        .select()
        .from(slackChannelLifecycle)
        .where(eq(slackChannelLifecycle.installationId, installationId));
      expect(noted?.lastEventUs).toBe(at(6));
    });

    test("a rejoin of an approved private channel the bot is already in means a leave was missed: back to approval, no answer meanwhile", async () => {
      const { installationId, binding } = await approved();
      await store().setMembership(binding.id, { state: "joined", error: null });
      // Voided by the join's first look, before Slack is asked anything.
      expect(
        await store().observeLifecycle(installationId, "G0SECRET", at(6)),
      ).toBe(true);
      expect(
        await store().resolveSlackChannel(installationId, "G0SECRET"),
      ).toBeNull();
      // The late leave then finds it waiting already: nothing more to void.
      expect(await store().botLeft(installationId, "G0SECRET", at(5))).toBe(
        false,
      );
      expect(
        await store().findLiveSlackChannel(installationId, "G0SECRET"),
      ).toMatchObject({
        status: "pending_approval",
        revision: binding.revision + 1,
        membership: { state: "joined", error: null },
      });
    });

    test("a retried first join does not read as a rejoin; a newer join, or one with no time, does", async () => {
      const { installationId, binding } = await approved();
      // The bot was out when approved; the join that brings it in is not a rejoin.
      await store().setMembership(binding.id, {
        state: "awaiting_invite",
        error: null,
      });
      const ready = () =>
        store().resolveSlackChannel(installationId, "G0SECRET");
      expect(
        await store().observeLifecycle(installationId, "G0SECRET", at(6)),
      ).toBe(true);
      expect(
        await store().recordJoin(installationId, "G0SECRET", binding.id, at(6)),
      ).toBe(true);
      // The same event again, as after a crash before it was marked processed.
      expect(
        await store().observeLifecycle(installationId, "G0SECRET", at(6)),
      ).toBe(true);
      expect(await ready()).toMatchObject({ id: binding.id, status: "ready" });
      expect(
        await store().observeLifecycle(installationId, "G0SECRET", at(7)),
      ).toBe(true);
      expect(await ready()).toBeNull();

      // Back in approval's hands, a timeless join of a ready one voids too.
      const again = await approved();
      await store().setMembership(again.binding.id, {
        state: "joined",
        error: null,
      });
      expect(
        await store().observeLifecycle(again.installationId, "G0SECRET", null),
      ).toBe(true);
      expect(
        await store().resolveSlackChannel(again.installationId, "G0SECRET"),
      ).toBeNull();
    });

    test("a join seen whose Slack step failed still counts: the next join voids, however the membership reads", async () => {
      const { installationId, binding } = await approved();
      await store().setMembership(binding.id, {
        state: "awaiting_invite",
        error: null,
      });
      // The first join was noted, then Slack failed: no membership recorded.
      expect(
        await store().observeLifecycle(installationId, "G0SECRET", at(6)),
      ).toBe(true);
      expect(
        await store().resolveSlackChannel(installationId, "G0SECRET"),
      ).not.toBeNull();
      // The bot left unseen and came back: the second join is a new episode.
      expect(
        await store().observeLifecycle(installationId, "G0SECRET", at(8)),
      ).toBe(true);
      expect(
        await store().resolveSlackChannel(installationId, "G0SECRET"),
      ).toBeNull();
    });

    test("a join with no time cannot be told from a retry or a rejoin, so it asks for approval again, whatever the membership reads", async () => {
      const { installationId, binding } = await approved();
      await store().setMembership(binding.id, {
        state: "awaiting_invite",
        error: null,
      });
      expect(
        await store().observeLifecycle(installationId, "G0SECRET", null),
      ).toBe(true);
      expect(
        await store().resolveSlackChannel(installationId, "G0SECRET"),
      ).toBeNull();
    });

    test("one join handled twice at once, or again after a re-approval, voids once", async () => {
      const { owner, agentId, installationId, binding } = await approved();
      await store().setMembership(binding.id, { state: "joined", error: null });
      const seen = await Promise.all([
        store().observeLifecycle(installationId, "G0SECRET", at(6)),
        store().observeLifecycle(installationId, "G0SECRET", at(6)),
      ]);
      expect(seen).toEqual([true, true]);
      const waited = await store().findLiveSlackChannel(
        installationId,
        "G0SECRET",
      );
      expect(waited).toMatchObject({
        status: "pending_approval",
        revision: binding.revision + 1,
      });
      const again = await approve(
        owner,
        agentId,
        binding.id,
        waited?.revision ?? 0,
      );
      expect(again.outcome).toBe("resolved");
      expect(
        await store().observeLifecycle(installationId, "G0SECRET", at(6)),
      ).toBe(true);
      expect(
        await store().resolveSlackChannel(installationId, "G0SECRET"),
      ).toMatchObject({ id: binding.id, status: "ready" });
    });

    test("a leave older than a noted re-invite still voids an approval given before it, and leaves the membership alone", async () => {
      const { installationId, binding } = await approved();
      // The bot was out when the re-invite (later) was handled first.
      await store().setMembership(binding.id, {
        state: "awaiting_invite",
        error: null,
      });
      expect(
        await store().observeLifecycle(installationId, "G0SECRET", at(6)),
      ).toBe(true);
      expect(
        await store().recordJoin(installationId, "G0SECRET", binding.id, at(6)),
      ).toBe(true);
      expect(await store().botLeft(installationId, "G0SECRET", at(5))).toBe(
        false,
      );
      const after = await store().findLiveSlackChannel(
        installationId,
        "G0SECRET",
      );
      expect(after).toMatchObject({
        status: "pending_approval",
        approvedAt: null,
        membership: { state: "joined", error: null },
        revision: binding.revision + 1,
      });
      expect(
        await store().resolveSlackChannel(installationId, "G0SECRET"),
      ).toBeNull();
    });

    test("a leave the approval already knew of leaves it standing, however late it arrives; a newer one leaves the channel", async () => {
      const { owner, agentId, installationId, binding } = await waiting();
      // The leave was noted (and the bot invited again) before the approval.
      await store().observeLifecycle(installationId, "G0SECRET", at(4));
      const done = await approve(owner, agentId, binding.id, binding.revision);
      if (done.outcome !== "resolved") throw new Error(done.outcome);
      expect(await store().botLeft(installationId, "G0SECRET", at(3))).toBe(
        false,
      );
      expect(await store().botLeft(installationId, "G0SECRET", at(4))).toBe(
        true,
      );
      expect(
        await store().findLiveSlackChannel(installationId, "G0SECRET"),
      ).toMatchObject({ id: binding.id, status: "ready" });
      // One microsecond past what the approval knew is a new leave.
      expect(await store().botLeft(installationId, "G0SECRET", at(4) + 1)).toBe(
        true,
      );
      expect(
        await store().findLiveSlackChannel(installationId, "G0SECRET"),
      ).toMatchObject({ id: binding.id, status: "left" });
    });

    test("a join overtaken by a leave after its first check writes no membership", async () => {
      const { installationId, binding } = await approved();
      expect(
        await store().observeLifecycle(installationId, "G0SECRET", at(1)),
      ).toBe(true);
      expect(await store().botLeft(installationId, "G0SECRET", at(2))).toBe(
        true,
      );
      expect(
        await store().recordJoin(installationId, "G0SECRET", binding.id, at(1)),
      ).toBe(false);
      expect(
        await store().findLiveSlackChannel(installationId, "G0SECRET"),
      ).toMatchObject({
        status: "left",
        membership: { state: "awaiting_invite", error: null },
      });
      expect(
        await store().recordJoin(installationId, "G0SECRET", binding.id, at(3)),
      ).toBe(true);
      expect(
        await store().findLiveSlackChannel(installationId, "G0SECRET"),
      ).toMatchObject({
        status: "pending_approval",
        membership: { state: "joined", error: null },
      });
    });

    test("the order outlives the binding: an old join after a rejected channel's leave is dropped", async () => {
      const { owner, agentId, installationId, binding } = await waiting();
      await reject(owner, agentId, binding.id, binding.revision);
      await store().botLeft(installationId, "G0SECRET", at(9));
      expect(
        await store().observeLifecycle(installationId, "G0SECRET", at(8)),
      ).toBe(false);
      expect(
        await store().observeLifecycle(installationId, "G0SECRET", at(9) + 1),
      ).toBe(true);
    });

    test("a leave of an unbound channel binds nothing", async () => {
      const { installationId } = await waiting();
      expect(await store().botLeft(installationId, "G0NEVER", at(2))).toBe(
        true,
      );
      expect(
        await store().findLiveSlackChannel(installationId, "G0NEVER"),
      ).toBeNull();
    });

    test("a public channel the bot left stays ready and home and waits for an invite; an older leave changes nothing and a later join brings it back", async () => {
      const { owner, agentId, installationId } = await waiting();
      await setAs(owner, agentId, { channelId: "C0OPEN", home: true });
      expect(await store().botLeft(installationId, "C0OPEN", at(2))).toBe(true);
      const left = await store().resolveSlackChannel(installationId, "C0OPEN");
      expect(left).toMatchObject({
        status: "ready",
        home: true,
        membership: { state: "awaiting_invite", error: null },
      });
      if (left === null) throw new Error("no binding");
      await store().setMembership(left.id, { state: "joined", error: null });
      expect(await store().botLeft(installationId, "C0OPEN", at(1))).toBe(
        false,
      );
      expect(
        await store().resolveSlackChannel(installationId, "C0OPEN"),
      ).toMatchObject({ membership: { state: "joined", error: null } });
      await store().botLeft(installationId, "C0OPEN", at(4));
      expect(
        await store().observeLifecycle(installationId, "C0OPEN", at(5)),
      ).toBe(true);
      expect(
        await store().recordJoin(installationId, "C0OPEN", left.id, at(5)),
      ).toBe(true);
      expect(
        await store().resolveSlackChannel(installationId, "C0OPEN"),
      ).toMatchObject({
        status: "ready",
        home: true,
        membership: { state: "joined", error: null },
      });
    });

    describe("a channel Slack deleted is gone", () => {
      const reasonOf = async (bindingId: string, reason: string) =>
        (await db.select().from(receipts)).filter(
          (row) =>
            row.operation === "set_surface_binding" &&
            (row.targetRef as { resource?: { id?: string } }).resource?.id ===
              bindingId &&
            (row.result as { reason?: string }).reason === reason,
        );

      test("a deletion makes a private home, a waiting channel and a public one gone, inactive and kept; a retried one writes nothing", async () => {
        const { owner, agentId, installationId, binding } = await approved();
        const home = await setAs(owner, agentId, {
          channelId: "G0SECRET",
          channelKind: "private_channel",
          home: true,
        });
        if (home.outcome !== "set") throw new Error(home.outcome);
        // Before: the binding is in use and home.
        expect(home.binding).toMatchObject({ status: "ready", home: true });

        expect(
          await store().channelDeleted(installationId, "G0SECRET", at(2)),
        ).toBe(true);
        expect(
          await store().findLiveSlackChannel(installationId, "G0SECRET"),
        ).toMatchObject({
          id: binding.id,
          status: "gone",
          home: false,
          approvedAt: null,
          mode: "on",
          channelKind: "private_channel",
          ceiling: binding.ceiling,
          revision: home.binding.revision + 1,
        });
        expect(
          await store().resolveSlackChannel(installationId, "G0SECRET"),
        ).toBeNull();
        const [receipt] = await reasonOf(binding.id, "channel_deleted");
        expect(receipt?.actor).toMatchObject({
          principal: { kind: "installation", id: installationId },
        });
        expect(receipt?.result).toMatchObject({
          status: "gone",
          previous_status: "ready",
          lifecycle_us: at(2),
        });
        expect(
          await store().channelDeleted(installationId, "G0SECRET", at(2)),
        ).toBe(false);
        expect(await reasonOf(binding.id, "channel_deleted")).toHaveLength(1);

        const pending = await setAs(owner, agentId, {
          channelId: "G0WAIT",
          channelKind: "private_channel",
        });
        if (pending.outcome !== "set") throw new Error(pending.outcome);
        expect(pending.binding.status).toBe("pending_approval");
        await store().channelDeleted(installationId, "G0WAIT", null);
        expect(
          await store().findPendingApproval(installationId, "G0WAIT"),
        ).toBeNull();
        expect(
          (await store().findLiveSlackChannel(installationId, "G0WAIT"))
            ?.status,
        ).toBe("gone");

        await setAs(owner, agentId, { channelId: "C0OPEN" });
        await store().channelDeleted(installationId, "C0OPEN", at(3));
        expect(
          await store().findLiveSlackChannel(installationId, "C0OPEN"),
        ).toMatchObject({ status: "gone", channelKind: "public_channel" });
        // An unbound channel binds nothing.
        expect(
          await store().channelDeleted(installationId, "C0NEVER", at(3)),
        ).toBe(false);
        expect(
          await store().findLiveSlackChannel(installationId, "C0NEVER"),
        ).toBeNull();
      });

      let summaryTs = 1792800000;
      // A channel's summary at version 2 with a line of each version, and
      // the agent's engagement with a message in it.
      async function summarized(
        workspaceId: string,
        agentId: string,
        teamId: string,
        channelId: string,
      ) {
        const conversations = createPostgresConversationStore(db);
        await conversations.findOrCreateConversation({
          kind: "channel",
          workspaceId,
          agentId,
          teamId,
          channelId,
        });
        await pool.query(
          "INSERT INTO channel_summaries (workspace_id, team_id, channel_id, version) VALUES ($1, $2, $3, 2)",
          [workspaceId, teamId, channelId],
        );
        for (const [from, to] of [
          [1, 2],
          [2, null],
        ]) {
          const lineId = randomUUID();
          summaryTs += 1;
          await pool.query(
            "INSERT INTO channel_summary_lines (id, origin_id, workspace_id, team_id, channel_id, text, written_by_agent_id, from_version, to_version) VALUES ($1, $1, $2, $3, $4, 'line', $5, $6, $7)",
            [lineId, workspaceId, teamId, channelId, agentId, from, to],
          );
          await pool.query(
            "INSERT INTO channel_summary_line_sources (line_id, input_id, workspace_id, team_id, channel_id, ts, speaker_kind, speaker_id) VALUES ($1, $2, $3, $4, $5, $6, 'slack_user', 'U0SPEAKER')",
            [
              lineId,
              randomUUID(),
              workspaceId,
              teamId,
              channelId,
              `${summaryTs}.000100`,
            ],
          );
        }
        const session = await newPartitionedSession(db, "channel-deleted");
        await pool.query(
          "INSERT INTO conversation_engagements (workspace_id, agent_id, team_id, channel_id, ts, kind, session_id) VALUES ($1, $2, $3, $4, $5, 'mention', $6)",
          [
            workspaceId,
            agentId,
            teamId,
            channelId,
            `${summaryTs}.000100`,
            session.sessionId,
          ],
        );
      }

      const SUMMARY_TABLES = [
        "channel_summaries",
        "channel_summary_lines",
        "channel_summary_line_sources",
      ] as const;
      async function rowsOf(workspaceId: string, channelId: string) {
        const counts: Record<string, number> = {};
        for (const table of [
          ...SUMMARY_TABLES,
          "conversation_engagements",
          "conversations",
          "channel_contexts",
        ]) {
          const { rows } = await pool.query(
            `SELECT count(*)::int AS n FROM ${table} WHERE workspace_id = $1 AND channel_id = $2`,
            [workspaceId, channelId],
          );
          counts[table] = rows[0].n;
        }
        return counts;
      }
      const SUMMARIZED = {
        channel_summaries: 1,
        channel_summary_lines: 2,
        channel_summary_line_sources: 2,
        conversation_engagements: 1,
        conversations: 1,
        channel_contexts: 1,
      };
      const DELETED = {
        channel_summaries: 0,
        channel_summary_lines: 0,
        channel_summary_line_sources: 0,
        conversation_engagements: 1,
        conversations: 1,
        channel_contexts: 1,
      };

      test("a deletion deletes the channel's summary with every version, and keeps other channels, the engagement and the channel's context; an archive deletes nothing", async () => {
        const { owner, agentId, installationId, key } = await approved();
        const workspaceId = owner.ownerId;
        await setAs(owner, agentId, { channelId: "C0SUM" });
        await setAs(owner, agentId, { channelId: "C0KEEP" });
        await summarized(workspaceId, agentId, key.teamId, "C0SUM");
        await summarized(workspaceId, agentId, key.teamId, "C0KEEP");

        await createPostgresConversationStore(db).recordChannelState(
          {
            kind: "channel",
            workspaceId,
            agentId,
            teamId: key.teamId,
            channelId: "C0SUM",
          },
          "archived",
          at(1),
        );
        expect(await rowsOf(workspaceId, "C0SUM")).toEqual(SUMMARIZED);

        expect(
          await store().channelDeleted(installationId, "C0SUM", at(2)),
        ).toBe(true);
        expect(await rowsOf(workspaceId, "C0SUM")).toEqual(DELETED);
        expect(await rowsOf(workspaceId, "C0KEEP")).toEqual(SUMMARIZED);
      });

      test("every agent's deletion of a channel ends as one: the later ones and a retry find no summary, bound or not", async () => {
        const { owner, agentId, installationId, key } = await approved();
        const workspaceId = owner.ownerId;
        const other = await slackAgent(owner, key.teamId);
        await setAs(owner, agentId, { channelId: "C0SHARED" });
        await setAs(owner, other.agentId, { channelId: "C0SHARED" });
        await summarized(workspaceId, agentId, key.teamId, "C0SHARED");

        expect(
          await store().channelDeleted(installationId, "C0SHARED", at(2)),
        ).toBe(true);
        expect(await rowsOf(workspaceId, "C0SHARED")).toEqual(DELETED);
        expect(
          await store().channelDeleted(other.installationId, "C0SHARED", at(2)),
        ).toBe(true);
        expect(
          await store().channelDeleted(installationId, "C0SHARED", at(2)),
        ).toBe(false);
        expect(await rowsOf(workspaceId, "C0SHARED")).toEqual(DELETED);

        // A binding already gone changes nothing, and the summary goes still.
        await pool.query(
          "INSERT INTO channel_summaries (workspace_id, team_id, channel_id, version) VALUES ($1, $2, 'C0SHARED', 0)",
          [workspaceId, key.teamId],
        );
        expect(
          await store().channelDeleted(installationId, "C0SHARED", at(4)),
        ).toBe(false);
        expect(await rowsOf(workspaceId, "C0SHARED")).toEqual(DELETED);

        // An agent with no binding for the channel deletes it too.
        await summarized(workspaceId, agentId, key.teamId, "C0UNBOUND");
        expect(
          await store().channelDeleted(installationId, "C0UNBOUND", null),
        ).toBe(false);
        expect(await rowsOf(workspaceId, "C0UNBOUND")).toEqual(DELETED);
      });

      test("a channel_not_found and a deletion older than a newer join keep the summary", async () => {
        const { owner, agentId, installationId, key } = await approved();
        const workspaceId = owner.ownerId;
        const open = await setAs(owner, agentId, { channelId: "C0LOST" });
        if (open.outcome !== "set") throw new Error(open.outcome);
        await summarized(workspaceId, agentId, key.teamId, "C0LOST");
        expect(await store().channelNotFound(installationId, "C0LOST")).toBe(
          "gone",
        );
        expect(await rowsOf(workspaceId, "C0LOST")).toEqual(SUMMARIZED);

        const back = await setAs(owner, agentId, { channelId: "C0BACK" });
        if (back.outcome !== "set") throw new Error(back.outcome);
        await summarized(workspaceId, agentId, key.teamId, "C0BACK");
        await store().observeLifecycle(installationId, "C0BACK", at(5));
        await store().recordJoin(
          installationId,
          "C0BACK",
          back.binding.id,
          at(5),
        );
        expect(
          await store().channelDeleted(installationId, "C0BACK", at(3)),
        ).toBe(false);
        expect(await rowsOf(workspaceId, "C0BACK")).toEqual(SUMMARIZED);
      });

      test("a join stamped before the deletion revives nothing; a later one brings a private channel back to approval and a public one into use", async () => {
        const { owner, agentId, installationId, binding } = await approved();
        await store().channelDeleted(installationId, "G0SECRET", at(3));
        expect(
          await store().observeLifecycle(installationId, "G0SECRET", at(2)),
        ).toBe(false);
        expect(
          await store().recordJoin(
            installationId,
            "G0SECRET",
            binding.id,
            at(2),
          ),
        ).toBe(false);
        expect(
          await store().ensureInvitedChannel(
            installationId,
            "G0SECRET",
            "private_channel",
          ),
        ).toMatchObject({ id: binding.id, status: "gone" });
        expect(
          await store().observeLifecycle(installationId, "G0SECRET", at(4)),
        ).toBe(true);
        expect(
          await store().recordJoin(
            installationId,
            "G0SECRET",
            binding.id,
            at(4),
          ),
        ).toBe(true);
        expect(
          await store().findLiveSlackChannel(installationId, "G0SECRET"),
        ).toMatchObject({
          status: "pending_approval",
          approvedAt: null,
          membership: { state: "joined", error: null },
        });

        const open = await setAs(owner, agentId, { channelId: "C0OPEN" });
        if (open.outcome !== "set") throw new Error(open.outcome);
        await store().channelDeleted(installationId, "C0OPEN", at(3));
        expect(
          await store().observeLifecycle(installationId, "C0OPEN", at(5)),
        ).toBe(true);
        expect(
          await store().recordJoin(
            installationId,
            "C0OPEN",
            open.binding.id,
            at(5),
          ),
        ).toBe(true);
        expect(
          await store().resolveSlackChannel(installationId, "C0OPEN"),
        ).toMatchObject({
          status: "ready",
          membership: { state: "joined", error: null },
        });
        expect(
          await reasonOf(open.binding.id, "rejoined_channel"),
        ).toHaveLength(1);
      });

      test("channel_not_found: a public channel is gone, a private one the bot was in is left, and any other stays", async () => {
        const { owner, agentId, installationId, binding } = await approved();
        await store().setMembership(binding.id, {
          state: "joined",
          error: null,
        });
        expect(await store().channelNotFound(installationId, "G0SECRET")).toBe(
          "left",
        );
        expect(
          await store().findLiveSlackChannel(installationId, "G0SECRET"),
        ).toMatchObject({
          status: "left",
          approvedAt: null,
          membership: { state: "awaiting_invite", error: null },
        });
        expect(await reasonOf(binding.id, "channel_not_found")).toHaveLength(1);
        // Already left, waiting, or never in: nothing changes.
        expect(await store().channelNotFound(installationId, "G0SECRET")).toBe(
          "unchanged",
        );
        await setAs(owner, agentId, {
          channelId: "G0WAIT",
          channelKind: "private_channel",
        });
        expect(await store().channelNotFound(installationId, "G0WAIT")).toBe(
          "unchanged",
        );
        expect(
          (await store().findLiveSlackChannel(installationId, "G0WAIT"))
            ?.status,
        ).toBe("pending_approval");

        const open = await setAs(owner, agentId, { channelId: "C0OPEN" });
        if (open.outcome !== "set") throw new Error(open.outcome);
        expect(await store().channelNotFound(installationId, "C0OPEN")).toBe(
          "gone",
        );
        expect(
          await store().findLiveSlackChannel(installationId, "C0OPEN"),
        ).toMatchObject({ status: "gone" });
        expect(await store().channelNotFound(installationId, "C0OPEN")).toBe(
          "unchanged",
        );
        expect(await store().channelNotFound(installationId, "C0NONE")).toBe(
          "unchanged",
        );
      });

      test("a public channel deleted and then joined as a private one waits for approval as private, not in use", async () => {
        const { owner, agentId, installationId } = await approved();
        const open = await setAs(owner, agentId, { channelId: "C0TURN" });
        if (open.outcome !== "set") throw new Error(open.outcome);
        await store().channelDeleted(installationId, "C0TURN", at(3));
        expect(
          await store().observeLifecycle(installationId, "C0TURN", at(5)),
        ).toBe(true);
        expect(
          await store().recordJoin(
            installationId,
            "C0TURN",
            open.binding.id,
            at(5),
            "private_channel",
          ),
        ).toBe(true);
        expect(
          await store().findLiveSlackChannel(installationId, "C0TURN"),
        ).toMatchObject({
          status: "pending_approval",
          channelKind: "private_channel",
          approvedAt: null,
          home: false,
        });
        const asked = (await db.select().from(receipts)).filter(
          (row) =>
            row.operation === "request_surface_binding" &&
            (row.targetRef as { resource?: { id?: string } }).resource?.id ===
              open.binding.id,
        );
        expect(asked.map((row) => row.result)).toEqual([
          expect.objectContaining({ reason: "channel_now_private" }),
        ]);
      });

      test("a channel_not_found asked before the bot's join is stale and changes nothing; one asked after it leaves the channel", async () => {
        // Approved before the bot was invited; the join then writes only the
        // membership, so the binding's revision does not move.
        const { installationId, binding } = await approved();
        expect(
          await store().observeLifecycle(installationId, "G0SECRET", at(5)),
        ).toBe(true);
        expect(
          await store().recordJoin(
            installationId,
            "G0SECRET",
            binding.id,
            at(5),
          ),
        ).toBe(true);
        const joined = await store().findLiveSlackChannel(
          installationId,
          "G0SECRET",
        );
        expect(joined).toMatchObject({
          status: "ready",
          revision: binding.revision,
          membership: { state: "joined", error: null },
        });
        expect(
          await store().channelNotFound(installationId, "G0SECRET", at(4)),
        ).toBe("stale");
        expect(
          await store().findLiveSlackChannel(installationId, "G0SECRET"),
        ).toMatchObject({ status: "ready", revision: binding.revision });
        expect(
          await store().channelNotFound(installationId, "G0SECRET", at(6)),
        ).toBe("left");
      });

      test("a deletion retried after a newer join keeps the channel as the join left it", async () => {
        const { owner, agentId, installationId } = await approved();
        const open = await setAs(owner, agentId, { channelId: "C0BACK" });
        if (open.outcome !== "set") throw new Error(open.outcome);
        expect(
          await store().channelDeleted(installationId, "C0BACK", at(3)),
        ).toBe(true);
        expect(
          await store().observeLifecycle(installationId, "C0BACK", at(5)),
        ).toBe(true);
        expect(
          await store().recordJoin(
            installationId,
            "C0BACK",
            open.binding.id,
            at(5),
          ),
        ).toBe(true);
        expect(
          (await store().findLiveSlackChannel(installationId, "C0BACK"))
            ?.status,
        ).toBe("ready");
        expect(
          await store().channelDeleted(installationId, "C0BACK", at(3)),
        ).toBe(false);
        expect(
          (await store().findLiveSlackChannel(installationId, "C0BACK"))
            ?.status,
        ).toBe("ready");
      });

      test("channel_not_found takes the channel's event record before the binding, as a join does", async () => {
        const { owner, agentId, installationId } = await approved();
        const open = await setAs(owner, agentId, { channelId: "C0RACE" });
        if (open.outcome !== "set") throw new Error(open.outcome);

        const holder = await pool.connect();
        try {
          await holder.query("BEGIN");
          await holder.query(
            `INSERT INTO slack_channel_lifecycle (installation_id, channel_id, last_event_us)
             VALUES ($1, $2, 0)
             ON CONFLICT (installation_id, channel_id) DO UPDATE
               SET last_event_us = slack_channel_lifecycle.last_event_us`,
            [installationId, "C0RACE"],
          );
          const pid = (await holder.query("SELECT pg_backend_pid() AS pid"))
            .rows[0].pid as number;
          let done = false;
          const pending = store()
            .channelNotFound(installationId, "C0RACE")
            .finally(() => {
              done = true;
            });
          expect(await waitsOn(db, pid, () => done)).toBe(true);
          // Waiting on the record, it holds no lock on the binding yet.
          const probe = await pool.connect();
          try {
            await probe.query("BEGIN");
            await probe.query(
              "SELECT 1 FROM surface_bindings WHERE id = $1 FOR UPDATE NOWAIT",
              [open.binding.id],
            );
            await probe.query("ROLLBACK");
          } finally {
            probe.release();
          }
          await holder.query("COMMIT");
          expect(await pending).toBe("gone");
        } finally {
          holder.release();
        }
      });

      test("a private channel the bot never joined keeps its status on channel_not_found", async () => {
        const { installationId, binding } = await approved();
        await store().setMembership(binding.id, {
          state: "awaiting_invite",
          error: "channel_not_found",
        });
        expect(await store().channelNotFound(installationId, "G0SECRET")).toBe(
          "unchanged",
        );
        expect(
          (await store().findLiveSlackChannel(installationId, "G0SECRET"))
            ?.status,
        ).toBe("ready");
      });

      test("a console save keeps a gone channel gone and refuses it as home; Slack answers write no membership over it", async () => {
        const { owner, agentId, installationId } = await waiting();
        const open = await setAs(owner, agentId, { channelId: "C0OPEN" });
        if (open.outcome !== "set") throw new Error(open.outcome);
        await store().channelDeleted(installationId, "C0OPEN", at(2));
        const saved = await setAs(owner, agentId, {
          channelId: "C0OPEN",
          mode: "off",
        });
        expect(saved).toMatchObject({
          outcome: "set",
          binding: { status: "gone", mode: "off" },
        });
        const asPrivate = await setAs(owner, agentId, {
          channelId: "C0OPEN",
          channelKind: "private_channel",
        });
        expect(asPrivate).toMatchObject({
          outcome: "set",
          binding: { status: "gone" },
        });
        expect(
          await setAs(owner, agentId, { channelId: "C0OPEN", home: true }),
        ).toEqual({ outcome: "pending_home" });
        await store().setMembership(open.binding.id, {
          state: "joined",
          error: null,
        });
        expect(
          (await store().findLiveSlackChannel(installationId, "C0OPEN"))
            ?.membership,
        ).toEqual(open.binding.membership);
      });

      test("the database holds a gone binding to no home and no approval", async () => {
        const { binding } = await approved();
        expect(
          await refusal(
            db
              .update(surfaceBindings)
              .set({ status: "gone" })
              .where(eq(surfaceBindings.id, binding.id)),
          ),
        ).toContain("surface_bindings_gone_check");
        expect(
          await refusal(
            db
              .update(surfaceBindings)
              .set({
                status: "gone",
                approvedAt: null,
                approvedLifecycleUs: null,
              })
              .where(eq(surfaceBindings.id, binding.id)),
          ),
        ).toBe("accepted");
      });
    });

    test("a removal is read from the channel's events, whatever the membership says since", async () => {
      const { owner, agentId, installationId } = await waiting();
      await setAs(owner, agentId, { channelId: "C0GONE", home: true });
      expect(await store().botRemovedFrom(installationId, "C0GONE")).toBe(
        false,
      );
      await store().botLeft(installationId, "C0GONE", at(2));
      const left = await store().resolveSlackChannel(installationId, "C0GONE");
      if (left === null) throw new Error("no binding");
      // A Slack error recorded after the removal replaces awaiting_invite.
      await store().setMembership(left.id, {
        state: "config_error",
        error: "missing_scope",
      });
      expect(await store().botRemovedFrom(installationId, "C0GONE")).toBe(true);
      // A join stamped at the leave's own time cannot be told from its retry.
      await store().observeLifecycle(installationId, "C0GONE", at(2));
      expect(await store().botRemovedFrom(installationId, "C0GONE")).toBe(true);
      expect(
        await store().observeLifecycle(installationId, "C0GONE", at(3)),
      ).toBe(true);
      await store().recordJoin(installationId, "C0GONE", left.id, at(3));
      expect(await store().botRemovedFrom(installationId, "C0GONE")).toBe(
        false,
      );
      expect(await store().botRemovedFrom(installationId, "C0NEVER")).toBe(
        false,
      );
    });

    test("a public channel's join at the leave's own time records nothing, in either order", async () => {
      const { owner, agentId, installationId } = await waiting();
      await setAs(owner, agentId, { channelId: "C0TIE", home: true });
      const bound = await store().resolveSlackChannel(installationId, "C0TIE");
      if (bound === null) throw new Error("no binding");
      // leave(2), then join(2)
      await store().botLeft(installationId, "C0TIE", at(2));
      await store().observeLifecycle(installationId, "C0TIE", at(2));
      expect(
        await store().recordJoin(installationId, "C0TIE", bound.id, at(2)),
      ).toBe(false);
      expect(
        await store().resolveSlackChannel(installationId, "C0TIE"),
      ).toMatchObject({
        membership: { state: "awaiting_invite", error: null },
      });
      expect(await store().botRemovedFrom(installationId, "C0TIE")).toBe(true);
      // join(3), then leave(3)
      await store().observeLifecycle(installationId, "C0TIE", at(3));
      expect(
        await store().recordJoin(installationId, "C0TIE", bound.id, at(3)),
      ).toBe(true);
      await store().botLeft(installationId, "C0TIE", at(3));
      expect(
        await store().resolveSlackChannel(installationId, "C0TIE"),
      ).toMatchObject({
        membership: { state: "awaiting_invite", error: null },
      });
      expect(await store().botRemovedFrom(installationId, "C0TIE")).toBe(true);
    });

    test("a leave with no time is kept as a removal until a later join, whatever the membership says since", async () => {
      const { owner, agentId, installationId } = await waiting();
      await setAs(owner, agentId, { channelId: "C0UNTIMED", home: true });
      const bound = await store().resolveSlackChannel(
        installationId,
        "C0UNTIMED",
      );
      if (bound === null) throw new Error("no binding");
      await store().observeLifecycle(installationId, "C0UNTIMED", at(4));
      await store().recordJoin(installationId, "C0UNTIMED", bound.id, at(4));
      expect(await store().botLeft(installationId, "C0UNTIMED", null)).toBe(
        true,
      );
      await store().setMembership(bound.id, {
        state: "config_error",
        error: "missing_scope",
      });
      expect(await store().botRemovedFrom(installationId, "C0UNTIMED")).toBe(
        true,
      );
      // It orders nothing: a join at the newest time noted is still news,
      // but it ties with the leave and so does not bring the bot back.
      expect(
        await store().observeLifecycle(installationId, "C0UNTIMED", at(4)),
      ).toBe(true);
      expect(
        await store().recordJoin(installationId, "C0UNTIMED", bound.id, at(4)),
      ).toBe(false);
      expect(await store().botRemovedFrom(installationId, "C0UNTIMED")).toBe(
        true,
      );
      expect(
        await store().observeLifecycle(installationId, "C0UNTIMED", at(5)),
      ).toBe(true);
      expect(
        await store().recordJoin(installationId, "C0UNTIMED", bound.id, at(5)),
      ).toBe(true);
      expect(
        await store().resolveSlackChannel(installationId, "C0UNTIMED"),
      ).toMatchObject({ membership: { state: "joined", error: null } });
      expect(await store().botRemovedFrom(installationId, "C0UNTIMED")).toBe(
        false,
      );
      // A first event of a channel that is a leave with no time.
      await store().botLeft(installationId, "C0FIRST", null);
      expect(await store().botRemovedFrom(installationId, "C0FIRST")).toBe(
        true,
      );
    });

    test("a public channel first bound by a join at its leave's own time waits for an invite", async () => {
      const { installationId } = await waiting();
      await store().botLeft(installationId, "C0FRESH", at(2));
      await store().observeLifecycle(installationId, "C0FRESH", at(2));
      const made = await store().ensureInvitedChannel(
        installationId,
        "C0FRESH",
        "public_channel",
      );
      if (made === null) throw new Error("no binding");
      expect(made.membership).toEqual({
        state: "awaiting_invite",
        error: null,
      });
      expect(
        await store().recordJoin(installationId, "C0FRESH", made.id, at(2)),
      ).toBe(false);
      expect(
        await store().resolveSlackChannel(installationId, "C0FRESH"),
      ).toMatchObject({
        membership: { state: "awaiting_invite", error: null },
      });
      // With no removal on record, an invited channel is bound joined.
      await store().observeLifecycle(installationId, "C0INVITED", at(2));
      expect(
        await store().ensureInvitedChannel(
          installationId,
          "C0INVITED",
          "public_channel",
        ),
      ).toMatchObject({ membership: { state: "joined", error: null } });
    });

    test("a Slack answer is written only while no leave newer than the one noted before Slack was asked arrived", async () => {
      const { owner, agentId, installationId } = await waiting();
      await setAs(owner, agentId, { channelId: "C0ASKED", home: true });
      const bound = await store().resolveSlackChannel(
        installationId,
        "C0ASKED",
      );
      if (bound === null) throw new Error("no binding");
      const answer = { state: "joined", error: null } as const;
      const waits = { state: "awaiting_invite", error: null } as const;
      const membership = async () =>
        (await store().resolveSlackChannel(installationId, "C0ASKED"))
          ?.membership;
      await store().setMembership(bound.id, waits);
      // Nothing noted, then a first leave while Slack was asked: it writes
      // the value already there.
      const none = await store().lastLeaveNoted(installationId, "C0ASKED");
      expect(none).toBeNull();
      await store().botLeft(installationId, "C0ASKED", at(2));
      await store().setMembership(bound.id, answer, waits, none);
      expect(await membership()).toEqual(waits);
      // Removed already, an invite whose event was lost, then a second
      // removal while Slack was asked: the removal said the same before and
      // after, only its time moved.
      const first = await store().lastLeaveNoted(installationId, "C0ASKED");
      expect(first).toBe(at(2));
      await store().botLeft(installationId, "C0ASKED", at(4));
      expect(await store().botRemovedFrom(installationId, "C0ASKED")).toBe(
        true,
      );
      await store().setMembership(bound.id, answer, waits, first);
      expect(await membership()).toEqual(waits);
      // Nothing noted since the question (the lost invite alone): written.
      const second = await store().lastLeaveNoted(installationId, "C0ASKED");
      await store().setMembership(bound.id, answer, waits, second);
      expect(await membership()).toEqual(answer);
    });

    test("an event with no time cannot be ordered: the leave applies and orders nothing", async () => {
      const { installationId } = await approved();
      expect(await store().botLeft(installationId, "G0SECRET", null)).toBe(
        true,
      );
      expect(
        await store().findLiveSlackChannel(installationId, "G0SECRET"),
      ).toMatchObject({ status: "left" });
      expect(
        await store().observeLifecycle(installationId, "G0SECRET", at(1)),
      ).toBe(true);
    });

    test("a leave and a join racing for one channel end with the later one noted", async () => {
      const { installationId } = await approved();
      const results = await Promise.all([
        store().botLeft(installationId, "G0SECRET", at(2)),
        store().observeLifecycle(installationId, "G0SECRET", at(3)),
        store().botLeft(installationId, "G0SECRET", at(1)),
      ]);
      expect(results[1]).toBe(true);
      const [noted] = await db
        .select()
        .from(slackChannelLifecycle)
        .where(eq(slackChannelLifecycle.installationId, installationId));
      expect(noted?.lastEventUs).toBe(at(3));
    });
  });

  test("migration 0245 puts every live private binding to wait and leaves the others", async () => {
    const owner = await person(await workspace(), "admin");
    const { agentId, installationId } = await slackAgent(owner);
    const migrationSql = (
      await Bun.file(
        `${import.meta.dir}/../../migrations/0245_slack_private_approval.sql`,
      ).text()
    )
      .split("--> statement-breakpoint")
      .map((statement) => statement.trim())
      .find((statement) => statement.includes('UPDATE "surface_bindings"'));
    expect(migrationSql).toBeDefined();
    await db
      .update(surfaceBindings)
      .set({ status: "ready" })
      .where(eq(surfaceBindings.agentId, agentId));
    const rows = [
      ["G0OLDHOME", "private_channel", true, null],
      ["C0OLDOPEN", "public_channel", false, null],
      ["G0OLDGONE", "private_channel", false, new Date()],
    ] as const;
    await pool.query(
      "ALTER TABLE surface_bindings DROP CONSTRAINT surface_bindings_pending_check",
    );
    try {
      for (const [channelId, kind, home, revokedAt] of rows) {
        await db.insert(surfaceBindings).values({
          id: randomUUID(),
          workspaceId: owner.ownerId,
          agentId,
          surface: "slack",
          installationId,
          externalSurfaceId: channelId,
          surfaceKind: kind,
          mode: "on",
          ceilingActions: [...DEFAULT_SURFACE_CEILING.actions],
          ceilingDisclosure: "full",
          home,
          status: revokedAt === null ? "ready" : "revoked",
          revokedAt,
        });
      }
      await pool.query(migrationSql ?? "");
      const after = Object.fromEntries(
        (await db.select().from(surfaceBindings))
          .filter((row) => row.agentId === agentId)
          .map((row) => [row.externalSurfaceId, row]),
      );
      expect(after.G0OLDHOME).toMatchObject({
        status: "pending_approval",
        home: false,
        revision: 2,
      });
      expect(after.C0OLDOPEN).toMatchObject({ status: "ready", revision: 1 });
      expect(after.G0OLDGONE).toMatchObject({ status: "revoked", revision: 1 });
    } finally {
      await pool.query(
        "DELETE FROM surface_bindings WHERE agent_id = $1 AND external_surface_id IN ('G0OLDHOME','C0OLDOPEN','G0OLDGONE')",
        [agentId],
      );
      await pool.query(
        `ALTER TABLE surface_bindings ADD CONSTRAINT surface_bindings_pending_check CHECK ("status" <> 'pending_approval' OR ("surface" = 'slack' AND "installation_id" IS NOT NULL AND "external_surface_id" IS NOT NULL AND "surface_kind" = 'private_channel' AND NOT "home"))`,
      );
    }
  });

  test("a revoked or off binding is not what a channel resolves to", async () => {
    const owner = await person(await workspace(), "admin");
    const { agentId, installationId } = await slackAgent(owner);
    await setAs(owner, agentId, { channelId: "C0GONE" });
    await db
      .update(surfaceBindings)
      .set({ status: "revoked", revokedAt: new Date() })
      .where(eq(surfaceBindings.externalSurfaceId, "C0GONE"));

    expect(
      await store().resolveSlackChannel(installationId, "C0GONE"),
    ).toBeNull();
    expect(await store().resolveSlackChannel(installationId, null)).toBeNull();
    expect(await store().list(owner.ownerId, agentId, 10)).toEqual([]);
  });
});
