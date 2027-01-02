/**
 * Where work that needs its asker's own account stands, and what whoever reads
 * the thread or the session is told of each: whom it waits for and how it came
 * out, and never why. First come those said of a turn that asks about several
 * accounts, when they stand apart.
 *
 * `asked`: a question to the person takes an answer. `posted`: the answer is
 * up, or may be (`unconfirmed`). `kept_private`: they chose not to post it.
 * `unshown`, `outsiders`, `not_in_channel`, `not_checked`: it was not to go
 * up. `place_gone`: where it was to go is gone, or theirs to read no more.
 * `post_failed`: Slack did not take it. `disconnected`: their account was.
 * `stopped`: by a person. `halted`: by its budget or its session's rules.
 * `silent`: it ended with nothing to post. `not_started`: it never began.
 */
export const OWN_WORK_SHOWN = {
  asked: "asked",
  working: "working",
  posted: "posted",
  unconfirmed: "posted",
  kept_private: "kept_private",
  post_failed: "post_failed",
  unshown: "unposted",
  outsiders: "unposted",
  not_in_channel: "unposted",
  not_checked: "unposted",
  place_gone: "unposted",
  disconnected: "failed",
  failed: "failed",
  halted: "stopped",
  stopped: "stopped",
  silent: "no_reply",
  not_started: "not_started",
} as const;

/** Where it stands, as its person is told. */
export type OwnWorkStand = keyof typeof OWN_WORK_SHOWN;
/** The same, as anybody else is. */
export type OwnWorkShown = (typeof OWN_WORK_SHOWN)[OwnWorkStand];

export const OWN_WORK_STANDS = Object.keys(OWN_WORK_SHOWN) as OwnWorkStand[];

/**
 * The ends the person is told of by themselves. Not one they chose, one a
 * person stopped, nor a place they left.
 */
export const OWN_WORK_TOLD = [
  "unconfirmed",
  "post_failed",
  "unshown",
  "outsiders",
  "not_in_channel",
  "not_checked",
  "disconnected",
  "failed",
  "halted",
  "silent",
] as const satisfies readonly OwnWorkStand[];
export type OwnWorkTold = (typeof OWN_WORK_TOLD)[number];

/** What is said of one turn's work that stands in several places. */
export const ownWorkShown = (stands: readonly OwnWorkStand[]): OwnWorkShown =>
  OWN_WORK_SHOWN[
    OWN_WORK_STANDS.find((stand) => stands.includes(stand)) ?? "not_started"
  ];

/** Why work its person allowed did not begin: for good, or for now. */
export type OwnWorkNotStarted = "refused" | "failed";
