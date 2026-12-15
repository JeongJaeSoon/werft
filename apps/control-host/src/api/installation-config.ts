import type {
  InstallationConfig,
  SessionArchiveStatus,
  UpdateInstallationConfigRequest,
  UpdateInstallationConfigResponse,
} from "@werft-ai/contracts";
import type { InstallationConfigStore } from "@werft-ai/db";
import {
  type AuthorizationPolicy,
  type Caller,
  type ConversationRuntimeReport,
  redirectHostOverlaps,
  requireSignInAdmin,
  SessionServiceError,
} from "@werft-ai/platform";
import type { InstallationConfigSource } from "../wiring/installation-config.ts";
import type { CheckpointStorageConfig } from "./checkpoints.ts";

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

/** The admins' view of the installation settings, and saving them. */
export function createInstallationConfigAdmin(deps: {
  authorization: AuthorizationPolicy;
  source: InstallationConfigSource;
  store: Pick<InstallationConfigStore, "setValues">;
  sessionArchive: SessionArchiveStatus;
  /** What the conversation runtime last said when asking for a turn. */
  runtimeReport: () => Promise<ConversationRuntimeReport | null>;
  /** Every workspace's allowed addresses, each once. */
  allowedAddresses: () => Promise<{ host: string; port: number }[]>;
}) {
  const turnsAtOnce = async () => {
    const report = await deps.runtimeReport();
    return {
      conversation_turns_at_once: report?.turnsAtOnce ?? null,
      conversation_turns_reported_at: report?.reportedAt.toISOString() ?? null,
    };
  };
  const answer = async (): Promise<InstallationConfig> => {
    const view = await deps.source.view();
    return {
      ...view,
      session_archive: deps.sessionArchive,
      ...(await turnsAtOnce()),
      packages_redirect_overlaps: redirectHostOverlaps(
        view.packages_redirect_hosts.value,
        await deps.allowedAddresses(),
      ),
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
      const audit = await requireSignInAdmin(deps.authorization, caller);
      const values = Object.fromEntries(
        Object.entries(body).filter(([, value]) => value !== undefined),
      );
      // A worker would reach a host the packages route alone follows to.
      if (body.packages_redirect_hosts !== undefined) {
        const hosts = redirectHostOverlaps(
          body.packages_redirect_hosts,
          await deps.allowedAddresses(),
        );
        if (hosts.length > 0) {
          const message = `Package download hosts that a workspace also allows its agents to reach directly: ${hosts.join(", ")}. Remove them there, or leave them off this list`;
          throw new SessionServiceError("BAD_REQUEST", message, undefined, {
            reason_code: "allowed_address_overlap",
            issues: [{ path: "packages_redirect_hosts", message }],
            hosts,
          });
        }
      }
      const { changed } = await deps.store.setValues({ values, audit });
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
