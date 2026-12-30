import type {
  RoutineDigestReason,
  RoutineKind,
  RoutineSchedule,
} from "@werft-ai/contracts";
import { NOT_DONE_LINE_STARTS } from "../sessions/index.ts";
import { instantOf, localDateTimeAt } from "./zoned-time.ts";

// What an agent's routines did in the hours its digest covers, put together
// from what is on record: no turn runs and no model is asked.

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const NOON = "12:00";

export type RoutineDigestHours = {
  startsAt: string;
  endsAt: string;
  timeZone: string;
};

export type RoutineDigestWindow = {
  start: Date;
  end: Date;
  /** The day it ends on where it ends, `YYYY-MM-DD`: one digest each. */
  day: string;
};

/**
 * The hours that are over and owe a digest at `now`; null for none. A server
 * that was down as they ended still posts it until noon, or, for hours that
 * end after noon, for three hours; past that the day has none.
 */
export function routineDigestDue(
  hours: RoutineDigestHours,
  handledAt: Date,
  now: Date,
): RoutineDigestWindow | null {
  const { startsAt, endsAt, timeZone } = hours;
  for (const back of [0, 1]) {
    const local = localDateTimeAt(timeZone, now.getTime());
    const at = (day: number, time: string) => {
      const date = new Date(Date.UTC(local.year, local.month - 1, local.day));
      date.setUTCDate(date.getUTCDate() - back + day);
      const [hour, minute] = time.split(":").map(Number) as [number, number];
      return instantOf(timeZone, {
        year: date.getUTCFullYear(),
        month: date.getUTCMonth() + 1,
        day: date.getUTCDate(),
        hour,
        minute,
      });
    };
    const end = at(0, endsAt);
    if (end > now.getTime()) continue;
    const until = endsAt < NOON ? at(0, NOON) : end + 3 * HOUR_MS;
    if (handledAt.getTime() >= end || now.getTime() > until) return null;
    const day = new Date(
      Date.UTC(local.year, local.month - 1, local.day) - back * DAY_MS,
    );
    return {
      start: new Date(at(startsAt < endsAt ? 0 : -1, startsAt)),
      end: new Date(end),
      day: day.toISOString().slice(0, 10),
    };
  }
  return null;
}

/** One run in the hours, as the channel it reports to may read of it. */
export type RoutineDigestRun = {
  runId: string;
  routineId: string;
  name: string;
  kind: RoutineKind;
  schedule: RoutineSchedule;
  scheduledAt: Date;
  state: "open" | "ended" | "skipped" | "failed";
  /** Null on one that ended, or that failed with none kept. */
  reason: RoutineDigestReason | "unchanged" | null;
  /** Why the routine is paused now, when it was not a person who did it. */
  pausedReason: RoutineDigestReason | null;
  startedAt: Date;
  endedAt: Date | null;
  /** The run's thread, or its proposals' post; null when nothing went up. */
  post: { ts: string; threadTs?: string } | null;
  /** The tokens its own turns used; null for a run that called no model. */
  tokens: number | null;
  /** What those cost; null when some of it has no price. */
  costUsd: number | null;
  /** The answer as it went up in the channel; null for none. */
  answer: string | null;
  /** Whether a call of it was refused as nobody could approve it. */
  refused: boolean;
  /** Whether a person already asked the session to go on with it. */
  continued: boolean;
  pullRequests: { number: number; url: string }[];
  proposals: number;
};

/**
 * The work a run says it left undone: the last line of its answer, when that
 * is how such a line begins. Only of a run that was in fact refused a call;
 * the same words at the end of any other answer are just its words.
 */
export function workLeftUndone(run: {
  answer: string | null;
  refused: boolean;
}): string | null {
  if (!run.refused || run.answer === null) return null;
  const last = run.answer.trimEnd().split("\n").at(-1) ?? "";
  const line = last.replace(/[*_`]/g, "").trim();
  for (const start of Object.values(NOT_DONE_LINE_STARTS)) {
    if (line.startsWith(start)) return line.slice(start.length).trim() || null;
  }
  return null;
}

/** An answer's first sentence, its Markdown marks gone; null for an empty one. */
export function firstSentence(answer: string): string | null {
  const line = answer
    .split("\n")
    .map((text) =>
      text
        .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+\.)\s+/, "")
        .replace(/\[([^\]]+)\]\([^)\s]+\)/g, "$1")
        .replace(/(\*\*|__|~~|`)/g, "")
        .trim(),
    )
    .find((text) => /[\p{L}\p{N}]/u.test(text));
  if (line === undefined) return null;
  // A stop ends a sentence only before a space or the end: not in "v1.2".
  const [sentence] = /^.*?(?:[.!?](?=\s|$)|[。！？])/u.exec(line) ?? [line];
  return sentence;
}

