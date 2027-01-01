import type {
  AuditExportStatus,
  InstallationConfig,
  SessionArchiveStatus,
  UpdateInstallationConfigRequest,
  UpdateInstallationConfigResponse,
} from "@werft-ai/contracts";
import {
  type AuditExportProgress,
  createPostgresInstallationConfigStore,
  createPostgresIsolationChecks,
  type Database,
  type InstallationConfigStore,
  readAuditExportProgress,
} from "@werft-ai/db";
import {
  AUDIT_EXPORT_KEY_GRACE_MS,
  type AuthorizationPolicy,
  type Caller,
  type InstalledIsolation,
  installationConfigActions,
  type liveRuntimes,
  lowestOf,
  redirectHostOverlaps,
  requireSignInAdmin,
  SessionServiceError,
} from "@werft-ai/platform";
import { monitoringHosts } from "../monitoring/destinations.ts";
import type { InstallationConfigSource } from "../wiring/installation-config.ts";
import type { CheckpointStorageConfig } from "./checkpoints.ts";
import {
  type SavedAddressRefusal,
  savedAddressRefusals,
} from "./egress/egress-allowlist.ts";
import { freshLookup } from "./installation/installation-hosts.ts";
import {
  type IsolationResults,
  isolationResultsReader,
} from "./isolation-results.ts";

/** Whether this API's object store could hold archived events. */
export function sessionArchiveStatusOf(
  storage: CheckpointStorageConfig | "disabled",
): SessionArchiveStatus {
  if (storage === "disabled") {
    return { available: false, reason: "object_store_disabled" };
  }
  return storage.protection === "locked"
    ? { available: true, reason: null }
    : { available: false, reason: "unversioned" };
}

// The reconciler passes every few seconds; one that said nothing this long is
// down, or its pass never got to the export.
const AUDIT_EXPORT_QUIET_MS = 10 * 60_000;

/** How the audit export stands, for the console's status line. */
export function auditExportStatusOf(input: {
  /** False where this API has no object store. */
  available: boolean;
  /** Null while the export is off. */
  progress: AuditExportProgress | null;
  now?: number;
}): AuditExportStatus {
  const { progress } = input;
  const last = progress?.last ?? null;
  const now = input.now ?? Date.now();
  const base = {
    reason: null,
    stopped_since: null,
    checked_at: last?.checkedAt.toISOString() ?? null,
    waiting_rows: progress?.waitingRows ?? null,
    oldest_waiting_at: progress?.oldestWaitingAt?.toISOString() ?? null,
    reading_earlier_rows: progress?.readingEarlierRows ?? false,
    last_uploaded_at: last?.uploadedAt?.toISOString() ?? null,
    object_lock: last?.locked ?? null,
  };
  if (!input.available) {
    return { ...base, state: "unavailable", reason: "object_store_disabled" };
  }
  if (progress === null) return { ...base, state: "off" };
  if (last === null || now - last.checkedAt.getTime() > AUDIT_EXPORT_QUIET_MS) {
    return { ...base, state: "waiting" };
  }
  const settling =
    (last.state === "key_missing" || last.state === "key_differs") &&
    now - last.stateSince.getTime() < AUDIT_EXPORT_KEY_GRACE_MS;
  if (last.state === "running" || settling) {
    return { ...base, state: "running" };
  }
  return {
    ...base,
    state: "stopped",
    reason: last.state,
    stopped_since: last.stateSince.toISOString(),
  };
}

/**
 * The installation settings' store, with what the settings warn of beside
 * it: saved allowed addresses the console would refuse now, and what the
 * isolation checks last found.
 */
export function installationConfigStoreOf(db: Database) {
  const rules = {
    resolve: async (host: string) =>
      (await freshLookup(host)).map((answer) => answer.address),
    collectorHosts: () => monitoringHosts(db),
  };
  return {
    ...createPostgresInstallationConfigStore(db),
    savedAddressRefusals: () => savedAddressRefusals(db, rules),
    auditExportProgress: () => readAuditExportProgress(db),
    isolationResults: isolationResultsReader(
      createPostgresIsolationChecks(db),
      process.env,
    ),
  };
}

