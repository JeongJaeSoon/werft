import { randomUUID } from "node:crypto";
import { DEFAULT_SURFACE_CEILING } from "@werft-ai/contracts";
import type {
  ChannelKindChanged,
  ChannelKindInside,
  ChannelKindNow,
  ChannelScopeChange,
  ChannelSessionPlace,
  EmergencyStopResult,
  EndEmergencyStopResult,
  ResolveSurfaceBindingInput,
  ResolveSurfaceBindingResult,
  SetSurfaceBindingResult,
  SurfaceBindingRecord,
  SurfaceBindingStore,
} from "@werft-ai/platform";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { transactionWithBindingRetry, UUID } from "../control-shared.ts";
import {
  deleteChannelSummary,
  dropUnlistenedBuffer,
  holdChannelSummary,
} from "../conversations/index.ts";
import { DB_NOW, dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  agentIdentities,
  agents,
  slackChannelLifecycle,
  slackInstallations,
  surfaceBindings,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  cancelChannelPosts,
  channelBindingKind,
  endChannelStop,
  enqueueEmergencyStopNotice,
  lockChannelKind,
  lockChannelSessions,
  lockStopScope,
  moveChannelSessionScope,
  stopChannelWork,
} from "../surface/index.ts";
import { lockedAdministers } from "./agent-admins.ts";
import { callerHoldsRight } from "./agent-identities.ts";
import { lockedRole } from "./api-keys.ts";
import {
  isLiveConflict,
  recordOf,
  writeReceipt,
} from "./surface-binding-record.ts";

// Lock order: the actor's membership, the agent, its identity, then the
// binding rows, as the identity store takes the install before its rows.

const columns = {
  id: surfaceBindings.id,
  workspaceId: surfaceBindings.workspaceId,
  agentId: surfaceBindings.agentId,
  installationId: surfaceBindings.installationId,
  channelId: surfaceBindings.externalSurfaceId,
  channelKind: surfaceBindings.surfaceKind,
  mode: surfaceBindings.mode,
  listen: surfaceBindings.listen,
  m1JudgmentsPerHour: surfaceBindings.m1JudgmentsPerHour,
  reportMode: surfaceBindings.reportMode,
  ceilingActions: surfaceBindings.ceilingActions,
  ceilingDisclosure: surfaceBindings.ceilingDisclosure,
  home: surfaceBindings.home,
  memoryWritePolicy: surfaceBindings.memoryWritePolicy,
  status: surfaceBindings.status,
  approvedAt: surfaceBindings.approvedAt,
  membershipState: surfaceBindings.membership,
  membershipError: surfaceBindings.membershipError,
  muted: surfaceBindings.muted,
  sharingObservedAt: surfaceBindings.externalSharedAt,
  emergencyStoppedAt: surfaceBindings.emergencyStoppedAt,
  emergencyStoppedBy: surfaceBindings.emergencyStoppedBy,
  emergencyStopReason: surfaceBindings.emergencyStopReason,
  emergencyStoppedByName: sql<string | null>`(
    SELECT u.display_name FROM users u
    WHERE u.id = ${surfaceBindings.emergencyStoppedBy})`,
  revision: surfaceBindings.revision,
  createdAt: surfaceBindings.createdAt,
  revokedAt: surfaceBindings.revokedAt,
};

function channelOf(installationId: string, channelId: string | null) {
  return and(
    eq(surfaceBindings.installationId, installationId),
    channelId === null
      ? eq(surfaceBindings.surfaceKind, "dm")
      : eq(surfaceBindings.externalSurfaceId, channelId),
    isNull(surfaceBindings.revokedAt),
  );
}

