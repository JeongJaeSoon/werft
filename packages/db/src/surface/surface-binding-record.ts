import { randomUUID } from "node:crypto";
import type {
  BindingListen,
  SlackSurfaceAction,
  SurfaceMembershipState,
} from "@werft-ai/contracts";
import type {
  ChangeSurfaceBindingInput,
  Principal,
  SurfaceBindingAdmin,
  SurfaceBindingRecord,
} from "@werft-ai/platform";
import { receiptActorOf } from "@werft-ai/platform";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { findPgError } from "../control-shared.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { surfaceBindings } from "../schema.ts";
import { insertPrincipalReceipt } from "../sessions/index.ts";
import { agentAccountOn } from "./channel-agent-account.ts";
import { bindingModeRead } from "./dm-rows.ts";
import { workspaceSharedChannelUses } from "./shared-channel-use.ts";

// The statuses a deletion or a lost channel changes: a binding in use, one
// waiting, one the bot left. A revoked, gone or legacy row stays.
export const ACTIVE_OR_LEFT = new Set(["ready", "pending_approval", "left"]);

/** What a save reads of the binding it writes over. */
export const savedOver = {
  id: surfaceBindings.id,
  agentId: surfaceBindings.agentId,
  status: surfaceBindings.status,
  surfaceKind: surfaceBindings.surfaceKind,
  mode: surfaceBindings.mode,
  listen: surfaceBindings.listen,
  m1JudgmentsPerHour: surfaceBindings.m1JudgmentsPerHour,
  reportMode: surfaceBindings.reportMode,
  agentAccount: surfaceBindings.agentAccount,
  home: surfaceBindings.home,
  ceilingActions: surfaceBindings.ceilingActions,
  ceilingDisclosure: surfaceBindings.ceilingDisclosure,
  revision: surfaceBindings.revision,
  emergencyStoppedAt: surfaceBindings.emergencyStoppedAt,
  emergencyStoppedBy: surfaceBindings.emergencyStoppedBy,
  emergencyStopReason: surfaceBindings.emergencyStopReason,
  externalShared: surfaceBindings.externalShared,
  sharedOrganizations: surfaceBindings.sharedOrganizations,
  sharedTools: surfaceBindings.sharedTools,
  sharedFiles: surfaceBindings.sharedFiles,
};

type SetInput = Parameters<SurfaceBindingAdmin["set"]>[0];
type Settings = Pick<SetInput, "mode" | "home" | "ceiling">;
/** A `set`, or a `change`, which leaves out what it keeps. */
export type SaveInput = Omit<SetInput, keyof Settings> &
  Partial<Settings> &
  Pick<
    ChangeSurfaceBindingInput,
    "sharedTools" | "sharedFiles" | "emergencyStoppedAt"
  >;

type SavedOver = Pick<
  typeof surfaceBindings.$inferSelect,
  | "mode"
  | "listen"
  | "m1JudgmentsPerHour"
  | "reportMode"
  | "agentAccount"
  | "home"
  | "ceilingActions"
  | "ceilingDisclosure"
  | "revision"
>;

/**
 * Whether a whole save would write over a binding its sender did not see. One
 * that says what is stored already writes over nothing, and neither does a DM
 * row's mode, the one setting it holds.
 */
export function writesOverUnseen(
  input: SaveInput,
  current: SavedOver | undefined,
): boolean {
  const { expectedRevision, ceiling } = input;
  if (expectedRevision === undefined) return false;
  if (expectedRevision === (current?.revision ?? null)) return false;
  if (!current) return true;
  const keeps = <Value>(sent: Value | undefined, stored: Value) =>
    sent === undefined || sent === stored;
  const actions = new Set<string>(ceiling?.actions ?? current.ceilingActions);
  return !(
    (input.channelId === null || keeps(input.mode, current.mode)) &&
    keeps(input.home, current.home) &&
    keeps(input.listen, current.listen) &&
    keeps(input.m1JudgmentsPerHour, current.m1JudgmentsPerHour) &&
    keeps(input.reportMode, current.reportMode) &&
    keeps(input.agentAccount, current.agentAccount) &&
    keeps(ceiling?.disclosure, current.ceilingDisclosure) &&
    actions.size === new Set(current.ceilingActions).size &&
    current.ceilingActions.every((action) => actions.has(action))
  );
}

