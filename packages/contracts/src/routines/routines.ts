import type { z } from "zod";

// A routine runs an agent's task on a schedule, in a time zone; each time it
// runs is one run. Types only: a value here would ride in every contracts
// bundle before anything reads it.

/** An IANA time zone name the runtime knows, such as `Asia/Seoul`. */
export type RoutineTimeZone = string & z.$brand<"RoutineTimeZone">;
/** A calendar date in the routine's time zone: `YYYY-MM-DD`. */
export type RoutineLocalDate = string & z.$brand<"RoutineLocalDate">;
/** A wall-clock time in the routine's time zone: `HH:MM`, 24-hour. */
export type RoutineLocalTime = string & z.$brand<"RoutineLocalTime">;

/**
 * `task`: each run does the routine's instructions. `look_around`: each run
 * only reads the places it watches and proposes work there.
 */
export type RoutineKind = "task" | "look_around";

/** 0 is Sunday, 6 is Saturday. */
export type RoutineWeekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/**
 * Why a scheduled time did not run through, a run that opened and then
 * failed included. `previous_run_open`: the run before it is still open.
 * `server_down`: the server was down when it came, or too late to run it.
 * `failed`: the run failed, while opening or after it opened, for no reason
 * named here. The rest are found before a run opens, or fail one opened
 * since: `agent_stopped`, the agent is paused, archived or stopped in an
 * emergency; `no_agent_admin`, no one administers the agent to answer what
 * the run asks; `place_unreachable`, its channel's binding is gone or the bot
 * is out of the channel; `thread_work_stopped`, the work in its thread waits
 * on a person or is stopped; `budget_refused`, the agent's budget takes
 * no more work, or a budget, its account's or a limit of
 * the run's session, refused the run's model call; `budget_zero`, no owner
 * has given the agent a budget, so nothing of it runs; `provider_refused`, the
 * agent's model connection stands refused by its provider, its key or its
 * model, until an owner puts it right;
 * `membership_unconfirmed`, Slack did not say who is in the code channel its
 * thread's work moved to, asked again at its next time, or, on runs an earlier
 * release recorded, whether the routine's maker was in its private channel;
 * `guest_instructions` and `writer_unconfirmed`, whoever last wrote
 * its instructions is a guest, or could not be told to be a member: none runs
 * until a member reads and saves them.
 *
 * `channel_shared`, another organization shares its channel or is invited to,
 * where no look-around runs, and no other routine while calling agents there
 * is turned off; `sharing_unconfirmed`, Slack would not say whether one does,
 * asked again at its next time.
 *
 * `channel_guests`, only of a routine that updates a repository's packages:
 * its channel has a guest or someone of another organization, or whether it
 * does could not be told. It runs again at the next time there is none.
 *
 * `unchanged`: no place a look-around routine watches changed since its last
 * run that went through, or a routine that updates a repository's packages had
 * none to update. `source_unreadable`: a place a look-around routine watches is
 * no longer one the agent may read, or what a repository's packages are could
 * not be told, as while its agent has the repository off. Only a look-around routine's runs have `awaited_input`:
 * its run asked a person something, which a run that only reads may not, and
 * was closed.
 */
export type RoutineSkipReason =
  | "previous_run_open"
  | "server_down"
  | "failed"
  | "agent_stopped"
  | "no_agent_admin"
  | "place_unreachable"
  | "thread_work_stopped"
  | "budget_refused"
  | "budget_zero"
  | "provider_refused"
  | "membership_unconfirmed"
  | "guest_instructions"
  | "writer_unconfirmed"
  | "channel_shared"
  | "sharing_unconfirmed"
  | "channel_guests"
  | "unchanged"
  | "source_unreadable"
  | "awaited_input";

/**
 * Why a run did not run through: a stored reason, or `source_deleted`, a run
 * closed because a message it rests on was deleted.
 */
export type RoutineRunReason = RoutineSkipReason | "source_deleted";

/**
 * The same as its record is read, or as a run asked for now is refused:
 * `no_sources` is a look-around with no place to look at chosen yet.
 */
export type RoutineRunReadReason = RoutineRunReason | "no_sources";

/** Why a routine's instructions wait for a member to save them. */
export type RoutineHold = Extract<
  RoutineSkipReason,
  "guest_instructions" | "writer_unconfirmed"
>;

/**
 * How a run whose line is up came out, as that line says it once the run is
 * over.
 */
export type RoutineRunOutcome = "ended" | "stopped" | "failed" | "skipped";

/**
 * What a press on a run's [Pause] came to: the routine paused, or why not
 * (the run is over, it was paused or deleted already, the presser may not
 * pause it or, away from its channel, is not linked, or it cannot pause now).
 * `over`: no routine of this agent's is there, which of the two never told.
 */
export type RoutinePauseResult =
  | "run_over"
  | "paused"
  | "already_paused"
  | "deleted"
  | "over"
  | "unlinked"
  | "refused"
  | "unavailable";

/** What came of [Stop] on a look back someone else asked for. */
export type LookBackStopResult =
  | "stopped"
  /** Stopped, and its thread could not be told. */
  | "stopped_untold"
  // It is over, or the presser may not: never told apart.
  | "refused"
  | "unlinked"
  | "unavailable";

/**
 * What a press on a paused routine's [Turn back on] came to: the routine on
 * again, or why not (on or deleted already, the presser has no Werft account
 * linked or an inactive one, may not resume it, or it cannot now).
 */
export type RoutineResumeResult =
  | "resumed"
  /** On again, and its runs post nothing in its channel. */
  | "resumed_unposted"
  | "already_on"
  | "deleted"
  /** As of `RoutinePauseResult`. */
  | "over"
  | "unlinked"
  | "inactive"
  | "refused"
  | "unavailable";

/**
 * When a routine runs, read in its time zone. `monthly` on a day a month
 * lacks runs on that month's last day. `every_hours` counts elapsed hours from
 * its first run, so its wall-clock time moves when the zone's offset does.
 */
export type RoutineSchedule =
  | { kind: "once"; date: RoutineLocalDate; time: RoutineLocalTime }
  | { kind: "daily"; time: RoutineLocalTime }
  | { kind: "weekdays"; time: RoutineLocalTime }
  | {
      kind: "weekly";
      days: readonly RoutineWeekday[];
      time: RoutineLocalTime;
    }
  | { kind: "monthly"; day: number; time: RoutineLocalTime }
  | {
      kind: "every_hours";
      hours: number;
      date: RoutineLocalDate;
      time: RoutineLocalTime;
    };
