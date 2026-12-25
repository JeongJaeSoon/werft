/**
 * Numeric settings read from the environment, one rule for every process.
 * Unset takes the caller's default, or is refused as required
 * when there is none. Set, it must parse — blank included, since a blank is
 * a value someone meant to fill in — and a wrong value is refused, never
 * quietly replaced by the default. The message names the setting and the
 * range, never the value: it ends up in logs, and a value set in the wrong
 * variable may be a secret.
 */
export type SettingsEnvironment = Readonly<Record<string, string | undefined>>;

export function integerSetting(
  environment: SettingsEnvironment,
  name: string,
  rule: { min: number; max?: number; default?: number },
): number {
  const raw = setting(environment, name, rule.default);
  const value = Number(raw);
  if (
    raw.trim() === "" ||
    !Number.isSafeInteger(value) ||
    value < rule.min ||
    (rule.max !== undefined && value > rule.max)
  ) {
    throw invalid(name, integerExpectation(rule.min, rule.max));
  }
  return value;
}

export function positiveNumberSetting(
  environment: SettingsEnvironment,
  name: string,
  rule: { max?: number; default?: number } = {},
): number {
  const raw = setting(environment, name, rule.default);
  const value = Number(raw);
  if (
    raw.trim() === "" ||
    !Number.isFinite(value) ||
    value <= 0 ||
    (rule.max !== undefined && value > rule.max)
  ) {
    const expectation =
      rule.max === undefined
        ? "a positive number"
        : `a positive number up to ${rule.max}`;
    throw invalid(name, expectation);
  }
  return value;
}

/**
 * Loop timers, waits, the worker lease and batch sizes that are code values
 * now, and what the API and the conversation runtime no longer read: the turn
 * dispatch switch and the shared runtime bearers. Several hold only in relation to one another, which tests check; an
 * installation that still sets one is told it is ignored and runs on.
 */
export const REMOVED_TIMER_SETTINGS = [
  "CONVERSATION_RUNTIME_TOKEN",
  "CONVERSATION_RUNTIME_TOKEN_PREVIOUS",
  "CONVERSATION_TURN_DISPATCH",
  "EXECUTION_DOCKER_REQUEST_TIMEOUT_SEC",
  "EXECUTION_DOCKER_STOP_TIMEOUT_SEC",
  "HEARTBEAT_TTL_SEC",
  "RECONCILER_BATCH_SIZE",
  "RECONCILER_HEALTH_STALE_SEC",
  "RECONCILER_INTERVAL_SEC",
  "RECONCILER_MAX_CONSECUTIVE_FAILURES",
  "RECONCILER_PASS_TIMEOUT_SEC",
  "SCHEDULER_HEALTH_STALE_SEC",
  "SCHEDULER_INTERVAL_SEC",
  "SCHEDULER_MAX_CONSECUTIVE_FAILURES",
  "SCHEDULER_PASS_TIMEOUT_SEC",
  "SLACK_ROLE_BATCH_SIZE",
  "SLACK_ROLE_HEALTH_STALE_SEC",
  "SLACK_ROLE_INTERVAL_SEC",
  "SLACK_ROLE_LEASE_SEC",
  "SLACK_ROLE_MAX_CONSECUTIVE_FAILURES",
  "SLACK_ROLE_PASS_TIMEOUT_SEC",
  "TRACE_FENCED_GRACE_SEC",
  "WORKER_ANSWER_POLL_SEC",
  "WORKER_ATTACH_FETCH_MAX_MB",
  "WORKER_ATTACH_FETCH_TIMEOUT_SEC",
  "WORKER_CLAIM_TIMEOUT_SEC",
  "WORKER_DRAIN_TIMEOUT_SEC",
  "WORKER_HEARTBEAT_INTERVAL_SEC",
  "WORKER_LEASE_SAFETY_MARGIN_SEC",
  "WORKER_NEXT_INPUT_RETRY_SEC",
  "WORKER_NEXT_INPUT_WAIT_SEC",
  "WORKER_REQUEST_TIMEOUT_SEC",
  "WORKER_STARTUP_TIMEOUT_SEC",
] as const;

/** One line naming the removed settings still set, never their values. */
export function removedTimerSettingsWarning(
  environment: SettingsEnvironment,
): string | undefined {
  const set = REMOVED_TIMER_SETTINGS.filter((name) => environment[name]);
  return set.length === 0
    ? undefined
    : `Ignored removed settings: ${set.join(", ")}`;
}

/** Every problem at once, so an operator fixes the file in one pass. */
export function settingProblems(): {
  problems: string[];
  read<T>(parse: () => T): T | undefined;
} {
  const problems: string[] = [];
  return {
    problems,
    read(parse) {
      try {
        return parse();
      } catch (error) {
        problems.push(error instanceof Error ? error.message : String(error));
        return undefined;
      }
    },
  };
}

function setting(
  environment: SettingsEnvironment,
  name: string,
  fallback: number | undefined,
): string {
  const raw = environment[name];
  if (raw !== undefined) return raw;
  if (fallback === undefined) throw new Error(`${name} is required`);
  return String(fallback);
}

function integerExpectation(min: number, max: number | undefined): string {
  if (max !== undefined) return `an integer from ${min} to ${max}`;
  if (min === 0) return "a non-negative integer";
  if (min === 1) return "a positive integer";
  return `an integer of at least ${min}`;
}

function invalid(name: string, expectation: string): Error {
  return new Error(`${name} must be ${expectation}`);
}