/**
 * Why a save that turns a channel on does not end the stop it is under: it
 * says no reason, or names a stop that is over while another one holds.
 */
export function endRefusal(
  { reason, emergencyStoppedAt: seen }: SaveInput,
  stop: { emergencyStoppedAt: string | null },
): { outcome: "reason_required" | "conflict" } | null {
  if (reason === undefined) return { outcome: "reason_required" };
  return seen !== undefined && seen.toISOString() !== stop.emergencyStoppedAt
    ? { outcome: "conflict" }
    : null;
}

/**
 * The settings a save writes: what it leaves out is kept from the row as it
 * is locked now. Null when it leaves something out and there is no row.
 */
export function settingsOver(
  input: Partial<Settings>,
  current:
    | {
        mode: Settings["mode"];
        home: boolean;
        ceilingActions: string[];
        ceilingDisclosure: Settings["ceiling"]["disclosure"];
      }
    | undefined,
) {
  const mode = input.mode ?? current?.mode;
  const home = input.home ?? current?.home;
  const ceiling =
    input.ceiling ??
    (current && {
      actions: current.ceilingActions,
      disclosure: current.ceilingDisclosure,
    });
  return mode === undefined || home === undefined || ceiling === undefined
    ? null
    : { mode, home, ceiling };
}

/** The live binding of an install's channel, or its DM row (`null`). */
export function channelOf(installationId: string, channelId: string | null) {
  return and(
    eq(surfaceBindings.installationId, installationId),
    channelId === null
      ? eq(surfaceBindings.surfaceKind, "dm")
      : eq(surfaceBindings.externalSurfaceId, channelId),
    isNull(surfaceBindings.revokedAt),
  );
}

/** The agent's other live bindings stop being its home. */
export async function clearOtherHomes(
  tx: Database,
  agentId: string,
  keptId: string | undefined,
) {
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
        ...(keptId === undefined ? [] : [ne(surfaceBindings.id, keptId)]),
      ),
    );
}

const LIVE_UNIQUE_INDEXES = new Set([
  "surface_bindings_channel_live_uniq",
  "surface_bindings_dm_live_uniq",
  "surface_bindings_home_live_uniq",
]);

// Two writes racing to one channel, the DM row or the home: a live index
// refuses the second.
export function isLiveConflict(error: unknown): boolean {
  const constraint = findPgError(error, "23505")?.constraint;
  return typeof constraint === "string" && LIVE_UNIQUE_INDEXES.has(constraint);
}

/**
 * The channel's switches as a save writes them; an unsent one keeps what the
 * channel has (a new row is set by no one). The agent account is never turned
 * on where Slack last said another organization shares the channel, and turning
 * it on is the one thing that ends a pause a guest caused. Connected tools and
 * files are turned on only there, for the organizations Slack named, and only
 * as far as the workspace allows.
 */
export async function switchesWrite(
  tx: Database,
  workspaceId: string,
  sent: Pick<SaveInput, "agentAccount" | "sharedTools" | "sharedFiles">,
  current:
    | { externalShared: boolean; sharedOrganizations: string[] | null }
    | undefined,
): Promise<
  | {
      agentAccount?: boolean;
      agentAccountGuestPausedAt?: null;
      sharedTools?: boolean;
      sharedFiles?: boolean;
    }
  | {
      outcome:
        | "external_shared"
        | "not_shared"
        | "sharing_unknown"
        | "workspace_off";
    }
> {
  const { agentAccount, sharedTools, sharedFiles } = sent;
  if (agentAccount && current?.externalShared === true) {
    return { outcome: "external_shared" };
  }
  if (sharedTools || sharedFiles) {
    if (!current?.externalShared) return { outcome: "not_shared" };
    if (!current.sharedOrganizations?.length) {
      return { outcome: "sharing_unknown" };
    }
    const allowed = await workspaceSharedChannelUses(tx, workspaceId);
    if ((sharedTools && !allowed.tools) || (sharedFiles && !allowed.files)) {
      return { outcome: "workspace_off" };
    }
  }
  return {
    ...(agentAccount === undefined ? {} : { agentAccount }),
    ...(agentAccount ? { agentAccountGuestPausedAt: null } : {}),
    ...(sharedTools === undefined ? {} : { sharedTools }),
    ...(sharedFiles === undefined ? {} : { sharedFiles }),
  };
}

