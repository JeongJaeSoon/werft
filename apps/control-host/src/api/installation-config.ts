import type {
  InstallationConfig,
  SessionArchiveStatus,
  UpdateInstallationConfigRequest,
  UpdateInstallationConfigResponse,
} from "@werft-ai/contracts";
import type { InstallationConfigStore } from "@werft-ai/db";
import type {
  AuthorizationPolicy,
  Caller,
  ConversationRuntimeReport,
} from "@werft-ai/platform";
import type { InstallationConfigSource } from "../wiring/installation-config.ts";
import type { CheckpointStorageConfig } from "./checkpoints.ts";
import { requireSignInAdmin } from "./provider-admin.ts";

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
}) {
  const turnsAtOnce = async () => {
    const report = await deps.runtimeReport();
    return {
      conversation_turns_at_once: report?.turnsAtOnce ?? null,
      conversation_turns_reported_at: report?.reportedAt.toISOString() ?? null,
    };
  };
  return {
    async read(caller: Caller): Promise<InstallationConfig> {
      await requireSignInAdmin(deps.authorization, caller);
      return {
        ...(await deps.source.view()),
        session_archive: deps.sessionArchive,
        ...(await turnsAtOnce()),
      };
    },

    async change(
      caller: Caller,
      body: UpdateInstallationConfigRequest,
    ): Promise<UpdateInstallationConfigResponse> {
      const audit = await requireSignInAdmin(deps.authorization, caller);
      const values = Object.fromEntries(
        Object.entries(body).filter(([, value]) => value !== undefined),
      );
      const { changed } = await deps.store.setValues({ values, audit });
      return {
        ...(await deps.source.view()),
        session_archive: deps.sessionArchive,
        ...(await turnsAtOnce()),
        ...(changed ? { receipt_id: audit.receiptId } : {}),
      };
    },
  };
}

export type InstallationConfigAdmin = ReturnType<
  typeof createInstallationConfigAdmin
>;
