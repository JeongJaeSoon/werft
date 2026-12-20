import {
  type AttemptId,
  DEFAULT_ENVIRONMENT_SLOTS,
  type Environment,
  type EnvironmentCommandKind,
  type EnvironmentMoment,
  type EnvironmentResult,
  type EnvironmentSlots,
} from "@werft-ai/contracts";
import { payloadHash } from "../payload-hash.ts";

/** Same-shape failures in a row after which a session is not told again. */
export const SAME_SHAPE_FAILURES_TO_STOP = 3;

/** Whether `kind` runs at `moment`: the admin's choice, else the default. */
export function environmentSlot(
  environment: Environment,
  kind: EnvironmentCommandKind,
  moment: EnvironmentMoment,
): boolean {
  return (
    environment.slots?.[kind]?.[moment] ??
    DEFAULT_ENVIRONMENT_SLOTS[kind][moment]
  );
}

function resolvedSlots(environment: Environment): EnvironmentSlots {
  return {
    prepare: {
      first_start: environmentSlot(environment, "prepare", "first_start"),
      revival: environmentSlot(environment, "prepare", "revival"),
    },
    launch: {
      first_start: environmentSlot(environment, "launch", "first_start"),
      revival: environmentSlot(environment, "launch", "revival"),
    },
  };
}

/**
 * Names the environment a turn was told about. A slot left unset hashes as
 * its default, so setting it to that default is not an edit.
 */
export function environmentHash(environment: Environment): string {
  return payloadHash({
    prepare: environment.prepare,
    launch: environment.launch,
    slots: resolvedSlots(environment),
  });
}

/** What the turn hand-over knows about the worker taking the turn. */
export interface TurnHandOver {
  readonly attemptId: AttemptId;
  /**
   * The attempt that received the latest earlier turn of this session, or
   * null when no earlier turn was handed to any attempt.
   */
  readonly previousTurnAttemptId: AttemptId | null;
  readonly sessionHasSavedCopy: boolean;
}

/**
 * The moment this turn starts, or null when the same worker carries on from
 * its last turn. Judged by state, not by a count: a first turn cut off before
 * it was saved leaves no saved copy, so the next worker's first turn is a
 * first start again.
 */
export function environmentMoment(
  turn: TurnHandOver,
): EnvironmentMoment | null {
  if (turn.previousTurnAttemptId === turn.attemptId) return null;
  return turn.sessionHasSavedCopy ? "revival" : "first_start";
}

/** What came of the environment a turn was told about. */
export interface EnvironmentRun {
  readonly environmentHash: string;
  readonly moment: EnvironmentMoment;
  readonly result: EnvironmentResult;
}

function failureShape(run: EnvironmentRun): string | null {
  return run.result.ran
    ? null
    : JSON.stringify([run.environmentHash, run.moment, run.result.reason]);
}

/**
 * Whether the session is no longer told its environment: its last
 * SAME_SHAPE_FAILURES_TO_STOP runs, oldest first, all failed in the same
 * shape (environment, moment, reason) and that environment is still the
 * current one. A run that went through, or an edit, starts the count over.
 */
export function environmentStopped(
  runs: readonly EnvironmentRun[],
  currentHash: string,
): boolean {
  const last = runs.slice(-SAME_SHAPE_FAILURES_TO_STOP);
  if (last.length < SAME_SHAPE_FAILURES_TO_STOP) return false;
  const shape = failureShape(last[0] as EnvironmentRun);
  return (
    shape !== null &&
    last.every((run) => failureShape(run) === shape) &&
    last[0]?.environmentHash === currentHash
  );
}

function commandList(commands: readonly string[]): string {
  return commands.map((command) => `- ${command}`).join("\n");
}

/**
 * The line a turn's input starts with at `moment`, or null when no bundle
 * runs: an empty bundle says nothing even if its slot is on.
 */
export function environmentLine(
  environment: Environment,
  moment: EnvironmentMoment,
): string | null {
  const prepare = environmentSlot(environment, "prepare", moment)
    ? environment.prepare
    : [];
  const launch = environmentSlot(environment, "launch", moment)
    ? environment.launch
    : [];
  if (prepare.length === 0 && launch.length === 0) return null;
  const parts =
    moment === "first_start"
      ? [
          "This is a new session and the folder holds freshly fetched code. Before the request below:",
        ]
      : [
          "This session was restored from a saved copy, and nothing that was running before is still running.",
        ];
  if (prepare.length > 0) {
    const skip =
      moment === "revival" ? ", skipping whatever is already done" : "";
    parts.push(
      `Run this repository's setup commands one after another${skip}:\n${commandList(prepare)}`,
    );
  }
  if (launch.length > 0) {
    parts.push(
      `Start these in the background and leave them running:\n${commandList(launch)}`,
    );
  }
  parts.push(
    "Say what happened with each command, then carry on with the request.",
  );
  return parts.join("\n");
}

/** A line to put before a turn's input, and what to record about it. */
export interface EnvironmentAttachment {
  readonly moment: EnvironmentMoment;
  readonly environmentHash: string;
  readonly line: string;
}

/**
 * What a turn is told about its environment, or null for nothing: the agent
 * has no shell tool, the same worker carries on, the session was stopped, or
 * no bundle runs at this moment.
 */
export function environmentAttachment(input: {
  readonly environment: Environment;
  readonly shellEnabled: boolean;
  readonly turn: TurnHandOver;
  readonly runs: readonly EnvironmentRun[];
}): EnvironmentAttachment | null {
  if (!input.shellEnabled) return null;
  const moment = environmentMoment(input.turn);
  if (moment === null) return null;
  const hash = environmentHash(input.environment);
  if (environmentStopped(input.runs, hash)) return null;
  const line = environmentLine(input.environment, moment);
  return line === null ? null : { moment, environmentHash: hash, line };
}