type ReceiptOperation =
  | "set_surface_binding"
  | "request_surface_binding"
  | "resolve_surface_binding"
  | "emergency_stop_surface_binding";

const installationActor = (installationId: string | null) => ({
  principal: { kind: "installation" as const, id: installationId ?? "" },
  actor_user_id: null,
  agent_id: null,
});

export async function writeReceipt(
  tx: Database,
  principal: Principal | null,
  binding: SurfaceBindingRecord,
  operation: ReceiptOperation = "set_surface_binding",
  extra: Record<string, unknown> = {},
): Promise<string> {
  const id = randomUUID();
  await insertPrincipalReceipt(tx, principal, {
    id,
    ownerId: binding.workspaceId,
    actor:
      principal === null
        ? installationActor(binding.installationId)
        : receiptActorOf(principal),
    operation,
    targetRef: {
      resource: { kind: "surface_binding", id: binding.id },
      workspace_id: binding.workspaceId,
    },
    status: "succeeded",
    result: {
      surface_binding_id: binding.id,
      agent_id: binding.agentId,
      installation_id: binding.installationId,
      channel_id: binding.channelId,
      channel_kind: binding.channelKind,
      mode: binding.mode,
      listen: binding.listen,
      m1_judgments_per_hour: binding.m1JudgmentsPerHour,
      report_mode: binding.reportMode,
      home: binding.home,
      agent_account: binding.agentAccount,
      shared_tools: binding.sharedTools,
      shared_files: binding.sharedFiles,
      ceiling: binding.ceiling,
      status: binding.status,
      revision: binding.revision,
      ...extra,
    },
  });
  return id;
}

/** The columns a binding is read with: `SurfaceBindingRow`'s. */
export const bindingColumns = {
  id: surfaceBindings.id,
  workspaceId: surfaceBindings.workspaceId,
  agentId: surfaceBindings.agentId,
  installationId: surfaceBindings.installationId,
  channelId: surfaceBindings.externalSurfaceId,
  channelKind: surfaceBindings.surfaceKind,
  mode: bindingModeRead(),
  listen: surfaceBindings.listen,
  m1JudgmentsPerHour: surfaceBindings.m1JudgmentsPerHour,
  reportMode: surfaceBindings.reportMode,
  ceilingActions: surfaceBindings.ceilingActions,
  ceilingDisclosure: surfaceBindings.ceilingDisclosure,
  home: surfaceBindings.home,
  memoryWritePolicy: surfaceBindings.memoryWritePolicy,
  agentAccount: agentAccountOn(),
  agentAccountGuestPausedAt: surfaceBindings.agentAccountGuestPausedAt,
  status: surfaceBindings.status,
  approvedAt: surfaceBindings.approvedAt,
  membershipState: surfaceBindings.membership,
  membershipError: surfaceBindings.membershipError,
  muted: surfaceBindings.muted,
  externalShared: surfaceBindings.externalShared,
  sharingObservedAt: surfaceBindings.externalSharedAt,
  sharedTools: surfaceBindings.sharedTools,
  sharedFiles: surfaceBindings.sharedFiles,
  sharedCalls: sql<boolean>`coalesce((
    SELECT (w.settings ->> 'shared_channel_calls')::boolean FROM workspaces w
    WHERE w.id = ${surfaceBindings.workspaceId}), true)`,
  emergencyStoppedAt: surfaceBindings.emergencyStoppedAt,
  emergencyStoppedBy: surfaceBindings.emergencyStoppedBy,
  emergencyStopReason: surfaceBindings.emergencyStopReason,
  emergencyStoppedByName: sql<string | null>`(
    SELECT u.display_name FROM users u
    WHERE u.id = ${surfaceBindings.emergencyStoppedBy})`,
  listenChangedAt: surfaceBindings.listenChangedAt,
  listenChangedBy: surfaceBindings.listenChangedBy,
  listenChangedVia: surfaceBindings.listenChangedVia,
  listenChangedByName: sql<string | null>`(
    SELECT u.display_name FROM users u
    WHERE u.id = ${surfaceBindings.listenChangedBy})`,
  revision: surfaceBindings.revision,
  createdAt: surfaceBindings.createdAt,
  revokedAt: surfaceBindings.revokedAt,
};

