import {
  type ApprovalRecord,
  approvalRecordSchema,
  ENDED_ADMISSION_STATES,
  type SettledRequest,
} from "@werft-ai/contracts";
import {
  ALLOW_WITHDRAWN,
  isRequestStopReason,
  type PendingRequestDisplay,
  REQUEST_CANCELLED_BY_DENIAL,
  REQUEST_STOP_REASONS,
} from "@werft-ai/platform";
import {
  and,
  desc,
  eq,
  isNotNull,
  isNull,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { namedPeople } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { pendingRequests } from "../schema.ts";
import { closedWithWait, pausedForGood } from "./pending-status.ts";
import type { WithheldTurns } from "./readable-requests.ts";

const SESSION_ENDED_STATES: ReadonlySet<string> = new Set(
  ENDED_ADMISSION_STATES,
);

/** Another's denial stopped its turn: an answer it had was dropped unused. */
export const besideDenied = (row: { settledReason: string | null }) =>
  row.settledReason === REQUEST_CANCELLED_BY_DENIAL;

type AnsweredRow = Pick<
  typeof pendingRequests.$inferSelect,
  "answer" | "answeredBy" | "answeredAt" | "resolvedAt" | "settledReason"
>;

export function deciderOf(
  row: Pick<AnsweredRow, "answeredBy" | "settledReason">,
): string | null {
  const id = (row.answeredBy as { actor_user_id?: unknown } | null)
    ?.actor_user_id;
  return besideDenied(row) || typeof id !== "string" ? null : id;
}

/**
 * How a request was settled, with what was typed unless its turn is `held`
 * back. What was typed in Slack is not kept up with the message there.
 */
export function settledAs(
  row: AnsweredRow & { answerSurface: string | null; turnSequence: number },
  held: Awaited<ReturnType<WithheldTurns>>,
): Omit<SettledRequest, "request" | "decided_by"> {
  const words =
    (row.answerSurface === "web" || row.answerSurface === "api") &&
    held.all === null &&
    !held.turns.has(row.turnSequence);
  const at = (besideDenied(row) ? row.resolvedAt : row.answeredAt) as Date;
  const decided_at = at.toISOString();
  if (besideDenied(row)) {
    return { outcome: "cancelled_beside_denied", decided_at };
  }
  const answer = row.answer as {
    decision?: unknown;
    remember?: unknown;
    choice?: unknown;
    answers?: unknown;
  };
  if (Array.isArray(answer.answers)) {
    return {
      outcome: "answered",
      decided_at,
      answers: pickedAnswers(answer.answers, words),
    };
  }
  if (answer.decision !== "allow") return { outcome: "denied", decided_at };
  return {
    outcome: answer.remember === "session" ? "allowed_session" : "allowed",
    decided_at,
    ...(typeof answer.choice === "string" ? { choice: answer.choice } : {}),
    ...(row.settledReason === ALLOW_WITHDRAWN ? { not_run: true } : {}),
  };
}

/** Why a request that takes no answer now, and had none, is closed. */
export function closedAs(row: {
  settledReason: string | null;
  waitEnded: boolean;
  expired: boolean;
  admissionState: string;
  pauseReason: string | null;
}): NonNullable<PendingRequestDisplay["closedReason"]> {
  if (isRequestStopReason(row.settledReason)) return row.settledReason;
  if (row.waitEnded) return "wait_ended";
  if (row.expired) return "expired";
  if (pausedForGood(row)) return "session_paused";
  return SESSION_ENDED_STATES.has(row.admissionState)
    ? "session_closed"
    : "stale";
}

/** What each question was answered with; what was typed only with `words`. */
export const pickedAnswers = (
  answers: readonly {
    question_id?: unknown;
    selected_option_ids?: unknown;
    free_text?: unknown;
  }[],
  words = false,
) =>
  answers.flatMap((item) =>
    typeof item?.question_id === "string"
      ? [
          {
            question_id: item.question_id,
            selected_option_ids: Array.isArray(item.selected_option_ids)
              ? item.selected_option_ids.filter(
                  (id): id is string => typeof id === "string",
                )
              : [],
            typed: typeof item.free_text === "string" && item.free_text !== "",
            ...(words && typeof item.free_text === "string"
              ? { text: item.free_text }
              : {}),
          },
        ]
      : [],
  );

/** A request a person answered, or one another's denial closed. */
export const wasDecided = (db: Database) =>
  or(
    eq(pendingRequests.settledReason, REQUEST_CANCELLED_BY_DENIAL),
    and(
      isNotNull(pendingRequests.answeredAt),
      or(
        isNull(pendingRequests.settledReason),
        notInArray(pendingRequests.settledReason, [...REQUEST_STOP_REASONS]),
      ),
      sql`NOT (${closedWithWait(db)})`,
    ),
  );

export const DECIDED_LAST_FIRST = [
  desc(
    sql`coalesce(${pendingRequests.answeredAt}, ${pendingRequests.resolvedAt})`,
  ),
  desc(pendingRequests.requestId),
];

/**
 * Who decided each of one workspace's requests, by name. A session from
 * before workspaces has no one to name.
 */
export async function decidersOf(
  db: Database,
  rows: readonly (AnsweredRow & { workspaceId: string | null })[],
): Promise<(row: AnsweredRow) => SettledRequest["decided_by"]> {
  const [first] = rows;
  if (first === undefined || first.workspaceId === null) return () => null;
  const named = await namedPeople(
    db,
    first.workspaceId,
    rows.map((row) => deciderOf(row)),
  );
  const people = new Map(
    named.map((person) => [person.user_id as string, person]),
  );
  return (row) => people.get(deciderOf(row) ?? "") ?? null;
}

export function approvalOf(row: {
  answeredBy: unknown;
  surface: string | null;
  decisionId: string | null;
}): ApprovalRecord | undefined {
  if (row.surface === null || row.decisionId === null) return undefined;
  return approvalRecordSchema.parse({
    answered_by: row.answeredBy,
    surface: row.surface,
    decision_id: row.decisionId,
  });
}