async function set(
  db: Database,
  input: Parameters<SurfaceBindingStore["set"]>[0],
): Promise<SetSurfaceBindingResult> {
  const { workspaceId } = input;
  if (!UUID.test(input.agentId)) return { outcome: "agent_not_found" };
  const agentId = input.agentId.toLowerCase();
  try {
    return await db.transaction(async (tx) => {
      const right = await callerHoldsRight(
        tx,
        input.principal,
        workspaceId,
        agentId,
        input.managerRoles,
      );
      if ("outcome" in right) return right;
      const [agent] = await tx
        .select({ status: agents.status })
        .from(agents)
        .where(and(eq(agents.id, agentId), eq(agents.workspaceId, workspaceId)))
        .limit(1)
        .for("key share");
      if (!agent || agent.status === "archived") {
        return { outcome: "agent_not_found" };
      }
      // A revoke of the identity waits for this write, and this write sees
      // a revoke that committed first.
      const [identity] = await tx
        .select({ installationId: agentIdentities.installationId })
        .from(agentIdentities)
        .where(
          and(
            eq(agentIdentities.agentId, agentId),
            eq(agentIdentities.workspaceId, workspaceId),
            eq(agentIdentities.status, "active"),
          ),
        )
        // Several live installs have no selector in the request yet; the
        // newest is the one written, every time.
        .orderBy(desc(agentIdentities.createdAt), desc(agentIdentities.id))
        .limit(1)
        .for("share");
      if (!identity) return { outcome: "not_installed" };
      const { installationId } = identity;
      // A save of a channel waits for a stop of it, and sees it: the stop
      // covers each of the agent's bindings there in the Slack team.
      const scope =
        input.channelId === null
          ? null
          : await lockStopScope(
              tx,
              {
                workspaceId,
                agentId,
                installationId,
                channelId: input.channelId,
              },
              { kinds: false },
            );
      const stop = scope?.bindings.find(
        (binding) => binding.emergencyStoppedAt !== null,
      );

      const [current] = await tx
        .select({
          id: surfaceBindings.id,
          agentId: surfaceBindings.agentId,
          status: surfaceBindings.status,
          surfaceKind: surfaceBindings.surfaceKind,
          emergencyStoppedAt: surfaceBindings.emergencyStoppedAt,
          emergencyStoppedBy: surfaceBindings.emergencyStoppedBy,
          emergencyStopReason: surfaceBindings.emergencyStopReason,
        })
        .from(surfaceBindings)
        .where(channelOf(installationId, input.channelId))
        .limit(1)
        .for("update");
      // Revoking an identity revokes its bindings, so a live row of another
      // agent is one written before that rule; it is never this caller's.
      if (current && current.agentId !== agentId) {
        return { outcome: "conflict" };
      }
      const isLeft = current?.status === "left";
      // A channel Slack deleted stays inactive through any save: only a join
      // of the bot shows it is there after all.
      const isGone = current?.status === "gone";
      // A channel the bot left stays inactive through a save of its private
      // kind; found public, the bot can join it itself, so it is in use.
      const reopens = isLeft && input.channelKind === "public_channel";
      const waits =
        !isGone &&
        input.channelKind === "private_channel" &&
        (!current ||
          current.status === "pending_approval" ||
          current.surfaceKind !== "private_channel");
      const startsWaiting = waits && current?.status !== "pending_approval";
      if ((waits || isGone || (isLeft && !reopens)) && input.home) {
        return { outcome: "pending_home" };
      }
      // Turned on again after an emergency stop: the stop ends here, and why
      // it does is said, as why it began was.
      const endsStop = stop !== undefined && input.mode === "on";
      if (endsStop && input.reason === undefined) {
        return { outcome: "reason_required" };
      }
      if (input.home) {
        await tx
          .update(surfaceBindings)
          .set({
            home: false,
            revision: sql`${surfaceBindings.revision} + 1`,
            updatedAt: DB_NOW,
          })
          .where(
            and(
              eq(surfaceBindings.agentId, agentId),
              eq(surfaceBindings.home, true),
              isNull(surfaceBindings.revokedAt),
              ...(current ? [ne(surfaceBindings.id, current.id)] : []),
            ),
          );
      }
      const values = {
        surfaceKind: input.channelKind,
        mode: input.mode,
        // Absent, an update keeps the channel's and an insert takes the default.
        ...(input.listen === undefined ? {} : { listen: input.listen }),
        ...(input.m1JudgmentsPerHour === undefined
          ? {}
          : { m1JudgmentsPerHour: input.m1JudgmentsPerHour }),
        ...(input.reportMode === undefined
          ? {}
          : { reportMode: input.reportMode }),
        home: input.home,
        ceilingActions: [...input.ceiling.actions],
        ceilingDisclosure: input.ceiling.disclosure,
        ...(waits ? { status: "pending_approval" as const } : {}),
        ...(reopens ? { status: "ready" as const } : {}),
        // Saved off while its stop holds, a channel stays off when a member
        // ends the stop.
        ...(stop !== undefined && !endsStop
          ? { emergencyStopPriorMode: "off" }
          : {}),
        // A channel written while its stop holds (a new install's) starts
        // stopped as the others are.
        ...(stop !== undefined && !endsStop && !current
          ? {
              mode: "off" as const,
              emergencyStoppedAt: sql`${stop.emergencyStoppedAt}::timestamptz`,
              emergencyStoppedBy: stop.emergencyStoppedBy,
              emergencyStopReason: stop.emergencyStopReason,
            }
          : {}),
        updatedAt: DB_NOW,
      };
      // Turned on, the stop ends on each binding it covers.
      if (endsStop && scope !== null && input.channelId !== null) {
        await endChannelStop(
          tx,
          { agentId, installationId, channelId: input.channelId },
          scope,
        );
      }
      const id = current?.id ?? randomUUID();
      if (current) {
        await tx
          .update(surfaceBindings)
          .set({ ...values, revision: sql`${surfaceBindings.revision} + 1` })
          .where(eq(surfaceBindings.id, id));
      } else {
        await tx.insert(surfaceBindings).values({
          ...values,
          ...(input.listen === undefined && input.newListen !== undefined
            ? { listen: input.newListen }
            : {}),
          id,
          workspaceId,
          agentId,
          surface: "slack",
          installationId,
          externalSurfaceId: input.channelId,
          createdBy: right.userId,
          createdAt: DB_NOW,
        });
      }
      const [row] = await tx
        .select(columns)
        .from(surfaceBindings)
        .where(eq(surfaceBindings.id, id));
      if (!row) throw new Error(`surface binding ${id} vanished in its tx`);
      const binding = recordOf(row);
      const receiptId = await writeReceipt(
        tx,
        input.principal,
        binding,
        "set_surface_binding",
        endsStop && stop !== undefined && scope !== null
          ? {
              reason: input.reason,
              emergency_stop_ended: {
                stopped_at: stop.emergencyStoppedAt,
                stopped_by_user_id: stop.emergencyStoppedBy,
                reason: stop.emergencyStopReason,
                surface_binding_ids: scope.bindings.map(
                  (binding) => binding.id,
                ),
              },
            }
          : {},
      );
      // A channel saved as off, listening to less, or waiting for approval
      // holds no unmentioned message from now on.
      const droppedBuffered =
        binding.channelId === null
          ? 0
          : await dropUnlistenedBuffer(tx, {
              agentId: binding.agentId,
              channelId: binding.channelId,
            });
      if (startsWaiting) {
        await writeReceipt(
          tx,
          input.principal,
          binding,
          "request_surface_binding",
        );
      }
      return { outcome: "set", binding, receiptId, droppedBuffered };
    });
  } catch (error) {
    if (isLiveConflict(error)) return { outcome: "conflict" };
    throw error;
  }
}

async function emergencyStop(
  db: Database,
  input: Parameters<SurfaceBindingStore["emergencyStop"]>[0],
): Promise<EmergencyStopResult> {
  const { workspaceId } = input;
  if (!UUID.test(input.agentId) || !UUID.test(input.bindingId)) {
    return { outcome: "not_found" };
  }
  const agentId = input.agentId.toLowerCase();
  const bindingId = input.bindingId.toLowerCase();
  const live = and(
    eq(surfaceBindings.id, bindingId),
    eq(surfaceBindings.workspaceId, workspaceId),
    eq(surfaceBindings.agentId, agentId),
    isNull(surfaceBindings.revokedAt),
  );
  return transactionWithBindingRetry(db, async (tx, attempt) => {
    const right = await callerHoldsRight(
      tx,
      input.principal,
      workspaceId,
      agentId,
      input.managerRoles,
    );
    if ("outcome" in right) return right;
    const [agent] = await tx
      .select({ status: agents.status })
      .from(agents)
      .where(and(eq(agents.id, agentId), eq(agents.workspaceId, workspaceId)))
      .limit(1)
      .for("key share");
    if (!agent || agent.status === "archived") return { outcome: "not_found" };
    const [peek] = await tx
      .select({
        installationId: surfaceBindings.installationId,
        channelId: surfaceBindings.externalSurfaceId,
      })
      .from(surfaceBindings)
      .where(live)
      .limit(1);
    if (!peek) return { outcome: "not_found" };
    if (peek.installationId === null || peek.channelId === null) {
      return { outcome: "not_channel" };
    }
    // As a change of the channel's kind takes them: the channel (each
    // install's, after the stop's own lock), then its bindings, then its
    // sessions.
    const scope = await lockStopScope(
      tx,
      {
        workspaceId,
        agentId,
        installationId: peek.installationId,
        channelId: peek.channelId,
      },
      { kinds: true },
    );
    const [found] = await tx
      .select(columns)
      .from(surfaceBindings)
      .where(live)
      .limit(1)
      .for("update");
    if (!found) return { outcome: "not_found" };
    const current = recordOf(found);
    const { installationId, channelId } = current;
    if (installationId === null || channelId === null) {
      return { outcome: "not_channel" };
    }
    if (scope.bindings.some((binding) => binding.emergencyStoppedAt !== null)) {
      return { outcome: "already_stopped" };
    }
    // One stop covers the channel in every install of its Slack team.
    const bindingIds = scope.bindings
      .filter((binding) => !binding.revoked)
      .map((binding) => binding.id);
    const place = {
      workspaceId,
      agentId,
      installationId,
      channelId,
      installationIds: scope.installationIds,
    };
    const stopped = await stopChannelWork(tx, place, {
      now: await dbNow(tx),
      attempt,
    });
    await tx
      .update(surfaceBindings)
      .set({
        mode: "off",
        emergencyStopPriorMode: sql`${surfaceBindings.mode}`,
        emergencyStoppedAt: DB_NOW,
        emergencyStoppedBy: right.userId,
        emergencyStopReason: input.reason,
        revision: sql`${surfaceBindings.revision} + 1`,
        updatedAt: DB_NOW,
      })
      .where(inArray(surfaceBindings.id, bindingIds));
    const [after] = await tx
      .select(columns)
      .from(surfaceBindings)
      .where(eq(surfaceBindings.id, current.id));
    if (!after)
      throw new Error(`surface binding ${current.id} vanished in its tx`);
    const binding = recordOf(after);
    // An off channel holds no unmentioned message from now on.
    await dropUnlistenedBuffer(tx, { agentId, channelId });
    const receiptId = await writeReceipt(
      tx,
      input.principal,
      binding,
      "emergency_stop_surface_binding",
      { reason: input.reason, stopped, surface_binding_ids: bindingIds },
    );
    await enqueueEmergencyStopNotice(tx, {
      ...place,
      receiptId,
      text: input.text,
    });
    return { outcome: "stopped", binding, receiptId, stopped };
  });
}

