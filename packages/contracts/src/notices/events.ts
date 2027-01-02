import type { ConversationTurnState } from "../domain/conversation.ts";
import type { SessionState } from "../domain/session-state.ts";
import type { HandoffState } from "../handoffs/handoff-words.ts";
import type { RoutineRunOutcome } from "../routines/routines.ts";
import type { CodeChannelState } from "../surface/slack/slack-code-channels.ts";
import type { WaitState } from "../waits/wait-words.ts";

/**
 * What an event is to who reads of it. `during`: work goes on, which the emoji
 * and the progress message show. `waits_person`: it goes on once somebody
 * acts. `ended`: it is done or not done. `opens`: a thread begins, or goes on
 * elsewhere. `told`: one person pressed, called or asked, and is answered.
 * `changed`: a setting or a place is not what it was.
 */
export type NoticePhase =
  | "during"
  | "waits_person"
  | "ended"
  | "opens"
  | "told"
  | "changed";

/**
 * Each state of what a notice may be about, as its state machine has them. A
 * notice's phase is read here and never said by the notice.
 */
const STATES = {
  session: {
    ended: "ended",
    ending: "during",
    stopping: "during",
    stopped: "waits_person",
    resuming: "during",
    needs_approval: "waits_person",
    needs_input: "waits_person",
    needs_look: "waits_person",
    cut_off: "waits_person",
    background: "during",
    // It takes a person's next words, and does nothing without them.
    idle: "waits_person",
    queued: "during",
    running: "during",
  } satisfies Record<SessionState, NoticePhase>,
  mention: {
    received: "during",
    running: "during",
    decided: "ended",
    no_decision: "ended",
    voided_by_delete: "ended",
  } satisfies Record<ConversationTurnState, NoticePhase>,
  /** One turn of a session, and the work asked for before it has one. */
  turn: {
    queued: "during",
    completed: "ended",
    failed: "ended",
    interrupted: "ended",
    cancelled: "ended",
  },
  request: {
    waiting: "waits_person",
    parked: "waits_person",
    decided: "ended",
    expired: "ended",
    cancelled: "ended",
  },
  wait: {
    waiting: "during",
    waking: "during",
    held: "waits_person",
    ended: "ended",
  } satisfies Record<WaitState, NoticePhase>,
  routine: { paused: "waits_person" },
  run: {
    open: "opens",
    ended: "ended",
    stopped: "ended",
    failed: "ended",
    skipped: "ended",
  } satisfies Record<"open" | RoutineRunOutcome, NoticePhase>,
  reminder: {
    waiting: "waits_person",
    held: "ended",
    missed: "ended",
    cancelled: "ended",
  },
  handoff: {
    opening: "opens",
    working: "opens",
    asking: "waits_person",
    held: "waits_person",
    ended: "ended",
  } satisfies Record<HandoffState, NoticePhase>,
  code_channel: {
    asked: "told",
    open: "opens",
    refused: "told",
    ended: "ended",
    archived: "ended",
    returned: "ended",
  } satisfies Record<CodeChannelState, NoticePhase>,
  /** One save of a session's files, and one restore of them. */
  save: { done: "ended", failed: "ended" },
  /** What is no state machine: somebody did something, or a place changed. */
  person: { called: "told", pressed: "told", asked: "told", waited: "told" },
  thread: { opened: "opens", moved: "opens" },
  place: { changed: "changed" },
} as const satisfies Record<string, Record<string, NoticePhase>>;

type States = typeof STATES;
type Into = {
  [M in keyof States]: readonly [machine: M, state: keyof States[M]];
}[keyof States];

