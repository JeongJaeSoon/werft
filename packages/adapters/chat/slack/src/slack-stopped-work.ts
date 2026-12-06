import type { SlackNoticeMessage, UserLocale } from "@werft-ai/contracts";
import type { StoppedWork } from "@werft-ai/platform";

/**
 * The line a post gets in the thread of work that is stopped or paused, by
 * why it is: a stop a person asked for says how to go on, a pause says why
 * and where it is lifted. The one place its words are chosen.
 */
export function stoppedWorkNotice(stopped: StoppedWork): SlackNoticeMessage {
  if (stopped.admission === "stopped" || stopped.admission === "stopping") {
    return "workStopped";
  }
  if (stopped.pauseReason === "awaiting_input") {
    return "workPausedAwaitingInput";
  }
  if (stopped.pauseReason === "emergency_stopped") {
    return "workPausedEmergencyStop";
  }
  return "workPaused";
}

/**
 * The language that line is written in: the one the work's release fixes for
 * its answers, else its reader's (the sink reads it), else the deployment's.
 * The one place it is chosen.
 */
export function stoppedWorkLocale(stopped: StoppedWork): {
  locale?: UserLocale;
} {
  return stopped.language === null ? {} : { locale: stopped.language };
}

/**
 * What a post in the thread of stopped or paused work comes to;
 * none is a turn but a `resume` that takes and a `take`. `resume`: the
 * session's resume is asked for whoever called, and one it refuses (no right
 * to control it, nothing to restore) is `tell_alone`. `take`: the work is
 * parked for a person's answer and the call is kept as its turn, run once
 * the answer carries the work on. The one place the branches are.
 */
export type StoppedWorkHandling =
  | "resume"
  | "take"
  | "tell_alone"
  | "tell_thread"
  | "nothing";

export function stoppedWorkHandling(post: {
  admission: StoppedWork["admission"];
  pauseReason: StoppedWork["pauseReason"];
  /** A mention of the agent, or a DM. */
  called: boolean;
  fromBot: boolean;
  emergencyStopHolds: boolean;
}): StoppedWorkHandling {
  // While an emergency stop holds nothing but its own notice is sent and
  // no resume is taken: no line is enqueued, so the thread's is still
  // unsaid once the channel is on again.
  if (post.emergencyStopHolds) return "nothing";
  // Set only while the work is pausing or paused.
  const parked = post.pauseReason === "awaiting_input";
  // A bot reads no line and resumes nothing.
  if (post.fromBot) return parked && post.called ? "take" : "nothing";
  if (!post.called) return "tell_thread";
  if (parked) return "take";
  // Only stopped work comes back by a mention: a pause is lifted where its
  // line says, and work still stopping has nothing to resume yet.
  return post.admission === "stopped" ? "resume" : "tell_alone";
}

/**
 * The thread line's once-key: one line a stop (`episode`) for its kind, so a
 * stop and a pause in one episode each have theirs.
 */
export function stoppedWorkLineKey(
  place: { installationId: string; surfaceRef: string; sessionId: string },
  episode: string,
  kind: "stopped" | "paused",
): string {
  return `${place.installationId}:${place.surfaceRef}:stopped_work:${place.sessionId}:${episode}:${kind}`;
}
