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
