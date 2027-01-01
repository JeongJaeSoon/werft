import type { ApiError } from "@werft-ai/client";
import { reasonKey } from "../../components/refusal.ts";
import type { MessageKey, Translate } from "../../i18n/i18n.tsx";
import { labelOf, type Routine, type RoutineDetail } from "./routines.tsx";

type RoutineRun = RoutineDetail["runs"][number];

export const RUN_REASON = {
  previous_run_open: "agent.routines.run.reason.previous_run_open",
  server_down: "agent.routines.run.serverDown",
  failed: "agent.routines.run.reason.failed",
  agent_stopped: "agent.routines.run.reason.agent_stopped",
  no_agent_manager: "agent.routines.run.reason.no_agent_manager",
  place_unreachable: "agent.routines.run.reason.place_unreachable",
  thread_work_stopped: "agent.routines.run.reason.thread_work_stopped",
  budget_refused: "agent.routines.run.reason.budget_refused",
  budget_zero: "agent.routines.run.reason.budget_zero",
  provider_refused: "agent.routines.run.reason.provider_refused",
  membership_unconfirmed: "agent.routines.run.reason.membership_unconfirmed",
  guest_instructions: "agent.routines.run.reason.guest_instructions",
  writer_unconfirmed: "agent.routines.run.reason.writer_unconfirmed",
  channel_shared: "agent.routines.run.reason.channel_shared",
  sharing_unconfirmed: "agent.routines.run.reason.sharing_unconfirmed",
  channel_guests: "agent.routines.run.reason.channel_guests",
  unchanged: "agent.routines.run.reason.unchanged",
  no_sources: "agent.routines.run.reason.no_sources",
  source_unreadable: "agent.routines.run.reason.source_unreadable",
  awaited_input: "agent.routines.run.reason.awaited_input",
  source_deleted: "agent.routines.run.reason.source_deleted",
} as const satisfies Record<NonNullable<RoutineRun["reason"]>, MessageKey>;

/** A `task` routine watches no place: what was not read is its packages. */
const TASK_RUN_REASON = {
  ...RUN_REASON,
  source_unreadable: "agent.routines.run.reason.packages_unread",
} as const satisfies Record<keyof typeof RUN_REASON, MessageKey>;

export const runReasons = (kind: Routine["kind"]) =>
  kind === "task" ? TASK_RUN_REASON : RUN_REASON;

const UPDATE_UNDER_WAY = {
  pull_request: "agent.routines.run.underWay.pull_request",
  session: "agent.routines.run.underWay.session",
} as const satisfies Record<
  NonNullable<RoutineRun["update_under_way"]>["by"],
  MessageKey
>;

/** The update that was open already, which a run skipped as `unchanged` may name. */
export const underWayReason = (by: unknown): MessageKey | null =>
  typeof by === "string" ? labelOf(UPDATE_UNDER_WAY, by) : null;

/** Why a run asked for now did not open, or null for any other refusal. */
export function runBlocked(
  t: Translate,
  kind: Routine["kind"],
  error: ApiError,
): string | null {
  const reason =
    underWayReason(
      (error.details as { update_under_way?: unknown } | null)
        ?.update_under_way,
    ) ?? reasonKey(error, runReasons(kind));
  if (reason === null) return null;
  return reason === RUN_REASON.previous_run_open
    ? t("agent.routines.runNow.running")
    : t("agent.routines.runNow.blocked", { reason: t(reason) });
}