// Live, or revoked with a stop it still marks: the stop outlives it.
async function findBinding(
  db: Database,
  workspaceId: string,
  bindingId: string,
): Promise<SurfaceBindingRecord | null> {
  if (!UUID.test(workspaceId) || !UUID.test(bindingId)) return null;
  const [found] = await db
    .select(columns)
    .from(surfaceBindings)
    .where(
      and(
        eq(surfaceBindings.id, bindingId.toLowerCase()),
        eq(surfaceBindings.workspaceId, workspaceId),
        or(
          isNull(surfaceBindings.revokedAt),
          isNotNull(surfaceBindings.emergencyStoppedAt),
        ),
      ),
    )
    .limit(1);
  return found ? recordOf(found) : null;
}

// A member's turn-on writes the one live binding asked for, never its
// manager's settings: another install's binding keeps its own stop.
// `managerRoles` only re-reads a role; the right was decided before.
async function endEmergencyStop(
  db: Database,
  input: Parameters<SurfaceBindingStore["endEmergencyStop"]>[0],
): Promise<EndEmergencyStopResult> {
  const { workspaceId } = input;
  if (!UUID.test(input.agentId) || !UUID.test(input.bindingId)) {
    return { outcome: "not_found" };
  }
  const agentId = input.agentId.toLowerCase();
  const bindingId = input.bindingId.toLowerCase();
  return db.transaction(async (tx) => {
    const right = await callerHoldsRight(
      tx,
      input.principal,
      workspaceId,
      agentId,
      input.managerRoles,
    );
    if ("outcome" in right) return { outcome: "actor_inactive" };
    const [agent] = await tx
      .select({ status: agents.status })
      .from(agents)
      .where(and(eq(agents.id, agentId), eq(agents.workspaceId, workspaceId)))
      .limit(1)
      .for("key share");
    if (!agent || agent.status === "archived") return { outcome: "not_found" };
    const live = and(
      eq(surfaceBindings.id, bindingId),
      eq(surfaceBindings.workspaceId, workspaceId),
      eq(surfaceBindings.agentId, agentId),
      isNull(surfaceBindings.revokedAt),
    );
    const [peek] = await tx
      .select({
        installationId: surfaceBindings.installationId,
        channelId: surfaceBindings.externalSurfaceId,
      })
      .from(surfaceBindings)
      .where(live)
      .limit(1);
    if (!peek?.installationId || peek.channelId === null) {
      return { outcome: "not_found" };
    }
    const place = {
      workspaceId,
      agentId,
      installationId: peek.installationId,
      channelId: peek.channelId,
    };
    const scope = await lockStopScope(tx, place, { kinds: false });
    const held = scope.bindings.find(
      (binding) => binding.id === bindingId && !binding.revoked,
    );
    if (!held) return { outcome: "not_found" };
    if (held.emergencyStoppedAt === null) {
      return { outcome: "not_stopped", bindingId };
    }
    await tx
      .update(surfaceBindings)
      .set({
        // On only if the stop found it on; null: stopped before it was kept.
        mode: sql`coalesce(${surfaceBindings.emergencyStopPriorMode}, 'off')`,
        emergencyStoppedAt: null,
        emergencyStoppedBy: null,
        emergencyStopReason: null,
        emergencyStopPriorMode: null,
        revision: sql`${surfaceBindings.revision} + 1`,
        updatedAt: DB_NOW,
      })
      .where(eq(surfaceBindings.id, bindingId));
    await cancelChannelPosts(tx, {
      ...place,
      installationIds: scope.installationIds,
    });
    const [row] = await tx
      .select(columns)
      .from(surfaceBindings)
      .where(eq(surfaceBindings.id, bindingId));
    if (!row)
      throw new Error(`surface binding ${bindingId} vanished in its tx`);
    const receiptId = await writeReceipt(
      tx,
      input.principal,
      recordOf(row),
      "set_surface_binding",
      {
        reason: input.reason,
        ended_by: "channel_member",
        emergency_stop_ended: {
          stopped_at: held.emergencyStoppedAt,
          stopped_by_user_id: held.emergencyStoppedBy,
          reason: held.emergencyStopReason,
          surface_binding_ids: [bindingId],
        },
      },
    );
    return { outcome: "ended", bindingId, receiptId };
  });
}

