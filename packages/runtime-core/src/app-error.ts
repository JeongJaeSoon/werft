import type { ErrorCategory } from "@werft-ai/contracts/errors";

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