/** Every event Werft tells of, by the state it is the entering of. */
export const NOTICE_EVENTS = {
  // A call, and the turn that answers it.
  "call.refused": { into: ["person", "called"] },
  "call.unpaid": { into: ["person", "called"] },
  "call.unlinked": { into: ["person", "called"] },
  "call.stopped": { into: ["mention", "no_decision"] },
  "call.over_budget": { into: ["mention", "no_decision"] },
  "call.unpriced": { into: ["mention", "no_decision"] },
  "call.late": { into: ["mention", "received"] },
  "call.unidentified": { into: ["person", "called"] },
  "call.unstored": { into: ["person", "called"] },
  "command.help": { into: ["person", "asked"] },
  "command.hide": { into: ["person", "asked"] },
  "command.status": { into: ["person", "asked"] },
  "command.unknown": { into: ["person", "asked"] },
  "call.unanswered": { into: ["mention", "no_decision"] },
  "call.went_without": { into: ["person", "waited"] },
  "bot.talked_long": { into: ["session", "idle"] },

  // A turn of a session, and its answer.
  "turn.failed": { into: ["turn", "failed"] },
  "turn.cut": { into: ["session", "cut_off"] },
  "turn.stalled": { into: ["session", "idle"] },
  "turn.answered": { into: ["turn", "completed"] },
  "turn.unconfirmed": { into: ["turn", "completed"] },
  "turn.withheld": { into: ["turn", "completed"] },
  "turn.unposted": { into: ["turn", "completed"] },
  "turn.stopped": { into: ["turn", "interrupted"] },
  "turn.stop_failed": { into: ["person", "asked"] },
  "start.refused": { into: ["turn", "cancelled"] },
  "start.not_connected": { into: ["turn", "cancelled"] },

  // A session.
  "session.paused": { into: ["session", "stopped"] },
  "session.pause_failed": { into: ["session", "stopped"] },
  "session.over_limit": { into: ["session", "stopped"] },
  "session.limit_asked": { into: ["person", "called"] },
  "session.recovery": { into: ["session", "needs_look"] },
  "session.needs_input": { into: ["session", "needs_input"] },
  "session.input_held": { into: ["session", "needs_input"] },
  "session.input_kept": { into: ["person", "called"] },
  "session.model_removed": { into: ["session", "stopped"] },
  "session.runtime_retired": { into: ["session", "stopped"] },
  "session.worker_outdated": { into: ["session", "stopped"] },
  "session.base_refused": { into: ["session", "stopped"] },
  "session.record_full": { into: ["session", "stopped"] },
  "session.record_near_full": { into: ["place", "changed"] },
  "session.shutdown_held": { into: ["session", "stopped"] },
  "session.seat_lost": { into: ["turn", "interrupted"] },
  "session.settings_kept": { into: ["place", "changed"] },
  "session.commands_stopped": { into: ["turn", "failed"] },
  "session.cleanup": { into: ["session", "idle"] },
  "session.ended": { into: ["session", "ended"] },
  "session.isolation_lowered": { into: ["place", "changed"] },
  "session.signals": { into: ["place", "changed"] },
  "session.restarted": { into: ["place", "changed"] },
  "agent.stopped": { into: ["place", "changed"] },

  // What a session holds.
  "save.failing": { into: ["save", "failed"] },
  "save.dropped": { into: ["session", "stopped"] },
  "save.waits": { into: ["session", "stopped"] },
  "save.shutdown": { into: ["save", "failed"] },
  "save.restored": { into: ["save", "done"] },

  // Requests to a person.
  "request.opened": { into: ["request", "waiting"] },
  "request.parked": { into: ["request", "parked"] },
  // The request ended, and its session waits for a person's words.
  "request.expired": { into: ["session", "stopped"] },
  "request.no_one": { into: ["request", "cancelled"] },
  "request.unused": { into: ["turn", "completed"] },
  "account.asked": { into: ["request", "waiting"] },
  "account.waits": { into: ["turn", "completed"] },
  "account.answer_held": { into: ["request", "waiting"] },
  "account.settled": { into: ["person", "pressed"] },
  "account.post_held": { into: ["turn", "completed"] },
  "account.refused": { into: ["person", "pressed"] },
  "account.stopped": { into: ["turn", "completed"] },
  "account.other": { into: ["person", "waited"] },
  "account.sign_in": { into: ["person", "waited"] },
  "tool.unconnected": { into: ["request", "waiting"] },
  "tool.refused": { into: ["person", "waited"] },
  "tool.off": { into: ["turn", "completed"] },
  "tool.passed": { into: ["person", "waited"] },
  "address.blocked": { into: ["person", "waited"] },
  "address.asked": { into: ["request", "waiting"] },

  // A press, by what comes of it.
  "press.over": { into: ["person", "pressed"] },
  "press.no_right": { into: ["person", "pressed"] },
  "press.already": { into: ["person", "pressed"] },
  "press.later": { into: ["person", "pressed"] },
  "press.done": { into: ["person", "pressed"] },
  "proposal.words_unread": { into: ["person", "pressed"] },
  "emoji.called": { into: ["request", "waiting"] },

  // A thread and where it goes on.
  "thread.moved": { into: ["thread", "moved"] },
  "thread.ended": { into: ["session", "ended"] },
  "thread.on_web": { into: ["thread", "moved"] },
  "thread.hidden": { into: ["person", "called"] },
  "thread.shared": { into: ["person", "waited"] },
  "thread.undelivered": { into: ["session", "idle"] },
  "thread.returns_held": { into: ["turn", "failed"] },
  "thread.returns_unconfirmed": { into: ["turn", "failed"] },
  "thread.returns_given_up": { into: ["turn", "failed"] },
  "call.routed": { into: ["thread", "moved"] },
  "work.proposed": { into: ["thread", "opened"] },
  "work.started": { into: ["thread", "opened"] },
  "handoff.opened": { into: ["handoff", "working"] },

  // Waits, routines and reminders.
  "wait.armed": { into: ["wait", "waiting"] },
  "wait.held": { into: ["wait", "held"] },
  "wait.needs_words": { into: ["wait", "held"] },
  "wait.fixes_stopped": { into: ["wait", "held"] },
  "wait.ended": { into: ["wait", "ended"] },
  "wait.in_dm": { into: ["person", "asked"] },
  "run.opened": { into: ["run", "open"] },
  "run.not_run": { into: ["run", "skipped"] },
  "run.left_undone": { into: ["session", "idle"] },
  "run.places_unread": { into: ["run", "ended"] },
  "run.digest": { into: ["run", "ended"] },
  "routine.paused": { into: ["routine", "paused"] },
  "routine.turned_off": { into: ["place", "changed"] },
  "routine.asked": { into: ["request", "waiting"] },
  "routine.drafts_deleted": { into: ["place", "changed"] },
  "reminder.asked": { into: ["reminder", "waiting"] },
  "reminder.held": { into: ["reminder", "held"] },
  "reminder.missed": { into: ["reminder", "missed"] },
  "reminder.off": { into: ["reminder", "cancelled"] },

  // A channel, a budget and an agent.
  "budget.crossed": { into: ["place", "changed"] },
  "channel.listening": { into: ["place", "changed"] },
  "channel.listening_undone": { into: ["place", "changed"] },
  "channel.reads": { into: ["place", "changed"] },
  "channel.public": { into: ["place", "changed"] },
  "channel.outsiders": { into: ["session", "stopped"] },
  "channel.muted": { into: ["place", "changed"] },
  "memory.moved": { into: ["place", "changed"] },
  "agent.published": { into: ["thread", "opened"] },
  "agent.docker": { into: ["place", "changed"] },

  // A code channel.
  "code_channel.opened": { into: ["code_channel", "open"] },
  "code_channel.moved": { into: ["code_channel", "open"] },
  "code_channel.refused": { into: ["code_channel", "refused"] },
  "code_channel.ended": { into: ["code_channel", "ended"] },
  "code_channel.pull_request": { into: ["turn", "completed"] },
  "code_channel.held": { into: ["turn", "failed"] },
  "code_channel.not_handed": { into: ["turn", "failed"] },
  "code_channel.input_held": { into: ["person", "called"] },
  "code_channel.hidden": { into: ["session", "ended"] },
} as const satisfies Record<string, { into: Into }>;

export type NoticeEvent = keyof typeof NOTICE_EVENTS;

export function noticePhase(event: NoticeEvent): NoticePhase {
  const [machine, state] = NOTICE_EVENTS[event].into;
  return (STATES[machine] as Record<string, NoticePhase>)[state] as NoticePhase;
}