export function createPostgresSurfaceBindingStore(
  db: Database,
): SurfaceBindingStore {
  return {
    set: (input) => set(db, input),
    emergencyStop: (input) => emergencyStop(db, input),
    endEmergencyStop: (input) => endEmergencyStop(db, input),
    findBinding: (workspaceId, bindingId) =>
      findBinding(db, workspaceId, bindingId),
    async list(workspaceId, agentId, limit) {
      if (!UUID.test(agentId) || !UUID.test(workspaceId)) return [];
      const rows = await db
        .select(columns)
        .from(surfaceBindings)
        .where(
          and(
            eq(surfaceBindings.workspaceId, workspaceId),
            eq(surfaceBindings.agentId, agentId.toLowerCase()),
            isNull(surfaceBindings.revokedAt),
          ),
        )
        .orderBy(
          desc(surfaceBindings.home),
          asc(surfaceBindings.createdAt),
          asc(surfaceBindings.id),
        )
        .limit(limit);
      return rows.map(recordOf);
    },
    resolveSlackChannel: (installationId, channelId) =>
      resolveSlackChannel(db, installationId, channelId),
    async ensureDmBinding(installationId) {
      if (!UUID.test(installationId)) return null;
      const id = installationId.toLowerCase();
      const [live] = await db
        .select({ id: surfaceBindings.id })
        .from(surfaceBindings)
        .where(channelOf(id, null))
        .limit(1);
      if (!live) {
        const { actions, disclosure } = DEFAULT_SURFACE_CEILING;
        await db.execute(sql`
          INSERT INTO ${surfaceBindings} (id, workspace_id, agent_id, surface,
            installation_id, surface_kind, mode, ceiling_actions,
            ceiling_disclosure)
          SELECT ${randomUUID()}, i.workspace_id, i.agent_id, 'slack',
            i.installation_id, 'dm', 'on',
            ARRAY[${sql.join(
              actions.map((action) => sql`${action}`),
              sql`, `,
            )}]::text[], ${disclosure}
          FROM ${agentIdentities} i
          WHERE i.installation_id = ${id} AND i.status = 'active'
          ON CONFLICT DO NOTHING`);
      }
      return resolveSlackChannel(db, id, null);
    },
    async ensureInvitedChannel(installationId, channelId, channelKind) {
      if (!UUID.test(installationId)) return null;
      const id = installationId.toLowerCase();
      const { actions, disclosure } = DEFAULT_SURFACE_CEILING;
      const bindingId = randomUUID();
      return db.transaction(async (tx) => {
        // A public channel the bot was removed from at this join's own time
        // or later is bound waiting for an invite, as `recordJoin` would leave
        // it; a binding made `joined` here would outlive its refusal.
        const membership =
          channelKind === "public_channel" &&
          (await removedByEvents(tx, id, channelId, { lock: true }))
            ? "awaiting_invite"
            : "joined";
        // As a save does: a channel joined while its stop holds (through
        // another install of the team) starts stopped as the others are.
        const [identity] = await tx
          .select({
            workspaceId: agentIdentities.workspaceId,
            agentId: agentIdentities.agentId,
          })
          .from(agentIdentities)
          .where(
            and(
              eq(agentIdentities.installationId, id),
              eq(agentIdentities.status, "active"),
            ),
          )
          .limit(1)
          // Held, so the binding is the agent's whose stop was read.
          .for("share");
        const stop =
          identity === undefined
            ? undefined
            : (
                await lockStopScope(
                  tx,
                  { ...identity, installationId: id, channelId },
                  { kinds: false },
                )
              ).bindings.find((binding) => binding.emergencyStoppedAt !== null);
        const inserted = rowsOf<{ id: string }>(
          await tx.execute(sql`
            INSERT INTO ${surfaceBindings} (id, workspace_id, agent_id, surface,
              installation_id, external_surface_id, surface_kind, mode, status,
              ceiling_actions, ceiling_disclosure, membership,
              emergency_stopped_at, emergency_stopped_by, emergency_stop_reason)
            SELECT ${bindingId}, i.workspace_id, i.agent_id, 'slack',
              i.installation_id, ${channelId}, ${channelKind},
              ${stop === undefined ? "on" : "off"},
              ${channelKind === "private_channel" ? "pending_approval" : "ready"},
              ARRAY[${sql.join(
                actions.map((action) => sql`${action}`),
                sql`, `,
              )}]::text[], ${disclosure}, ${membership},
              ${stop?.emergencyStoppedAt ?? null}::timestamptz,
              ${stop?.emergencyStoppedBy ?? null}::uuid,
              ${stop?.emergencyStopReason ?? null}
            FROM ${agentIdentities} i
            WHERE i.installation_id = ${id} AND i.status = 'active'
              AND i.agent_id = ${identity?.agentId ?? null}::uuid
            ON CONFLICT DO NOTHING
            RETURNING id`),
        );
        const binding = await liveChannel(tx, id, channelId);
        if (
          binding !== null &&
          inserted.length > 0 &&
          binding.status === "pending_approval"
        ) {
          await writeReceipt(tx, null, binding, "request_surface_binding");
        }
        return binding;
      });
    },
    findLiveSlackChannel: (installationId, channelId) =>
      liveChannel(db, installationId, channelId),
    async wasRejected(installationId, channelId) {
      const [last] = await db
        .select({
          status: surfaceBindings.status,
          surfaceKind: surfaceBindings.surfaceKind,
          approvedAt: surfaceBindings.approvedAt,
        })
        .from(surfaceBindings)
        .where(
          and(
            eq(surfaceBindings.installationId, installationId),
            eq(surfaceBindings.externalSurfaceId, channelId),
          ),
        )
        .orderBy(desc(surfaceBindings.createdAt), desc(surfaceBindings.id))
        .limit(1);
      return (
        last?.status === "revoked" &&
        last.surfaceKind === "private_channel" &&
        last.approvedAt === null
      );
    },
    async findPendingApproval(installationId, channelId) {
      const binding = await liveChannel(db, installationId, channelId);
      return binding?.status === "pending_approval"
        ? { id: binding.id, revision: binding.revision }
        : null;
    },
    requireApproval: (bindingId) => requireApproval(db, bindingId),
    observeLifecycle: (installationId, channelId, at) =>
      observeJoin(db, installationId, channelId, at),
    botLeft: (installationId, channelId, at) =>
      botLeft(db, installationId, channelId, at),
    botRemovedFrom: (installationId, channelId) =>
      UUID.test(installationId)
        ? removedByEvents(db, installationId.toLowerCase(), channelId)
        : Promise.resolve(false),
    lastLeaveNoted: async (installationId, channelId) =>
      UUID.test(installationId)
        ? ((await noteOf(db, installationId.toLowerCase(), channelId))?.leave ??
          null)
        : null,
    recordJoin: (installationId, channelId, bindingId, at, kind) =>
      recordJoin(db, installationId, channelId, bindingId, at, kind),
    channelKindChanged: (place, kindNow, change) =>
      channelKindChanged(db, place, kindNow, change),
    channelDeleted: (installationId, channelId, at) =>
      channelDeleted(db, installationId, channelId, at),
    channelNotFound: (installationId, channelId, askedAt) =>
      channelNotFound(db, installationId, channelId, askedAt),
    approve: (input) => resolve(db, input, "approve"),
    reject: (input) => resolve(db, input, "reject"),
    async recordExternalShared(agentId, channelId, shared, at) {
      if (!UUID.test(agentId)) return false;
      return db.transaction(async (tx) => {
        const written = await tx
          .update(surfaceBindings)
          .set({ externalShared: shared, externalSharedAt: at })
          .where(
            and(
              eq(surfaceBindings.agentId, agentId.toLowerCase()),
              eq(surfaceBindings.surface, "slack"),
              eq(surfaceBindings.externalSurfaceId, channelId),
              isNull(surfaceBindings.revokedAt),
              or(
                isNull(surfaceBindings.externalSharedAt),
                // At the same instant a share wins: holding is what must not slip.
                shared
                  ? lte(surfaceBindings.externalSharedAt, at)
                  : lt(surfaceBindings.externalSharedAt, at),
              ),
            ),
          )
          .returning({ id: surfaceBindings.id });
        if (shared && written.length > 0) {
          await dropUnlistenedBuffer(tx, { agentId, channelId });
        }
        return written.length > 0;
      });
    },

    async unconfirmExternalShared(agentId, channelId, at) {
      if (!UUID.test(agentId)) return;
      await db
        .update(surfaceBindings)
        .set({ externalSharedAt: null })
        .where(
          and(
            eq(surfaceBindings.agentId, agentId.toLowerCase()),
            eq(surfaceBindings.surface, "slack"),
            eq(surfaceBindings.externalSurfaceId, channelId),
            isNull(surfaceBindings.revokedAt),
            eq(surfaceBindings.externalShared, false),
            lt(surfaceBindings.externalSharedAt, at),
          ),
        );
    },

    async setMembership(bindingId, membership, expected, leaveNoted) {
      if (!UUID.test(bindingId)) return;
      const id = bindingId.toLowerCase();
      await db.transaction(async (tx) => {
        if (leaveNoted !== undefined) {
          const [channel] = await tx
            .select({
              installationId: surfaceBindings.installationId,
              channelId: surfaceBindings.externalSurfaceId,
            })
            .from(surfaceBindings)
            .where(eq(surfaceBindings.id, id));
          // A timed leave noted since moves the mark forward, and so does one
          // with no time while the bot was in by the record. One with no time
          // on a channel already left by the record leaves it where it was.
          if (
            channel?.installationId &&
            channel.channelId &&
            ((
              await noteOf(
                tx,
                channel.installationId.toLowerCase(),
                channel.channelId,
                { lock: true },
              )
            )?.leave ?? null) !== leaveNoted
          ) {
            return;
          }
        }
        await tx
          .update(surfaceBindings)
          .set({
            membership: membership.state,
            membershipError: membership.error,
            updatedAt: DB_NOW,
          })
          .where(
            and(
              eq(surfaceBindings.id, id),
              isNull(surfaceBindings.revokedAt),
              // A channel the bot left is known to hold no bot, and one Slack
              // deleted holds nothing; a Slack answer that was in flight then
              // must not write over that.
              notInArray(surfaceBindings.status, ["left", "gone"]),
              expected === undefined
                ? undefined
                : and(
                    sql`${surfaceBindings.membership} IS NOT DISTINCT FROM ${expected?.state ?? null}`,
                    sql`${surfaceBindings.membershipError} IS NOT DISTINCT FROM ${expected?.error ?? null}`,
                  ),
            ),
          );
      });
    },
  };
}

