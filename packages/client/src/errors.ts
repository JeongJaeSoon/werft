import type { ApiErrorCode } from "@werft-ai/contracts";
import type { ContractMismatch } from "./contract.ts";

export type ClientErrorCode =
  | ApiErrorCode
  | "NETWORK_ERROR"
  | "UNKNOWN"
  | "CLIENT_CONTRACT_MISMATCH";

export interface ApiErrorDetail {
  readonly requestId?: string | null;
  /** The server's `error.retryable`; false when it did not say. */
  readonly retryable?: boolean;
  /** The server's `error.details`, as sent. */
  readonly details?: unknown;
  /** From a `Retry-After` header, in milliseconds. */
  readonly retryAfterMs?: number | undefined;
  /** Set only for CLIENT_CONTRACT_MISMATCH. */
  readonly mismatch?: ContractMismatch | null;
}

/**
 * What every failed call becomes. Callers branch on `code` (the server's
 * `error.code`), never on the HTTP status alone, and show `message` as the
 * server wrote it — a 403 says which scope was missing.
 */
export class ApiError extends Error {
  // Declared only: the constructor sets each, and a bundle then carries no
  // second list of their names.
  declare readonly status: number;
  declare readonly code: ClientErrorCode;
  declare readonly requestId: string | null;
  declare readonly retryable: boolean;
  declare readonly details: unknown;
  declare readonly retryAfterMs: number | undefined;
  declare readonly mismatch: ContractMismatch | null;

  constructor(
    status: number,
    code: ClientErrorCode,
    message: string,
    {
      requestId = null,
      retryable = false,
      details = null,
      retryAfterMs,
      mismatch = null,
    }: ApiErrorDetail = {},
  ) {
    super(message);
    Object.assign(this, {
      name: "ApiError",
      status,
      code,
      requestId,
      retryable,
      details,
      retryAfterMs,
      mismatch,
    });
  }
}

interface ErrorBody {
  error?: {
    code?: unknown;
    message?: unknown;
    request_id?: unknown;
    retryable?: unknown;
    details?: unknown;
  };
}

const text = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

export function retryHints(response: Response, body: unknown) {
  const { retryable, retryAfterMs } = errorFromResponse(response, body);
  return { retryable, retryAfterMs };
}

/** A non-2xx response and its parsed body, as one error shape. */
export function errorFromResponse(response: Response, body: unknown): ApiError {
  const error = (body as ErrorBody | null | undefined)?.error;
  const code = text(error?.code);
  // Only the seconds form of Retry-After is supported, not HTTP dates.
  const header = response.headers.get("retry-after")?.trim();
  const seconds = header ? Number(header) : Number.NaN;
  return new ApiError(
    response.status,
    (code as ApiErrorCode | undefined) ?? "UNKNOWN",
    text(error?.message) ?? response.statusText,
    {
      requestId:
        text(error?.request_id) ?? response.headers.get("x-request-id"),
      retryable: code !== undefined && error?.retryable === true,
      details: error?.details,
      retryAfterMs:
        Number.isFinite(seconds) && seconds >= 0 ? seconds * 1_000 : undefined,
    },
  );
}

export function networkError(cause: unknown): ApiError {
  const error = new ApiError(
    0,
    "NETWORK_ERROR",
    cause instanceof Error ? cause.message : String(cause),
  );
  error.cause = cause;
  return error;
}

/**
 * The data of a successful call, or an ApiError. Every query and mutation
 * goes through this so a screen sees one error shape.
 */
export async function unwrap<T>(
  call: Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<T> {
  let result: Awaited<typeof call>;
  try {
    result = await call;
  } catch (cause) {
    // A strict contract check throws from inside the call.
    throw isApiError(cause) ? cause : networkError(cause);
  }
  const { data, error, response } = result;
  if (response.ok) return data as T;
  throw errorFromResponse(response, error);
}

export function isApiError(error: unknown, code?: string): error is ApiError {
  return (
    error instanceof ApiError && (code === undefined || error.code === code)
  );
}