export type RoutineDigestRow = {
  routineId: string;
  name: string;
  schedule: RoutineSchedule;
  post: RoutineDigestRun["post"];
  /** How often it ran, and the time that took in all. */
  ran: number;
  minutes: number;
  lastAt: Date;
  /** Null for a routine that called no model. */
  usage: { tokens: number; costUsd: number | null } | null;
} & (
  | {
      state: "check";
      check: "not_done" | "failed" | "skipped" | "stopped";
      /** The work left undone, or why. */
      detail: { work: string } | { reason: RoutineDigestReason };
    }
  | { state: "running" }
  | {
      state: "done";
      answer: string | null;
      pullRequests: RoutineDigestRun["pullRequests"];
      proposals: number;
      /** A look-around that proposed nothing. */
      foundNothing: boolean;
      /** Earlier runs in the hours that failed or were skipped. */
      notRun: number;
    }
);

export type RoutineDigest = {
  routines: number;
  check: (RoutineDigestRow & { state: "check" })[];
  running: (RoutineDigestRow & { state: "running" })[];
  /** Those that made something first. */
  done: (RoutineDigestRow & { state: "done" })[];
  total: { tokens: number; costUsd: number | null; unknown: number };
};

function checkOf(
  runs: readonly RoutineDigestRun[],
  last: RoutineDigestRun,
): Pick<RoutineDigestRow & { state: "check" }, "check" | "detail"> | null {
  for (const run of [...runs].reverse()) {
    const work = run.continued ? null : workLeftUndone(run);
    if (work !== null) return { check: "not_done", detail: { work } };
  }
  if (last.pausedReason !== null) {
    return { check: "stopped", detail: { reason: last.pausedReason } };
  }
  if (last.state !== "failed" && last.state !== "skipped") return null;
  const reason =
    last.reason === null || last.reason === "unchanged"
      ? "failed"
      : last.reason;
  return { check: last.state, detail: { reason } };
}

function rowOf(runs: readonly RoutineDigestRun[], now: Date): RoutineDigestRow {
  const last = runs.at(-1) as RoutineDigestRun;
  const ran = runs.filter((run) => run.state !== "skipped");
  const used = ran.filter((run) => run.tokens !== null);
  const known = used.every((run) => run.costUsd !== null);
  const sum = (of: (run: RoutineDigestRun) => number) =>
    ran.reduce((total, run) => total + of(run), 0);
  const row = {
    routineId: last.routineId,
    name: last.name,
    schedule: last.schedule,
    post: [...runs].reverse().find(({ post }) => post !== null)?.post ?? null,
    ran: ran.length,
    minutes: Math.max(
      ran.length === 0 ? 0 : 1,
      Math.round(
        sum(
          ({ startedAt, endedAt }) =>
            (endedAt ?? now).getTime() - startedAt.getTime(),
        ) / 60_000,
      ),
    ),
    lastAt: last.scheduledAt,
    usage:
      used.length === 0
        ? null
        : {
            tokens: sum((run) => run.tokens ?? 0),
            costUsd: known ? sum((run) => run.costUsd ?? 0) : null,
          },
  };
  const check = checkOf(runs, last);
  if (check !== null) return { ...row, state: "check", ...check };
  if (last.state === "open") return { ...row, state: "running" };
  const proposals = sum((run) => run.proposals);
  return {
    ...row,
    state: "done",
    answer: last.answer,
    pullRequests: ran.flatMap((run) => run.pullRequests),
    proposals,
    foundNothing: last.kind === "look_around" && proposals === 0,
    notRun: runs.filter(
      ({ state }) => state === "failed" || state === "skipped",
    ).length,
  };
}

/**
 * The digest of one channel's runs, one row a routine; null for a day that
 * gets none: nothing ran, one routine ran and finished, or look-arounds alone
 * ran and found nothing.
 */
export function routineDigestOf(
  runs: readonly RoutineDigestRun[],
  now: Date,
): RoutineDigest | null {
  const byRoutine = new Map<string, RoutineDigestRun[]>();
  // One not opened as nothing had changed is no run, and no failure either.
  for (const run of runs
    .filter(({ reason }) => reason !== "unchanged")
    .sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime())) {
    byRoutine.set(run.routineId, [
      ...(byRoutine.get(run.routineId) ?? []),
      run,
    ]);
  }
  const rows = [...byRoutine.values()]
    .map((of) => rowOf(of, now))
    .sort((a, b) => a.lastAt.getTime() - b.lastAt.getTime());
  const of = <S extends RoutineDigestRow["state"]>(state: S) =>
    rows.filter(
      (row): row is RoutineDigestRow & { state: S } => row.state === state,
    );
  const done = of("done");
  if (rows.length === done.length) {
    if (rows.length <= 1 || done.every((row) => row.foundNothing)) return null;
  }
  const made = (row: (typeof done)[number]) =>
    row.pullRequests.length + row.proposals > 0;
  const costs = rows.flatMap(({ usage }) => (usage === null ? [] : [usage]));
  const known = costs.flatMap(({ costUsd }) =>
    costUsd === null ? [] : [costUsd],
  );
  return {
    routines: rows.length,
    check: of("check"),
    running: of("running"),
    done: [...done.filter(made), ...done.filter((row) => !made(row))],
    total: {
      tokens: costs.reduce((total, { tokens }) => total + tokens, 0),
      costUsd:
        known.length === 0
          ? null
          : known.reduce((total, usd) => total + usd, 0),
      unknown: costs.length - known.length,
    },
  };
}
