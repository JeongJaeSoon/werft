import { randomUUID } from "node:crypto";
import type { InstallationConfigKey } from "@werft-ai/contracts";
import type { RoleAction } from "./permission-policy.ts";
import type { AuthorizationPolicy, Caller } from "./policy.ts";
import type { LoginProviderAudit } from "./ports/login-provider-store.ts";
import { requirePermitted } from "./require-permitted.ts";
import { SessionServiceError } from "./service-errors.ts";

const manage = "installation.settings.manage";

// Adding a setting requires an explicit choice of its write authority.
const configActions = {
  pending_request_ttl_sec: manage,
  storage_limit_bytes: manage,
  session_cost_limit_usd: manage,
  session_token_limit: manage,
  workspace_enforce: manage,
  max_turn_seconds: manage,
  provider_max_retries: manage,
  worker_idle_sec: manage,
  session_archive_after_days: manage,
  session_archive_dry_run: manage,
  checkpoint_gc_dry_run: manage,
  reconciler_dry_run: manage,
  session_cleanup_after_days: "session_cleanup.manage",
  workspace_stopped_ttl_sec: manage,
  workspace_paused_ttl_sec: manage,
  workspace_detached_ttl_sec: manage,
  workspace_gc_min_age_sec: manage,
  checkpoint_workspace_limit_bytes: manage,
  checkpoint_light_write_enabled: manage,
  pending_request_park_after_sec: manage,
  parked_request_ttl_sec: manage,
  slack_events_global_per_minute: manage,
  slack_events_agent_per_minute: manage,
  slack_events_bot_per_minute: manage,
  slack_close_links: manage,
  workspace_reuse: manage,
  turn_stall_after_sec: manage,
  queue_owner_share_percent: manage,
  queue_slot_hold_sec: manage,
  queue_long_turn_sec: manage,
  queue_long_session_sec: manage,
  turn_yield_enabled: manage,
  turn_yield_after_sec: manage,
  conversation_cells: manage,
  task_proposal_open_sec: manage,
  task_proposals_closed_per_pass: manage,
  packages_redirect_hosts: manage,
  event_replay_batch_bytes: manage,
  trace_content_mode: manage,
  trace_content_bytes: manage,
  trace_ingest_request_bytes: manage,
  trace_ingest_bytes_per_minute: manage,
  trace_bytes_per_trace: manage,
  slack_input_hold_sec: manage,
  slack_task_reply_wait_sec: manage,
  packages_min_release_age_days: manage,
  budget_time_zone: manage,
  slack_channel_kind_check_utc_minute: manage,
  slack_channel_kind_check_interval_hours: manage,
} satisfies Record<InstallationConfigKey, RoleAction>;

/** A mixed save needs every action. Even an empty one returns the admin view. */
export function installationConfigActions(keys: readonly string[]) {
  const actions = new Set<RoleAction>([manage]);
  for (const key of keys) {
    if (!Object.hasOwn(configActions, key))
      throw new SessionServiceError(
        "BAD_REQUEST",
        "Unknown installation setting",
      );
    actions.add(configActions[key as InstallationConfigKey]);
  }
  return actions;
}

/**
 * How people sign in is a signed-in admin's to change, and
 * not an API key's, whatever it holds. Returns who to record the change as.
 */
export async function requireSignInAdmin(
  authorization: AuthorizationPolicy,
  caller: Caller,
  keys: readonly string[] = [],
): Promise<LoginProviderAudit> {
  for (const action of installationConfigActions(keys))
    await requirePermitted(authorization, caller, action, {
      kind: "workspace",
      id: caller.ownerId,
    });
  const userId = caller.actor?.userId;
  const workspaceId = caller.actor?.workspaceId;
  if (caller.subject.principal?.kind !== "user" || !userId || !workspaceId) {
    throw new SessionServiceError(
      "FORBIDDEN",
      "Only a signed-in person manages installation settings",
      undefined,
      { reason_code: "role" },
    );
  }
  return {
    userId,
    workspaceId,
    receiptId: randomUUID(),
    requestId: caller.requestId,
  };
}

/**
 * Runs a login-method write. One the store refuses, the workspace having been
 * handed over since the policy allowed it, is asked of the policy again, which
 * records the denial and throws.
 */
export async function asLoginMethodOwner<T>(
  authorization: AuthorizationPolicy,
  caller: Caller,
  write: () => Promise<T>,
): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (error instanceof SessionServiceError && error.code === "FORBIDDEN") {
      await requireLoginMethodOwner(authorization, caller);
    }
    throw error;
  }
}

/** `requireSignInAdmin` for a change to how people sign in: the primary owner's. */
export async function requireLoginMethodOwner(
  authorization: AuthorizationPolicy,
  caller: Caller,
): Promise<LoginProviderAudit> {
  await requirePermitted(authorization, caller, "login_method.manage", {
    kind: "workspace",
    id: caller.ownerId,
  });
  return requireSignInAdmin(authorization, caller);
}
