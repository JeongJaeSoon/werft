import { useQuery } from "@tanstack/react-query";
import type { ApiError } from "@werft-ai/client";
import type {
  Agent,
  AgentDetail,
  ConnectionOption,
  SavedSettings,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { guidanceFor } from "@werft-ai/react/components";
import type { ReactNode } from "react";
import { connectionsQuery } from "../../api/queries.ts";
import { isRestricted, useScopeReason } from "../../auth/guard.tsx";
import { published } from "../../components/agent-state.tsx";
import {
  budgetZeroRefusal,
  useBudgetZeroReason,
} from "../../components/budget-zero.tsx";
import { runsModel } from "../../components/connection-options.tsx";
import { reasonCode } from "../../components/refusal.ts";
import { settingsLine } from "../../components/settings-id.tsx";
import { errorKey, type Translate, useI18n } from "../../i18n/i18n.tsx";

type AgentBlock = "archived" | "paused" | "emergencyStopped" | "noSettings";

function consolePolicyBlock(
  agent: Pick<Agent, "status" | "active_settings_id" | "emergency_stop">,
): AgentBlock | null {
  if (agent.status === "paused" && agent.emergency_stop)
    return "emergencyStopped";
  if (agent.status !== "active") return agent.status;
  return published(agent) ? null : "noSettings";
}

// Only the connection is foreseen here. Whether a session starts without a
// repository, or on its settings' one, depends on the agent's GitHub settings
// row, which this screen does not read, so the server's refusal says so.
function connectionGone(
  settings: Pick<SavedSettings, "connection_id" | "runtime_config_snapshot">,
  connections: readonly ConnectionOption[] | undefined,
): boolean {
  if (connections === undefined) return false;
  const connection = connections.find(
    (listed) => listed.id === settings.connection_id,
  );
  const model = settings.runtime_config_snapshot.model;
  return (
    connection === undefined ||
    (typeof model === "string" && !runsModel(connection, model))
  );
}

/**
 * The active settings this build cannot read: the detail still names them, but
 * carries none or lists them among the unreadable rows.
 */
export function unreadableActiveSettings(detail: AgentDetail): string | null {
  const id = detail.agent.active_settings_id;
  if (id === null) return null;
  // `?? false`: an API from before the field omits it mid-rollout.
  const listed =
    detail.unreadable_settings?.some((row) => row.id === id) ?? false;
  return detail.active_settings === null || listed ? id : null;
}

/** Why no session starts with the agent now; undefined when nothing known stands against it. */
export function useNewSessionReason(detail: AgentDetail): ReactNode {
  const { t } = useI18n();
  const { client } = useWerft();
  const scopeReason = useScopeReason("sessions:write");
  const settings = detail.active_settings;
  const connections = useQuery({
    ...connectionsQuery(client),
    enabled: settings !== null,
  });
  const stopped = consolePolicyBlock(detail.agent);
  const budgetZero = useBudgetZeroReason(detail.agent);
  const unreadable = unreadableActiveSettings(detail);
  // One reason at a time, in this order: the next shows once it is lifted.
  if (scopeReason !== undefined) return scopeReason;
  if (stopped !== null) return t(AGENT_REASONS[stopped]);
  if (detail.agent.awaiting_budget) return budgetZero ?? t("budgetZero.state");
  if (unreadable !== null)
    return settingsLine(
      (vars) => t("newSession.settingsUnreadable", vars),
      unreadable,
      { copy: false },
    );
  return settings && connectionGone(settings, connections.data?.items)
    ? t("agent.newSession.blocked.connection")
    : undefined;
}

const AGENT_REASONS = {
  archived: "agent.newSession.blocked.archived",
  paused: "agent.newSession.blocked.paused",
  emergencyStopped: "agent.estop.newSessionBlocked",
  noSettings: "agent.newSession.blocked.noSettings",
} as const satisfies Record<AgentBlock, Parameters<Translate>[0]>;

// The create request's refusals about `extensions`, by `details.reason_code`.
const SKILL_REFUSALS = new Set([
  "required_removed",
  "required_replaced",
  "forbidden_revived",
  "bundle_not_approved",
  "no_current_version",
  "skill_name_collision",
  "feature_unsupported",
  "skill_tool_not_allowed",
]);

function skillRefusalOf(
  error: ApiError,
): { reason: string; bundle: string } | null {
  if (error.code !== "UNSUPPORTED_CAPABILITY") return null;
  const details = error.details as { bundle?: unknown } | null;
  const reason = reasonCode(error);
  if (typeof reason !== "string" || !SKILL_REFUSALS.has(reason)) return null;
  return {
    reason,
    bundle: typeof details?.bundle === "string" ? details.bundle : "",
  };
}

/** The settings id a start was refused for as one this build cannot read. */
function unreadableSettingsOf(error: ApiError): string | null {
  if (error.code !== "AGENT_SETTINGS_UNAVAILABLE") return null;
  const details = error.details as { settings_id?: unknown } | null;
  return reasonCode(error) === "settings_unreadable" &&
    typeof details?.settings_id === "string"
    ? details.settings_id
    : null;
}

/** What a person reads when the server refuses to start a session. */
export function newSessionRefusal(
  error: ApiError,
  t: Translate,
  locale: Parameters<typeof guidanceFor>[1],
): ReactNode {
  if (isRestricted(error)) return t("guard.restricted");
  const skill = skillRefusalOf(error);
  if (skill !== null)
    return skill.reason === "feature_unsupported"
      ? skill.bundle === ""
        ? t("newSession.skillsUnsupported")
        : t("newSession.skillRequiredUnsupported", { name: skill.bundle })
      : skill.reason === "skill_tool_not_allowed"
        ? t("newSession.skillToolMissing", { name: skill.bundle })
        : t("newSession.skillRefused", { name: skill.bundle });
  const unreadable = unreadableSettingsOf(error);
  if (unreadable !== null)
    return settingsLine(
      (vars) => t("newSession.settingsUnreadable", vars),
      unreadable,
    );
  if (reasonCode(error) === "agent_budget_zero") return budgetZeroRefusal(t);
  const key = errorKey(error.code);
  return key === "error.UNKNOWN"
    ? (guidanceFor(error.code, locale) ?? t(key))
    : t(key);
}