async function liveChannel(
  db: Database,
  installationId: string,
  channelId: string | null,
): Promise<SurfaceBindingRecord | null> {
  if (!UUID.test(installationId)) return null;
  const [row] = await db
    .select(columns)
    .from(surfaceBindings)
    .where(channelOf(installationId.toLowerCase(), channelId))
    .limit(1);
  return row ? recordOf(row) : null;
}

async function resolveSlackChannel(
  db: Database,
  installationId: string,
  channelId: string | null,
): Promise<SurfaceBindingRecord | null> {
  const binding = await liveChannel(db, installationId, channelId);
  return binding?.status === "ready" ? binding : null;
}

async function requireApproval(
  db: Database,
  bindingId: string,
): Promise<SurfaceBindingRecord | null> {
  if (!UUID.test(bindingId)) return null;
  return db.transaction(async (tx) => {
    const id = bindingId.toLowerCase();
    const [current] = await tx
      .select({
        status: surfaceBindings.status,
        surfaceKind: surfaceBindings.surfaceKind,
      })
      .from(surfaceBindings)
      .where(and(eq(surfaceBindings.id, id), isNull(surfaceBindings.revokedAt)))
      .limit(1)
      .for("update");
    if (
      !current ||
      current.status !== "ready" ||
      current.surfaceKind !== "public_channel"
    ) {
      return null;
    }
    await tx
      .update(surfaceBindings)
      .set({
        surfaceKind: "private_channel",
        status: "pending_approval",
        home: false,
        revision: sql`${surfaceBindings.revision} + 1`,
        updatedAt: DB_NOW,
      })
      .where(eq(surfaceBindings.id, id));
    const [row] = await tx
      .select(columns)
      .from(surfaceBindings)
      .where(eq(surfaceBindings.id, id));
    if (!row) throw new Error(`surface binding ${id} vanished in its tx`);
    const binding = recordOf(row);
    await writeReceipt(tx, null, binding, "request_surface_binding", {
      reason: "channel_now_private",
    });
    return binding;
  });
}

// The upsert's row lock holds until the caller's transaction ends, so a
// leave and a join of one channel note and apply in one order.
async function advanceLifecycle(
  tx: Database,
  installationId: string,
  channelId: string,
  at: number | null,
): Promise<boolean> {
  if (at === null) return true;
  if (!UUID.test(installationId)) return false;
  const rows = rowsOf<{ installation_id: string }>(
    await tx.execute(sql`
      INSERT INTO ${slackChannelLifecycle} (installation_id, channel_id,
        last_event_us)
      VALUES (${installationId.toLowerCase()}, ${channelId}, ${at}::bigint)
      ON CONFLICT (installation_id, channel_id) DO UPDATE
        SET last_event_us = EXCLUDED.last_event_us
        WHERE ${slackChannelLifecycle.lastEventUs} <= EXCLUDED.last_event_us
      RETURNING installation_id`),
  );
  return rows.length > 0;
}

type LockedBinding = SurfaceBindingRecord & {
  approvedLifecycleUs: number | null;
};

async function lockBinding(
  tx: Database,
  where: ReturnType<typeof and>,
): Promise<LockedBinding | null> {
  const [found] = await tx
    .select({
      ...columns,
      approvedLifecycleUs: surfaceBindings.approvedLifecycleUs,
    })
    .from(surfaceBindings)
    .where(where)
    .limit(1)
    .for("update");
  if (!found) return null;
  const { approvedLifecycleUs, ...row } = found;
  return { ...recordOf(row), approvedLifecycleUs };
}

// A ready private channel whose approval can no longer be trusted waits
// again: no home, no approval, a new revision (so its notice is sent again)
// and an installation receipt that says why.
async function sendBackToApproval(
  tx: Database,
  bindingId: string,
  reason: string,
): Promise<void> {
  await tx
    .update(surfaceBindings)
    .set({
      status: "pending_approval",
      home: false,
      approvedAt: null,
      approvedLifecycleUs: null,
      revision: sql`${surfaceBindings.revision} + 1`,
      updatedAt: DB_NOW,
    })
    .where(eq(surfaceBindings.id, bindingId));
  const [after] = await tx
    .select(columns)
    .from(surfaceBindings)
    .where(eq(surfaceBindings.id, bindingId));
  if (!after)
    throw new Error(`surface binding ${bindingId} vanished in its tx`);
  await writeReceipt(tx, null, recordOf(after), "request_surface_binding", {
    reason,
  });
}

// The join's first look, before Slack is asked anything: false when a later
// event of the channel was already noted. A join of an approved private
// channel the bot is recorded as being in, and newer than anything noted,
// can only follow a leave this role has not seen (Slack sends no join to a
// member), so that approval is void at once; waiting for the late leave would
// serve mentions meanwhile. An equal time is a retry of a join already noted,
// not a new one. A join with no time cannot be told from a retry, so it
// voids too: the approval is asked for again rather than trusted.
async function observeJoin(
  db: Database,
  installationId: string,
  channelId: string,
  at: number | null,
): Promise<boolean> {
  if (!UUID.test(installationId)) return false;
  const installation = installationId.toLowerCase();
  return db.transaction(async (tx) => {
    // The row exists before it is locked, so two runs of one event meet at
    // the lock whether or not the channel was ever noted.
    await tx
      .insert(slackChannelLifecycle)
      .values({ installationId: installation, channelId, lastEventUs: 0 })
      .onConflictDoNothing();
    const [noted] = await tx
      .select()
      .from(slackChannelLifecycle)
      .where(
        and(
          eq(slackChannelLifecycle.installationId, installation),
          eq(slackChannelLifecycle.channelId, channelId),
        ),
      )
      .for("update");
    if (!noted) throw new Error("slack_channel_lifecycle row vanished in tx");
    if (at !== null && noted.lastEventUs > at) return false;
    const isNew =
      at === null || noted.lastJoinUs === null || at > noted.lastJoinUs;
    if (at !== null) {
      await tx
        .update(slackChannelLifecycle)
        .set({ lastEventUs: at, lastJoinUs: at })
        .where(
          and(
            eq(slackChannelLifecycle.installationId, installation),
            eq(slackChannelLifecycle.channelId, channelId),
          ),
        );
    }
    if (!isNew) return true;
    // The bot is known to be in the channel when a join was seen and no leave
    // since, whatever Slack answered then, or when the binding says so.
    const inByEvents =
      noted.lastJoinUs !== null &&
      (noted.lastLeaveUs === null || noted.lastJoinUs > noted.lastLeaveUs);
    const current = await lockBinding(tx, channelOf(installation, channelId));
    if (
      current?.status === "ready" &&
      current.channelKind === "private_channel" &&
      (at === null || inByEvents || current.membership?.state === "joined")
    ) {
      await sendBackToApproval(tx, current.id, "rejoined_channel");
    }
    return true;
  });
}