/**
 * The columns a save from the console adds when it changes what a channel
 * hears: who, when, and that it was the web. None for a new channel or a
 * save that leaves `listen` as it was.
 */
export function webListenChange(
  before: BindingListen | undefined,
  next: BindingListen | undefined,
  userId: string,
) {
  return before === undefined || next === undefined || next === before
    ? {}
    : {
        listenChangedAt: DB_NOW,
        listenChangedBy: userId,
        listenChangedVia: "web" as const,
      };
}

/** A binding as its columns are selected, before it is read as a record. */
export type SurfaceBindingRow = Omit<
  SurfaceBindingRecord,
  "ceiling" | "membership" | "emergencyStop" | "listenChanged"
> & {
  listenChangedAt: Date | null;
  listenChangedBy: string | null;
  listenChangedVia: "slack" | "web" | null;
  listenChangedByName: string | null;
  ceilingActions: string[];
  ceilingDisclosure: SurfaceBindingRecord["ceiling"]["disclosure"];
  membershipState: SurfaceMembershipState | null;
  membershipError: string | null;
  emergencyStoppedAt: Date | null;
  emergencyStoppedBy: string | null;
  emergencyStopReason: string | null;
  emergencyStoppedByName: string | null;
};

export function recordOf(row: SurfaceBindingRow): SurfaceBindingRecord {
  const {
    ceilingActions,
    ceilingDisclosure,
    membershipState,
    membershipError,
    emergencyStoppedAt,
    emergencyStoppedBy,
    emergencyStopReason,
    emergencyStoppedByName,
    listenChangedAt,
    listenChangedBy,
    listenChangedVia,
    listenChangedByName,
    ...rest
  } = row;
  return {
    ...rest,
    listenChanged:
      listenChangedAt === null || listenChangedVia === null
        ? null
        : {
            at: listenChangedAt,
            by:
              listenChangedBy === null || listenChangedByName === null
                ? null
                : { userId: listenChangedBy, name: listenChangedByName },
            via: listenChangedVia,
          },
    emergencyStop:
      emergencyStoppedAt === null || emergencyStopReason === null
        ? null
        : {
            stoppedAt: emergencyStoppedAt,
            stoppedBy:
              emergencyStoppedBy === null || emergencyStoppedByName === null
                ? null
                : { userId: emergencyStoppedBy, name: emergencyStoppedByName },
            reason: emergencyStopReason,
          },
    membership:
      membershipState === null
        ? null
        : { state: membershipState, error: membershipError },
    // The ceiling check keeps the column inside the Slack actions.
    ceiling: {
      actions: ceilingActions as SlackSurfaceAction[],
      disclosure: ceilingDisclosure,
    },
  };
}

/** A record read under its row lock, with the event stamp its approval holds. */
export type LockedBinding = SurfaceBindingRecord & {
  approvedLifecycleUs: number | null;
};

// A public channel Slack was thought to have deleted has the bot in it
// again: in use, as before.
export async function reopenGone(
  tx: Database,
  current: LockedBinding,
): Promise<void> {
  await tx
    .update(surfaceBindings)
    .set({
      status: "ready",
      revision: sql`${surfaceBindings.revision} + 1`,
      updatedAt: DB_NOW,
    })
    .where(eq(surfaceBindings.id, current.id));
  const [after] = await tx
    .select(bindingColumns)
    .from(surfaceBindings)
    .where(eq(surfaceBindings.id, current.id));
  if (!after)
    throw new Error(`surface binding ${current.id} vanished in its tx`);
  await writeReceipt(tx, null, recordOf(after), "set_surface_binding", {
    reason: "rejoined_channel",
    previous_status: current.status,
  });
}
