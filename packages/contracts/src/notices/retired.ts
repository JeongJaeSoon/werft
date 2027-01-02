import type { Emptied, SlackNoticeSign, Until } from "./line.ts";

type Retired = {
  kind: "turn" | "going" | "own" | "log";
  sign: SlackNoticeSign;
  until?: Until;
  emptied: Emptied;
};

/**
 * Names nothing is posted under any more. A post of one may still be up, put
 * there by an earlier version, and comes down or is marked by these. They hold
 * no words: nothing may say them again.
 */
export const RETIRED_LINES = {
  cutTurnRetrying: {
    kind: "going",
    sign: "waiting",
    until: "retry_goes_on",
    emptied: "gone",
  },
  toolCallLimit: {
    kind: "turn",
    sign: "stopped",
    until: "work_goes_on",
    emptied: "turnStopped",
  },
  noCapacity: { kind: "log", sign: "not_done", emptied: "notStarted" },
  noCapacityPaused: {
    kind: "turn",
    sign: "stopped",
    until: "session_goes_on",
    emptied: "stopped",
  },
  budgetAccountUserAndUnknownPrice: {
    kind: "own",
    sign: "not_done",
    emptied: "gone",
  },
  budgetAccountTeamAndUnknownPrice: {
    kind: "log",
    sign: "not_done",
    emptied: "notDone",
  },
  credentialUnbound: { kind: "own", sign: "not_done", emptied: "gone" },
  taskClosingWait: {
    kind: "going",
    sign: "waiting",
    until: "wrapped_up",
    emptied: "gone",
  },
  routeStandalone: { kind: "log", sign: "note", emptied: "gone" },
  mentionRetrying: {
    kind: "going",
    sign: "waiting",
    until: "mention_over",
    emptied: "gone",
  },
  mentionWaiting: {
    kind: "going",
    sign: "waiting",
    until: "mention_over",
    emptied: "gone",
  },
  "request.push": {
    kind: "turn",
    sign: "your_turn",
    until: "request_settled",
    emptied: "gone",
  },
  "request.on_web": {
    kind: "turn",
    sign: "your_turn",
    until: "request_settled",
    emptied: "gone",
  },
  routineSkipsContinue: {
    kind: "log",
    sign: "not_done",
    emptied: "runSkipped",
  },
  routinePausedRunTokenMax: {
    kind: "turn",
    sign: "stopped",
    until: "routine_on",
    emptied: "routineStopped",
  },
  routineRunInterrupted: {
    kind: "turn",
    sign: "stopped",
    until: "work_goes_on",
    emptied: "runStopped",
  },
  routineRunTokenMax: {
    kind: "turn",
    sign: "stopped",
    until: "work_goes_on",
    emptied: "runStopped",
  },
  "schedule.resume_asked": {
    kind: "turn",
    sign: "your_turn",
    until: "routine_on",
    emptied: "gone",
  },
  "account.changed": { kind: "own", sign: "not_done", emptied: "gone" },
  followUpStopped: { kind: "own", sign: "done", emptied: "gone" },
  "wait.resumed": { kind: "log", sign: "note", emptied: "gone" },
  "wait.turned_off": { kind: "own", sign: "done", emptied: "gone" },
  "restart.put_back": { kind: "own", sign: "done", emptied: "gone" },
  codeChannelNotPermitted: { kind: "own", sign: "not_done", emptied: "gone" },
  "save.under_way": {
    kind: "going",
    sign: "waiting",
    until: "start_over",
    emptied: "gone",
  },
  "everyone.confirmationAwaited": {
    kind: "going",
    sign: "waiting",
    until: "account_asked_over",
    emptied: "gone",
  },
  "everyone.confirmationStopped": {
    kind: "log",
    sign: "stopped",
    emptied: "stopped",
  },
  "everyone.finishedUnposted": { kind: "log", sign: "done", emptied: "done" },
} as const satisfies Readonly<Record<string, Retired>>;