// The join's last write, after Slack was asked and the binding made: the
// membership is recorded only if no later leave was noted meanwhile.
async function recordJoin(
  db: Database,
  installationId: string,
  channelId: string,
  bindingId: string,
  at: number | null,
  kind?: "public_channel" | "private_channel",
): Promise<boolean> {
  if (!UUID.test(installationId) || !UUID.test(bindingId)) return false;
  return db.transaction(async (tx) => {
    if (!(await advanceLifecycle(tx, installationId, channelId, at))) {
      return false;
    }
    const id = bindingId.toLowerCase();
    const current = await lockBinding(
      tx,
      and(eq(surfaceBindings.id, id), isNull(surfaceBindings.revokedAt)),
    );
    // A public channel keeps its status when the bot leaves, so the order of
    // join and leave is read here, by the rule `botRemovedFrom` reads: a join
    // that does not come after the newest leave records nothing, whichever
    // of the two was handled first.
    if (
      current?.channelKind === "public_channel" &&
      (await removedByEvents(tx, installationId.toLowerCase(), channelId))
    ) {
      return false;
    }
    if (current?.status === "left" || current?.status === "gone") {
      // Back in: only a join stamped strictly after the last leave brings the
      // channel back, and then it waits for approval. A deletion is noted as
      // a leave, so a gone channel comes back the same way; a public one is
      // in use again at once, as a public channel's join always is. A tie or a join with no
      // time cannot be told from the leave's own retry, so the channel stays
      // `left` until a join that can be ordered arrives.
      const [noted] = await tx
        .select({ leave: slackChannelLifecycle.lastLeaveUs })
        .from(slackChannelLifecycle)
        .where(
          and(
            eq(
              slackChannelLifecycle.installationId,
              installationId.toLowerCase(),
            ),
            eq(slackChannelLifecycle.channelId, channelId),
          ),
        );
      if (at === null || (noted?.leave != null && at <= noted.leave)) {
        return false;
      }
      const nowPrivate =
        current.channelKind === "public_channel" && kind === "private_channel";
      if (current.channelKind === "public_channel" && !nowPrivate) {
        await reopenGone(tx, current);
      } else {
        if (nowPrivate) {
          await tx
            .update(surfaceBindings)
            .set({ surfaceKind: "private_channel" })
            .where(eq(surfaceBindings.id, id));
        }
        await sendBackToApproval(
          tx,
          id,
          nowPrivate ? "channel_now_private" : "rejoined_channel",
        );
      }
    }
    await tx
      .update(surfaceBindings)
      .set({ membership: "joined", membershipError: null, updatedAt: DB_NOW })
      .where(
        and(eq(surfaceBindings.id, id), isNull(surfaceBindings.revokedAt)),
      );
    return true;
  });
}

async function botLeft(
  db: Database,
  installationId: string,
  channelId: string,
  at: number | null,
): Promise<boolean> {
  if (!UUID.test(installationId)) return false;
  const installation = installationId.toLowerCase();
  return db.transaction(async (tx) => {
    // An older leave is not the channel's latest word, so it leaves the
    // membership alone; whether it voids the approval is decided below.
    const latest = await advanceLifecycle(tx, installation, channelId, at);
    if (latest && at !== null) {
      await tx
        .update(slackChannelLifecycle)
        .set({ lastLeaveUs: at })
        .where(
          and(
            eq(slackChannelLifecycle.installationId, installation),
            eq(slackChannelLifecycle.channelId, channelId),
          ),
        );
    }
    if (at === null) await noteUntimedLeave(tx, installation, channelId);
    const current = await lockBinding(tx, channelOf(installation, channelId));
    // A public channel has no approval to void: the bot is out until it is
    // invited again, which is what its membership says. The binding stays.
    if (current?.channelKind === "public_channel") {
      if (latest) {
        await tx
          .update(surfaceBindings)
          .set({
            membership: "awaiting_invite",
            membershipError: null,
            updatedAt: DB_NOW,
          })
          .where(eq(surfaceBindings.id, current.id));
      }
      return latest;
    }
    if (
      !current ||
      current.channelKind !== "private_channel" ||
      (current.status !== "ready" &&
        current.status !== "pending_approval" &&
        current.status !== "left")
    ) {
      return latest;
    }
    // An approval stands against a leave it already knew of; only Slack's own
    // times are compared, never the database clock against Slack's.
    const known = at !== null && at <= (current.approvedLifecycleUs ?? 0);
    if (current.status === "ready" && known) return latest;
    if (latest) {
      // The newest word of the channel: the bot is out. A binding already
      // `left` has nothing to change, so a retried leave writes no receipt.
      if (current.status !== "left") {
        await markLeft(tx, current, at);
      }
      return latest;
    }
    // A leave older than a join already noted: the bot is back in, so the
    // binding is not `left`, and the approval it held voids.
    if (current.status === "ready") {
      await sendBackToApproval(tx, current.id, "bot_left_channel");
    }
    return latest;
  });
}

// The newest join or leave noted for the channel is a leave; a tie is the
// leave, since a join at the leave's own time cannot be told from its retry.
async function removedByEvents(
  db: Database,
  installationId: string,
  channelId: string,
  options: { lock?: boolean } = {},
): Promise<boolean> {
  const noted = await noteOf(db, installationId, channelId, options);
  return (
    noted?.leave != null && (noted.join === null || noted.leave >= noted.join)
  );
}

// With `lock`, the record is made if missing (for an installation that
// exists) and held to the end of the transaction, so a leave being noted is
// waited for, not read past.
async function noteOf(
  db: Database,
  installationId: string,
  channelId: string,
  { lock = false } = {},
): Promise<{ join: number | null; leave: number | null } | undefined> {
  if (lock) {
    await db.execute(sql`
      INSERT INTO ${slackChannelLifecycle} (installation_id, channel_id,
        last_event_us)
      SELECT ${installationId}::uuid, ${channelId}::text, 0
      WHERE EXISTS (SELECT 1 FROM ${slackInstallations}
        WHERE ${slackInstallations.id} = ${installationId})
      ON CONFLICT DO NOTHING`);
  }
  const query = db
    .select({
      join: slackChannelLifecycle.lastJoinUs,
      leave: slackChannelLifecycle.lastLeaveUs,
    })
    .from(slackChannelLifecycle)
    .where(
      and(
        eq(slackChannelLifecycle.installationId, installationId),
        eq(slackChannelLifecycle.channelId, channelId),
      ),
    );
  const [noted] = lock ? await query.for("update") : await query;
  return noted;
}

