import type { AgentErrorType } from "@werft-ai/contracts/agent-error";
import {
  agentTellingOf,
  ERROR_DEFINITIONS,
  type ErrorCategory,
  type ErrorCode,
  isAgentErrorCode,
  retryableOf,
} from "@werft-ai/contracts/errors";

/**
 * The base of the errors the platform means to tell apart: each carries its
 * kind, and its name is its class's, so a log line names the class instead of
 * "Error". A broken promise of the code's own stays a plain Error.
 */
export class AppError extends Error {
  constructor(
    readonly category: ErrorCategory,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = new.target.name;
  }
}

export type OutsideSource =
  | "execution_backend"
  | "git"
  | "github"
  | "http"
  | "key_service"
  | "mcp_server"
  | "model_provider"
  | "object_store"
  | "slack";

export type CodedErrorOptions = ErrorOptions & {
  /** What `retryableOf` reads beside the code. */
  reason?: string | undefined;
  /** Who failed outside this process, and the name they gave it. */
  source?: OutsideSource;
  sourceCode?: string;
};

/**
 * An error the table names. A log line, a trace and a turn carry its code; its
 * kind and whether a retry is worth making are the table's, so no place that
 * makes one says either.
 */
export class CodedError<Code extends ErrorCode = ErrorCode> extends AppError {
  readonly retryable: boolean;
  /** The `type` an agent is given with this code; absent where none is told. */
  declare readonly type?: AgentErrorType;
  declare readonly source?: OutsideSource;
  declare readonly sourceCode?: string;

  constructor(
    readonly code: Code,
    message: string,
    { reason, source, sourceCode, ...options }: CodedErrorOptions = {},
  ) {
    super(ERROR_DEFINITIONS[code].category, message, options);
    this.retryable = retryableOf(code, reason);
    if (isAgentErrorCode(code)) this.type = agentTellingOf(code).type;
    if (source !== undefined) this.source = source;
    if (sourceCode !== undefined) this.sourceCode = sourceCode;
  }
}

/** A call to something outside this process failed or was refused. */
export class OutsideError extends AppError {
  constructor(
    readonly source: OutsideSource,
    message: string,
    options?: ErrorOptions,
  ) {
    super("outside", message, options);
  }
}

/** An operator's command line that does not read; its message ends with the usage. */
export class UsageError extends AppError {
  constructor(message: string) {
    super("invalid_request", message);
  }
}
