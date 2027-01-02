import type { UserLocale } from "../access-control/auth.ts";
import type { AdmissionState, SessionSummary } from "../api/session.ts";

// No runtime import, zod included: the web console takes these as values
// through @werft-ai/core's root entry, as it does admission-sets.ts.

/**
 * What a session is at, in one word, for every screen and every Slack line.
 * In the order they are judged: the first that holds is the session's.
 */
export const SESSION_STATE_VALUES = [
  "ended",
  "ending",
  "stopping",
  "stopped",
  "resuming",
  "needs_approval",
  "needs_input",
  "needs_look",
  "cut_off",
  "background",
  "idle",
  "queued",
  "running",
] as const;
export type SessionState = (typeof SESSION_STATE_VALUES)[number];

/** The tabs a list files its sessions under: every state is under one. */
export const SESSION_TAB_STATES = {
  needs_input: ["needs_approval", "needs_input"],
  running: [
    "ending",
    "stopping",
    "resuming",
    "background",
    "queued",
    "running",
  ],
  idle: ["stopped", "cut_off", "idle"],
  needs_look: ["needs_look"],
  ended: ["ended"],
} as const satisfies Record<string, readonly SessionState[]>;
export type SessionTab = keyof typeof SESSION_TAB_STATES;

/** Those sessions pile up in: a count of them stops one past 1,000. */
export const PILED_SESSION_STATES: readonly SessionState[] = [
  "ended",
  "stopped",
  "needs_look",
  "cut_off",
  "idle",
];

/** Why it is at that, for the states whose word alone does not say. */
export const SESSION_STATE_REASON_VALUES = [
  "pr_merged",
  "unfinished",
  "workspace_unopened",
  "turn_failed",
  "waiting_for_slot",
] as const;
export type SessionStateReason = (typeof SESSION_STATE_REASON_VALUES)[number];

export const SESSION_STATE_WORDS: Readonly<
  Record<UserLocale, Readonly<Record<SessionState, string>>>
> = {
  ko: {
    ended: "종료됨",
    ending: "종료 중",
    stopping: "멈추는 중",
    stopped: "멈춤",
    resuming: "다시 시작하는 중",
    needs_approval: "승인 대기",
    needs_input: "답변 대기",
    needs_look: "확인 필요",
    cut_off: "끊김",
    background: "배경 작업 중",
    idle: "쉬는 중",
    queued: "대기 중",
    running: "진행 중",
  },
  en: {
    ended: "Ended",
    ending: "Ending",
    stopping: "Stopping",
    stopped: "Stopped",
    resuming: "Resuming",
    needs_approval: "Awaiting approval",
    needs_input: "Waiting for an answer",
    needs_look: "Needs a look",
    cut_off: "Cut off",
    background: "Working in the background",
    idle: "Idle",
    queued: "Queued",
    running: "In progress",
  },
  ja: {
    ended: "終了",
    ending: "終了中",
    stopping: "停止中",
    stopped: "停止",
    resuming: "再開中",
    needs_approval: "承認待ち",
    needs_input: "回答待ち",
    needs_look: "要確認",
    cut_off: "中断",
    background: "バックグラウンド作業中",
    idle: "待機中",
    queued: "開始待ち",
    running: "進行中",
  },
};

export const SESSION_STATE_REASON_WORDS: Readonly<
  Record<UserLocale, Readonly<Record<SessionStateReason, string>>>
> = {
  ko: {
    pr_merged: "PR 병합됨",
    unfinished: "끝내지 못함",
    workspace_unopened: "작업 공간을 열지 못함",
    turn_failed: "마지막 일이 실패함",
    waiting_for_slot: "빈 자리를 기다림",
  },
  en: {
    pr_merged: "PR merged",
    unfinished: "Unfinished",
    workspace_unopened: "Could not open its workspace",
    turn_failed: "Last turn failed",
    waiting_for_slot: "Waiting for a slot",
  },
  ja: {
    pr_merged: "PR マージ済み",
    unfinished: "未完了",
    workspace_unopened: "作業スペースを開けません",
    turn_failed: "最後の作業が失敗",
    waiting_for_slot: "空きを待機",
  },
};

export type SessionStateFacts = Pick<
  SessionSummary,
  "status" | "admission_state"
> &
  Partial<
    Pick<SessionSummary, "awaiting" | "pause_reason" | "last_turn_cut_off">
  > & {
    /** Whether a person's stop of it holds, not what it says. */
    readonly termination?: object | null | undefined;
    readonly execution_revocation?: object | null | undefined;
    /** Nobody can carry it on. */
    readonly agent_deleted?: boolean;
    /** Whether, ended, its worker is not yet gone with the last save. */
    readonly ending?: boolean | undefined;
    /**
     * Whether it rests at its last save, where the next message goes on from.
     * Left out, its status says so, but of one an older release stopped.
     */
    readonly waits_at_save?: boolean;
    /** What still runs behind its last turn, while none is open. */
    readonly background_work?: object | null | undefined;
  };

// The states the admission says by itself, before anything else is asked.
const BY_ADMISSION: Partial<Record<AdmissionState, SessionState>> = {
  closed: "ended",
  closing: "ending",
  stopping: "stopping",
  stopped: "stopped",
  resuming: "resuming",
};

/**
 * The one judgment of what a session is at. A list filters and counts by the
 * same rules in SQL (`sessionStateIs`), which a test holds to this one. A
 * status this build does not know comes back as sent.
 */
export function sessionStateOf(session: SessionStateFacts): SessionState {
  const { admission_state: admission, status } = session;
  // Emptied of its admission's word, a park for an answer is the wait itself.
  const parked = session.pause_reason === "awaiting_input";
  if (admission === "pausing" && !parked) return "stopping";
  if (admission === "closed" && session.ending) return "ending";
  const said = BY_ADMISSION[admission];
  if (
    said !== "ended" &&
    said !== "ending" &&
    said !== "stopping" &&
    // A person stopped it: whatever its work was at, and a decision it may
    // still owe, wait for that to be lifted.
    (session.termination ||
      session.execution_revocation ||
      session.agent_deleted ||
      (admission === "paused" && !parked))
  )
    return "stopped";
  if (said) return said;
  if (status === "needs_input")
    return session.awaiting?.includes("permission")
      ? "needs_approval"
      : "needs_input";
  if (admission === "recovery_required")
    return (session.waits_at_save ?? status === "idle") ? "idle" : "needs_look";
  if (status === "failed") return "needs_look";
  if (status !== "idle") return status;
  if (session.last_turn_cut_off) return "cut_off";
  return session.background_work ? "background" : "idle";
}

/** Why it is at `state`, where the word alone does not say. */
export function sessionStateReasonOf(
  state: SessionState,
  session: Partial<Pick<SessionSummary, "closed_unfinished" | "wait_reason">>,
  told: {
    /** Its pull request's merge closed it. */
    readonly merged?: boolean;
    /** What stopped it is that its saved workspace did not open. */
    readonly unopened?: boolean;
  } = {},
): SessionStateReason | null {
  switch (state) {
    case "ended":
      return session.closed_unfinished
        ? "unfinished"
        : told.merged
          ? "pr_merged"
          : null;
    case "needs_look":
      return told.unopened ? "workspace_unopened" : "turn_failed";
    case "queued":
      // Isolation the installation lacks is no slot that comes free, and a
      // worker that fetches history holds one.
      return session.wait_reason &&
        session.wait_reason !== "waiting_for_isolation" &&
        session.wait_reason !== "fetching_history"
        ? "waiting_for_slot"
        : null;
    default:
      return null;
  }
}