// A leave with no time orders nothing (the channel's newest time stays), yet
// the bot is out: it is kept as a leave at the newest time noted, so a later
// join brings the bot back and one that ties does not.
async function noteUntimedLeave(
  tx: Database,
  installationId: string,
  channelId: string,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO ${slackChannelLifecycle} (installation_id, channel_id,
      last_event_us, last_leave_us)
    VALUES (${installationId}, ${channelId}, 0, 0)
    ON CONFLICT (installation_id, channel_id) DO UPDATE
      SET last_leave_us = GREATEST(${slackChannelLifecycle.lastEventUs},
        COALESCE(${slackChannelLifecycle.lastJoinUs}, 0),
        COALESCE(${slackChannelLifecycle.lastLeaveUs}, 0))`);
}

// The bot is out of a private channel: inactive, no home, no approval. The
// mode and ceiling stay, so a channel approved again behaves as it did.
async function markLeft(
  tx: Database,
  current: LockedBinding,
  at: number | null,
  reason: "bot_left_channel" | "channel_not_found" = "bot_left_channel",
): Promise<void> {
  await tx
    .update(surfaceBindings)
    .set({
      status: "left",
      home: false,
      approvedAt: null,
      approvedLifecycleUs: null,
      membership: "awaiting_invite",
      membershipError: null,
      revision: sql`${surfaceBindings.revision} + 1`,
      updatedAt: DB_NOW,
    })
    .where(eq(surfaceBindings.id, current.id));
  const [after] = await tx
    .select(columns)
    .from(surfaceBindings)
    .where(eq(surfaceBindings.id, current.id));
  if (!after)
    throw new Error(`surface binding ${current.id} vanished in its tx`);
  await writeReceipt(tx, null, recordOf(after), "set_surface_binding", {
    reason,
    previous_status: current.status,
    lifecycle_us: at,
  });
  if (current.channelId !== null) {
    await dropUnlistenedBuffer(tx, {
      agentId: current.agentId,
      channelId: current.channelId,
    });
  }
}

// Slack deleted the channel: inactive, no home, no approval. The mode,
// ceiling and kind stay, so a join that shows it was not deleted after all
// brings it back as it was set.
async function markGone(
  tx: Database,
  current: LockedBinding,
  reason: "channel_deleted" | "channel_not_found",
  at: number | null,
): Promise<void> {
  await tx
    .update(surfaceBindings)
    .set({
      status: "gone",
      home: false,
      approvedAt: null,
      approvedLifecycleUs: null,
      revision: sql`${surfaceBindings.revision} + 1`,
      updatedAt: DB_NOW,
    })
    .where(eq(surfaceBindings.id, current.id));
  const [after] = await tx
    .select(columns)
    .from(surfaceBindings)
    .where(eq(surfaceBindings.id, current.id));
  if (!after)
    throw new Error(`surface binding ${current.id} vanished in its tx`);
  await writeReceipt(tx, null, recordOf(after), "set_surface_binding", {
    reason,
    previous_status: current.status,
    lifecycle_us: at,
  });
  if (current.channelId !== null) {
    await dropUnlistenedBuffer(tx, {
      agentId: current.agentId,
      channelId: current.channelId,
    });
  }
}

// A public channel Slack was thought to have deleted has the bot in it
// again: in use, as before.
async function reopenGone(tx: Database, current: LockedBinding): Promise<void> {
  await tx
    .update(surfaceBindings)
    .set({
      status: "ready",
      revision: sql`${surfaceBindings.revision} + 1`,
      updatedAt: DB_NOW,
    })
    .where(eq(surfaceBindings.id, current.id));
  const [after] = await tx
    .select(columns)
    .from(surfaceBindings)
    .where(eq(surfaceBindings.id, current.id));
  if (!after)
    throw new Error(`surface binding ${current.id} vanished in its tx`);
  await writeReceipt(tx, null, recordOf(after), "set_surface_binding", {
    reason: "rejoined_channel",
    previous_status: current.status,
  });
}

// The statuses a deletion or a lost channel changes: a binding in use, one
// waiting, one the bot left. A revoked, gone or legacy row stays.
const ACTIVE_OR_LEFT = new Set(["ready", "pending_approval", "left"]);

// A channel's binding and its sessions follow what Slack says the channel is
// now, in one transaction.
async function channelKindChanged(
  db: Database,
  place: ChannelSessionPlace,
  kindNow: (inside: ChannelKindInside) => Promise<ChannelKindNow | null>,
  change?: ChannelScopeChange,
): Promise<ChannelKindChanged | null> {
  return db.transaction(async (tx) => {
    // One change of a channel at a time, Slack asked after the lock: of two
    // racing, the later read is written. Nothing else is held while asking.
    await lockChannelKind(tx, place.installationId, place.channelId);
    const kind = await kindNow({
      bindingKind: () => channelBindingKind(tx, place),
    });
    if (kind === null) return null;
    // The session rows, then the agent, then the binding: an input takes its
    // session before the agent, and an archive the agent before the binding.
    // A conversation made below needs the agent too (its foreign key).
    const held = await lockChannelSessions(tx, place);
    if (UUID.test(place.agentId)) {
      await tx.execute(sql`
        SELECT id FROM agents WHERE id = ${place.agentId.toLowerCase()}::uuid
        FOR SHARE`);
    }
    // Who loses each session, read before the binding or a share is written:
    // the visibility the plan read.
    const losing =
      kind === "private_channel" && held.size > 0
        ? ((await change?.peopleLosing?.(tx, [...held])) ?? null)
        : null;
    let binding: ChannelKindChanged["binding"] = "unchanged";
    const current = UUID.test(place.installationId)
      ? await lockBinding(
          tx,
          channelOf(place.installationId.toLowerCase(), place.channelId),
        )
      : null;
    const other =
      current !== null &&
      current.channelKind !== "dm" &&
      current.channelKind !== kind &&
      current.agentId.toLowerCase() === place.agentId.toLowerCase();
    if (current !== null && other) {
      const nowPrivate = kind === "private_channel";
      // A private channel waits for approval; a left one keeps its kind,
      // which only a private binding may be in.
      const status =
        current.status === "ready" || current.status === "pending_approval"
          ? nowPrivate
            ? "pending_approval"
            : "ready"
          : current.status === "left"
            ? null
            : current.status;
      if (status !== null) {
        await tx
          .update(surfaceBindings)
          .set({
            surfaceKind: kind,
            status,
            ...(nowPrivate && status === "pending_approval"
              ? { home: false, approvedAt: null, approvedLifecycleUs: null }
              : {}),
            revision: sql`${surfaceBindings.revision} + 1`,
            updatedAt: DB_NOW,
          })
          .where(eq(surfaceBindings.id, current.id));
        const [row] = await tx
          .select(columns)
          .from(surfaceBindings)
          .where(eq(surfaceBindings.id, current.id));
        if (!row)
          throw new Error(`surface binding ${current.id} vanished in its tx`);
        await writeReceipt(
          tx,
          null,
          recordOf(row),
          status === "pending_approval"
            ? "request_surface_binding"
            : "set_surface_binding",
          {
            reason: nowPrivate ? "channel_now_private" : "channel_now_public",
            ...change?.ref,
          },
        );
        binding = nowPrivate ? "now_private" : "now_public";
      }
    }
    return {
      binding,
      ...(await moveChannelSessionScope(tx, place, kind, held, change, losing)),
    };
  });
}

async function channelDeleted(
  db: Database,
  installationId: string,
  channelId: string,
  at: number | null,
): Promise<boolean> {
  if (!UUID.test(installationId)) return false;
  const installation = installationId.toLowerCase();
  return db.transaction(async (tx) => {
    // Noted as a leave whatever its order, since a deleted channel is never
    // joined again: a join stamped before it, arriving late, revives nothing.
    if (at === null) await noteUntimedLeave(tx, installation, channelId);
    else {
      const [noted] = rowsOf<{ last_join_us: string | number | null }>(
        await tx.execute(sql`
        INSERT INTO ${slackChannelLifecycle} (installation_id, channel_id,
          last_event_us, last_leave_us)
        VALUES (${installation}, ${channelId}, ${at}::bigint, ${at}::bigint)
        ON CONFLICT (installation_id, channel_id) DO UPDATE
          SET last_event_us = GREATEST(${slackChannelLifecycle.lastEventUs},
                EXCLUDED.last_event_us),
              last_leave_us = GREATEST(
                COALESCE(${slackChannelLifecycle.lastLeaveUs}, 0),
                EXCLUDED.last_leave_us)
        RETURNING last_join_us`),
      );
      // A join noted after the deletion (this one retried, arriving late)
      // brought the channel back: the binding stays as that join left it.
      if (noted?.last_join_us != null && Number(noted.last_join_us) > at) {
        return false;
      }
    }
    // The summary is the channel's, one for every agent in it: each agent's
    // event deletes it whatever its binding, and the later ones find none.
    // A channel_not_found never does, as a join can still prove it wrong.
    const [install] = await tx
      .select({
        workspaceId: slackInstallations.workspaceId,
        teamId: slackInstallations.teamId,
      })
      .from(slackInstallations)
      .where(eq(slackInstallations.id, installation));
    // The binding before the summary, as a summary line's write takes them
    // (its gate, then the summary): the other way, the two wait on each other.
    // The summary's row is held even when there is none, so a write of any
    // agent waits for this delete and then sees the binding gone.
    const current = await lockBinding(tx, channelOf(installation, channelId));
    if (install) {
      await holdChannelSummary(tx, { ...install, channelId });
      await deleteChannelSummary(tx, { ...install, channelId });
    }
    if (!current || !ACTIVE_OR_LEFT.has(current.status)) return false;
    await markGone(tx, current, "channel_deleted", at);
    return true;
  });
}

async function channelNotFound(
  db: Database,
  installationId: string,
  channelId: string,
  askedAt?: number,
): Promise<"gone" | "left" | "unchanged" | "stale"> {
  if (!UUID.test(installationId)) return "unchanged";
  const installation = installationId.toLowerCase();
  return db.transaction(async (tx) => {
    // The channel's event record first, then the binding, as joins and
    // deletions take them.
    const noted = await noteOf(tx, installation, channelId, { lock: true });
    // The bot joined after Slack was asked: the answer is out of date.
    if (askedAt !== undefined && noted?.join != null && noted.join > askedAt) {
      return "stale";
    }
    const current = await lockBinding(tx, channelOf(installation, channelId));
    if (!current) return "unchanged";
    // Slack shows a public channel to a bot outside it, so not finding one
    // means it was deleted.
    if (
      current.channelKind === "public_channel" &&
      ACTIVE_OR_LEFT.has(current.status)
    ) {
      await noteUntimedLeave(tx, installation, channelId);
      await markGone(tx, current, "channel_not_found", null);
      return "gone";
    }
    // A private channel hides from a bot outside it: deleted, or the bot was
    // removed and its group_left lost. Only a channel the bot was in can be
    // either, and the cleanup a deletion starts cannot be undone, so it is
    // taken as the removal.
    if (
      current.channelKind === "private_channel" &&
      current.status === "ready" &&
      current.membership?.state === "joined"
    ) {
      await noteUntimedLeave(tx, installation, channelId);
      await markLeft(tx, current, null, "channel_not_found");
      return "left";
    }
    return "unchanged";
  });
}

// Only the agent's admins decide, in person, read again under lock: a
// workspace owner or admin who does not administer the agent is refused like
// anyone else, so the check `callerHoldsRight` makes (role or agent admin)
// is not used, and a key is refused even when its creator is an admin.
async function resolve(
  db: Database,
  input: ResolveSurfaceBindingInput,
  decision: "approve" | "reject",
): Promise<ResolveSurfaceBindingResult> {
  const { workspaceId } = input;
  if (!UUID.test(input.agentId) || !UUID.test(input.bindingId)) {
    return { outcome: "not_found" };
  }
  const agentId = input.agentId.toLowerCase();
  const bindingId = input.bindingId.toLowerCase();
  return db.transaction(async (tx) => {
    const actor = input.principal.actor;
    if (actor?.apiKeyId) return { outcome: "outranked" };
    const userId = actor?.userId;
    if (!userId) return { outcome: "actor_inactive" };
    const role = await lockedRole(tx, workspaceId, userId);
    if (role === null) return { outcome: "actor_inactive" };
    const [agent] = await tx
      .select({ status: agents.status })
      .from(agents)
      .where(and(eq(agents.id, agentId), eq(agents.workspaceId, workspaceId)))
      .limit(1)
      .for("key share");
    if (!agent || agent.status === "archived") return { outcome: "not_found" };
    if (!(await lockedAdministers(tx, workspaceId, agentId, userId))) {
      return { outcome: "outranked" };
    }
    const [found] = await tx
      .select({ ...columns, createdBy: surfaceBindings.createdBy })
      .from(surfaceBindings)
      .where(
        and(
          eq(surfaceBindings.id, bindingId),
          eq(surfaceBindings.workspaceId, workspaceId),
          eq(surfaceBindings.agentId, agentId),
        ),
      )
      .limit(1)
      .for("update");
    if (!found) return { outcome: "not_found" };
    const { createdBy, ...row } = found;
    const current = recordOf(row);
    if (current.status !== "pending_approval") {
      const again =
        current.revision === input.revision + 1 &&
        (decision === "approve"
          ? current.status === "ready" && current.approvedAt !== null
          : current.status === "revoked");
      return again
        ? { outcome: "replayed", binding: current }
        : { outcome: "conflict" };
    }
    if (current.revision !== input.revision) return { outcome: "conflict" };
    // What the approval covers: the join/leave events noted so far. A leave
    // noted later and stamped later voids it; a late one from before does not.
    const [noted] =
      decision === "approve" &&
      current.installationId !== null &&
      current.channelId !== null
        ? await tx
            .select({ us: slackChannelLifecycle.lastEventUs })
            .from(slackChannelLifecycle)
            .where(
              and(
                eq(
                  slackChannelLifecycle.installationId,
                  current.installationId,
                ),
                eq(slackChannelLifecycle.channelId, current.channelId),
              ),
            )
            .limit(1)
        : [];
    await tx
      .update(surfaceBindings)
      .set({
        ...(decision === "approve"
          ? {
              status: "ready" as const,
              approvedAt: DB_NOW,
              approvedLifecycleUs: noted?.us ?? 0,
            }
          : { status: "revoked" as const, revokedAt: DB_NOW }),
        revision: sql`${surfaceBindings.revision} + 1`,
        updatedAt: DB_NOW,
      })
      .where(eq(surfaceBindings.id, bindingId));
    const [after] = await tx
      .select(columns)
      .from(surfaceBindings)
      .where(eq(surfaceBindings.id, bindingId));
    if (!after)
      throw new Error(`surface binding ${bindingId} vanished in its tx`);
    const binding = recordOf(after);
    if (decision === "reject") {
      await tx.execute(sql`
        UPDATE slack_outbox
        SET status = 'failed', error_code = 'not_addressed',
          claim_token = NULL, lease_expires_at = NULL
        WHERE installation_id = ${after.installationId}
          AND channel_id = ${after.channelId}
          AND status = 'pending'
          AND NOT (kind = 'notice' AND session_id IS NULL)
          -- An emergency stop's line still goes: the bot may be in it.
          AND kind <> 'emergency_stop_notice'`);
    }
    const receiptId = await writeReceipt(
      tx,
      input.principal,
      binding,
      "resolve_surface_binding",
      { decision, requested_by_user_id: createdBy },
    );
    return { outcome: "resolved", binding, receiptId };
  });
}
