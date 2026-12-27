import { OutsideError } from "@werft-ai/platform";

/**
 * `answered`: Slack said no (`ok:false`), so nothing changed on its side.
 * Otherwise the call may or may not have taken effect: Slack was
 * unreachable, timed out or answered something unreadable.
 */
export class SlackApiError extends OutsideError {
  /** Null when no answer came. */
  readonly httpStatus: number | null;
  readonly failure: SlackCallFailure;
  /** Slack's `errors` lines (`pointer: message`); never the rest of the body. */
  readonly details: readonly string[];

  constructor(
    readonly method: string,
    readonly code: string,
    readonly answered: boolean,
    detail: {
      httpStatus?: number;
      failure?: SlackCallFailure;
      details?: readonly string[];
    } = {},
  ) {
    super("slack", `${method}: ${code}`);
    this.name = "SlackApiError";
    this.httpStatus = detail.httpStatus ?? null;
    this.failure = detail.failure ?? "slack_error";
    this.details = detail.details ?? [];
  }
}

/**
 * How a Slack call failed: no answer, a non-JSON answer (`http_status`), an
 * answer that does not parse, or Slack's own `error`.
 */
export type SlackCallFailure =
  | "unreachable"
  | "timeout"
  | "http_status"
  | "unexpected_answer"
  | "slack_error";

/** Used when a 429 carries no readable Retry-After. */
const DEFAULT_RETRY_AFTER_SECONDS = 60;

/** Slack answered 429: no call before `retryAfterSeconds` have passed. */
export class SlackRateLimitedError extends SlackApiError {
  constructor(
    method: string,
    readonly retryAfterSeconds: number,
    /** False when the 429 named no readable wait and a default stands in. */
    readonly retryAfterStated = true,
  ) {
    super(method, "ratelimited", true, { httpStatus: 429 });
    this.name = "SlackRateLimitedError";
  }
}

export function rateLimitedBy(
  method: string,
  response: Response,
): SlackRateLimitedError {
  const seconds = Number(response.headers.get("retry-after"));
  return Number.isSafeInteger(seconds) && seconds > 0
    ? new SlackRateLimitedError(method, seconds)
    : new SlackRateLimitedError(method, DEFAULT_RETRY_AFTER_SECONDS, false);
}
