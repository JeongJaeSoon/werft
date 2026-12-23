import type {
  AttemptId,
  WerftConfig,
  WerftConfigCommand,
  WerftConfigMoment,
  WerftConfigResult,
} from "@werft-ai/contracts";
import { payloadHash } from "../../payload-hash.ts";

/** Same-shape failures in a row after which a repository is not told again. */
export const SAME_SHAPE_FAILURES_TO_STOP = 3;

/** Names the commands of a repository a turn was told about. */
export function environmentHash(
  config: Pick<WerftConfig, "setup" | "start">,
): string {
  return payloadHash({ setup: config.setup, start: config.start });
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
  /** Whether this session was ever told this repository's commands. */
  readonly repositoryHandedOver: boolean;
}

/**
 * The moment this turn starts for one repository, or null when the same
 * worker carries on from its last turn. Judged by state, not by a count: a
 * first turn cut off before it was saved leaves no saved copy, so the next
 * worker's first turn is a session start again. A repository attached on a
 * later day has never been handed over, so it starts even on a resumed
 * session.
 */
export function environmentMoment(
  turn: TurnHandOver,
): WerftConfigMoment | null {
  if (turn.previousTurnAttemptId === turn.attemptId) return null;
  return turn.sessionHasSavedCopy && turn.repositoryHandedOver
    ? "resume"
    : "session_start";
}

/** What came of the commands a repository was told about. */
export interface EnvironmentRun {
  readonly environmentHash: string;
  readonly moment: WerftConfigMoment;
  readonly result: WerftConfigResult;
}

function failureShape(run: EnvironmentRun): string | null {
  return run.result.ran
    ? null
    : JSON.stringify([run.environmentHash, run.moment, run.result.reason]);
}

/**
 * Whether a repository is no longer told its commands: its last
 * SAME_SHAPE_FAILURES_TO_STOP runs, oldest first, all failed in the same
 * shape (commands, moment, reason) and those commands are still the current
 * ones. A run that went through, or an edit, starts the count over. The runs
 * are one repository's; another repository's failures do not count.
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

/** One repository's commands and the moment they are told at. */
export interface RepositoryCommands {
  readonly name: string;
  readonly moment: WerftConfigMoment;
  /**
   * A session start told again on a restored session, because the earlier
   * one is not known to have finished.
   */
  readonly restored?: boolean;
  readonly setup: readonly WerftConfigCommand[];
  readonly start: readonly WerftConfigCommand[];
}

/**
 * Text from a repository file as a JSON string, so it cannot end its line or
 * reorder what is around it.
 */
export function quoted(value: unknown): string {
  return JSON.stringify(value).replace(
    /[\p{Cf}\p{Zl}\p{Zp}\u007f-\u009f]/gu,
    (found) =>
      found
        .split("")
        .map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`)
        .join(""),
  );
}

function dueAt(
  commands: readonly WerftConfigCommand[],
  moment: WerftConfigMoment,
) {
  return commands.filter(
    ({ when }) => when !== "on_request" && when.includes(moment),
  );
}

/** Whether any line runs by itself at this moment, so a result is expected. */
export function hasDueCommands({ setup, start, moment }: RepositoryCommands) {
  return dueAt(setup, moment).length + dueAt(start, moment).length > 0;
}

const MOMENT_INTRO: Record<WerftConfigMoment, string> = {
  session_start:
    "This repository is new to this session and its folder holds freshly fetched code.",
  resume:
    "This session was restored from a saved copy, and nothing that was running before is still running.",
};

function commandList(commands: readonly WerftConfigCommand[]): string {
  return commands.map(({ run }) => `- ${quoted(run)}`).join("\n");
}

function repositoryPart(repository: RepositoryCommands): string | null {
  const { moment, restored } = repository;
  const setup = dueAt(repository.setup, moment);
  const start = dueAt(repository.start, moment);
  const onRequest = [...repository.setup, ...repository.start].filter(
    ({ when }) => when === "on_request",
  );
  const intro = MOMENT_INTRO[restored ? "resume" : moment];
  const parts = [`Repository ${quoted(repository.name)}: ${intro}`];
  if (setup.length > 0) {
    const skip =
      restored || moment === "resume"
        ? ", skipping whatever is already done"
        : "";
    parts.push(
      `Run this repository's setup commands one after another${skip}:\n${commandList(setup)}`,
    );
  }
  if (start.length > 0) {
    parts.push(
      `Start each of these in a background shell of its own (run_in_background), with the command exactly as written, and leave it running:\n${commandList(start)}`,
    );
  }
  if (onRequest.length > 0) {
    parts.push(
      `Run these only when the request asks for them or the task needs them:\n${commandList(onRequest)}`,
    );
  }
  return parts.length === 1 ? null : parts.join("\n");
}

/**
 * The line a turn's input starts with, or null when no repository has
 * anything to say: a repository whose commands are not due at its moment and
 * that has none to run on request is left out. With `attached` it is the
 * answer to attaching a repository, which no request follows.
 */
export function environmentLine(
  repositories: readonly RepositoryCommands[],
  attached = false,
): string | null {
  const parts = repositories.flatMap((repository) => {
    const part = repositoryPart(repository);
    return part === null ? [] : [part];
  });
  if (parts.length === 0) return null;
  return [
    attached
      ? "Before you work in this repository:"
      : "Before the request below:",
    ...parts,
    ...(repositories.length > 1
      ? ["Switch the working tree to a repository before running its commands."]
      : []),
    `Say what happened with each command, then carry on with the ${attached ? "task" : "request"}.`,
  ].join("\n");
}
