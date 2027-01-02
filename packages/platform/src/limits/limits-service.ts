import {
  type InstallationLimitsResponse,
  type MemberLimitsResponse,
  SESSION_COUNT_EXACT_UP_TO,
} from "@werft-ai/contracts";
import {
  EXECUTION_QUEUE_HISTORY_MINUTE_SEC,
  EXECUTION_QUEUE_WINDOW_SEC,
  type ExecutionQueueFlow,
} from "@werft-ai/contracts/execution-queue";
import {
  type AuthorizationPolicy,
  type Caller,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import type { WorkerLimits } from "../scheduler/ports/execution-backend.ts";
import {
  type InstallationLimits,
  readSetting,
  type SessionLimits,
  type Setting,
  STORAGE_ACCOUNTED_CONTENT,
  sessionBudgetOf,
} from "./installation-limits.ts";
import type {
  InstallationSessionCounts,
  LimitsReader,
  PiledSessionFigure,
} from "./ports/limits-reader.ts";

/**
 * A piled-up installation figure: exact at this read while it is at most
 * SESSION_COUNT_EXACT_UP_TO, else the last minute's full count. Null, read
 * as more than SESSION_COUNT_EXACT_UP_TO, for the minute at most in which
 * that count has not passed it yet.
 */
export function piledFigure(
  counts: Pick<InstallationSessionCounts, "counted" | "sampled">,
  figure: PiledSessionFigure,
): number | null {
  const counted = counts.counted[figure];
  const sampled = counts.sampled[figure];
  if (counted <= SESSION_COUNT_EXACT_UP_TO) return counted;
  return sampled !== null && sampled > SESSION_COUNT_EXACT_UP_TO
    ? sampled
    : null;
}

/**
 * A limit as a decimal string without rounding it: the parser accepts more
 * precision than `sessions.cost_usd` keeps, and a limit shown rounded would
 * disagree with the comparison the gates make.
 */
export function decimalUsd(value: number): string {
  const text = String(value);
  const exponent = /^(\d)(?:\.(\d+))?e-(\d+)$/.exec(text);
  if (!exponent) return text;
  const [, lead, fraction = "", power] = exponent;
  return `0.${"0".repeat(Number(power) - 1)}${lead}${fraction}`;
}

const lineWait = (wait: { waiting: number; oldestWaitSec: number } | null) =>
  wait === null
    ? null
    : { waiting: wait.waiting, oldest_wait_sec: wait.oldestWaitSec };

export function requireInstallationReader(
  authorization: AuthorizationPolicy,
  actor: Caller,
) {
  return requirePermitted(authorization, actor, "usage.installation_read", {
    kind: "workspace",
    id: actor.ownerId,
  });
}

/** The limits as set, and the execution slots and queue they bound. */
export function createLimitsService(deps: {
  authorization: AuthorizationPolicy;
  reader: LimitsReader;
  // Read per request, as the gates read them. The worker limits are what a
  // launch reserved now takes; a running worker keeps its own.
  limits: Setting<InstallationLimits & SessionLimits & WorkerLimits>;
}) {
  const { authorization, reader } = deps;
  const limitsNow = () => readSetting(deps.limits);

  return {
    // Settings only, with nobody's usage, so every signed-in member's. API
    // keys never reach this route; the check below is the second layer.
    async getMemberLimits(actor: Caller): Promise<MemberLimitsResponse> {
      if (actor.actor?.principal.kind !== "user") {
        throw new SessionServiceError(
          "FORBIDDEN",
          "Only a signed-in member reads its session limits",
        );
      }
      await requirePermitted(authorization, actor, "session.read", {
        kind: "session",
        id: null,
      });
      const limits = await limitsNow();
      return {
        scope: "me",
        refreshed_at: new Date().toISOString(),
        limits: {
          max_turn_seconds: limits.maxTurnSeconds,
          session_cost_limit_usd: decimalUsd(limits.sessionCostLimitUsd),
          session_token_limit: limits.sessionTokenLimit,
        },
      };
    },

    // Every owner's turns, so the installation readers' alone, as the limits.
    async getExecutionQueueFlow(
      actor: Caller,
    ): Promise<Omit<ExecutionQueueFlow, "seat_sessions">> {
      await requireInstallationReader(authorization, actor);
      const flow = await reader.executionQueueFlow(
        EXECUTION_QUEUE_WINDOW_SEC,
        sessionBudgetOf(await limitsNow()),
      );
      return {
        window_sec: EXECUTION_QUEUE_WINDOW_SEC,
        refreshed_at: flow.readAt.toISOString(),
        ended_turns: flow.endedTurns === 0 ? null : flow.endedTurns,
        claim_wait_p95_ms: flow.claimWaitP95Ms,
        history: {
          from: flow.history.from.toISOString(),
          minute_sec: EXECUTION_QUEUE_HISTORY_MINUTE_SEC,
          sessions_in_line: flow.history.sessionsInLine,
          execution_slots_used: flow.history.executionSlotsUsed,
          execution_slot_limit: flow.history.executionSlotLimit,
        },
        agents: flow.agents.map(({ agent, sessions, seatLine, modelLine }) => ({
          agent,
          sessions: {
            running: sessions.running,
            needs_input: sessions.needsInput,
            idle: sessions.idle,
          },
          seat_line: lineWait(seatLine),
          model_line: lineWait(modelLine),
        })),
      };
    },

    // Summed over every owner, so the installation's own key's alone.
    async getInstallationLimits(
      actor: Caller,
    ): Promise<InstallationLimitsResponse> {
      await requireInstallationReader(authorization, actor);
      const limits = await limitsNow();
      const usage = await reader.installationUsage(sessionBudgetOf(limits));
      return {
        scope: "installation",
        refreshed_at: usage.readAt.toISOString(),
        limits: {
          execution_slot_limit: limits.executionSeats.seats,
          execution_seats_basis: limits.executionSeats.basis,
          storage_limit_bytes: limits.storageLimitBytes,
          max_turn_seconds: limits.maxTurnSeconds,
          session_cost_limit_usd: decimalUsd(limits.sessionCostLimitUsd),
          session_token_limit: limits.sessionTokenLimit,
          provider_max_retries: limits.providerMaxRetries,
        },
        usage: {
          execution_slots_used: usage.executionSlotsUsed,
          sessions_in_line: usage.sessionsInLine,
          sessions_waiting_after_slot_return: usage.sessionsAfterSlotReturn,
          queued_input_count: usage.queuedInputCount,
          mentions_waiting: {
            count: usage.mentionsWaiting,
            oldest_received_at:
              usage.mentionsWaitingSince?.toISOString() ?? null,
          },
          storage: {
            used_bytes: usage.storageUsedBytes,
            accounted_content: [...STORAGE_ACCOUNTED_CONTENT],
            updated_at: usage.storageUpdatedAt?.toISOString() ?? null,
          },
          outputs: {
            used_bytes: usage.outputsUsedBytes,
            updated_at: usage.outputsUpdatedAt?.toISOString() ?? null,
            complete: usage.outputsComplete,
          },
          archived_events: {
            used_bytes: usage.archivedEventsBytes,
            updated_at: usage.archivedEventsUpdatedAt?.toISOString() ?? null,
          },
          sessions: {
            queued: usage.sessions.queued,
            running: usage.sessions.running,
            needs_input: usage.sessions.needsInput,
            idle: piledFigure(usage.sessions, "idle"),
            failed: piledFigure(usage.sessions, "failed"),
            stopped: piledFigure(usage.sessions, "stopped"),
            total: piledFigure(usage.sessions, "total"),
          },
        },
      };
    },
  };
}