/** The owners' view of the installation settings, and saving them. */
export function createInstallationConfigAdmin(deps: {
  authorization: AuthorizationPolicy;
  source: InstallationConfigSource;
  store: Pick<
    InstallationConfigStore,
    "setValues" | "allowedAddresses" | "budgetTimeZoneChange"
  > & {
    savedAddressRefusals(): Promise<SavedAddressRefusal[]>;
    auditExportProgress(): Promise<AuditExportProgress>;
    /** What the isolation checks last found, where the installation runs any. */
    isolationResults?(): Promise<IsolationResults>;
  };
  sessionArchive: SessionArchiveStatus;
  /** The conversation runtimes that are there, and what they say together. */
  liveRuntimes: () => ReturnType<typeof liveRuntimes>;
  /** Which isolation levels the deployment has, once it is read. */
  isolation?: () => InstalledIsolation;
}) {
  const turnsAtOnce = async () => {
    const live = await deps.liveRuntimes();
    return {
      conversation_runtimes: live.runtimes,
      conversation_turns_at_once: live.turnsAtOnce,
      conversation_turns_reported_at: live.reportedAt?.toISOString() ?? null,
    };
  };
  const hasObjectStore = deps.sessionArchive.reason !== "object_store_disabled";
  const answer = async (): Promise<InstallationConfig> => {
    const view = await deps.source.view();
    return {
      ...view,
      session_archive: deps.sessionArchive,
      audit_export: auditExportStatusOf({
        available: hasObjectStore,
        // Off, the rows to come pile up and are not worth counting.
        progress: view.audit_export_enabled.value
          ? await deps.store.auditExportProgress()
          : null,
      }),
      ...(await turnsAtOnce()),
      packages_redirect_overlaps: redirectHostOverlaps(
        view.packages_redirect_hosts.value,
        await deps.store.allowedAddresses(),
      ),
      allowed_address_refusals: await deps.store.savedAddressRefusals(),
      budget_time_zone_change: await deps.store.budgetTimeZoneChange(),
      ...(deps.isolation
        ? { lowest_isolation_level: lowestOf(deps.isolation()) }
        : {}),
      ...(await deps.store.isolationResults?.()),
    };
  };
  return {
    async read(caller: Caller): Promise<InstallationConfig> {
      await requireSignInAdmin(deps.authorization, caller);
      return answer();
    },

    async change(
      caller: Caller,
      body: UpdateInstallationConfigRequest,
    ): Promise<UpdateInstallationConfigResponse> {
      const {
        expected_packages_redirect_hosts: hostsRead,
        expected_session_archiving: archivingRead,
        ...changes
      } = body;
      const values = Object.fromEntries(
        Object.entries(changes).filter(([, value]) => value !== undefined),
      );
      const audit = await requireSignInAdmin(
        deps.authorization,
        caller,
        installationConfigActions(Object.keys(values)),
      );
      if (values.audit_export_enabled === true && !hasObjectStore) {
        const message =
          "This installation runs without an object store (CHECKPOINT_OBJECT_STORE=disabled), so there is nowhere to export the audit log to";
        throw new SessionServiceError("BAD_REQUEST", message, undefined, {
          reason_code: "object_store_disabled",
          issues: [{ path: "audit_export_enabled", message }],
        });
      }
      const {
        changed,
        redirectOverlaps: hosts = [],
        unknownTimeZone,
      } = await deps.store.setValues({
        values,
        audit,
        seen: {
          packages_redirect_hosts: { read: hostsRead },
          session_archiving: { read: archivingRead },
        },
      });
      if (unknownTimeZone !== undefined) {
        const message = `The database does not know the time zone ${unknownTimeZone}; choose another IANA time zone name`;
        throw new SessionServiceError("BAD_REQUEST", message, undefined, {
          reason_code: "unknown_time_zone",
          issues: [{ path: "budget_time_zone", message }],
        });
      }
      // A worker would reach a host the packages route alone follows to.
      if (hosts.length > 0) {
        const message = `Package download hosts that a workspace also allows its agents to reach directly: ${hosts.join(", ")}. Remove them there, or leave them off this list`;
        throw new SessionServiceError("BAD_REQUEST", message, undefined, {
          reason_code: "allowed_address_overlap",
          issues: [{ path: "packages_redirect_hosts", message }],
          hosts,
        });
      }
      return {
        ...(await answer()),
        ...(changed ? { receipt_id: audit.receiptId } : {}),
      };
    },
  };
}

export type InstallationConfigAdmin = ReturnType<
  typeof createInstallationConfigAdmin
>;
