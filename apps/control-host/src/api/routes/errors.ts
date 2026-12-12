import {
  githubRefusalStatus,
  idempotencyKeySchema,
  sessionIdParamsSchema,
} from "@werft-ai/contracts";
import { API_ERROR_DEFINITIONS } from "@werft-ai/contracts/errors";
import {
  type Caller,
  InvalidCursorError,
  type PushActor,
  SessionServiceError,
} from "@werft-ai/platform";
import type { Context } from "hono";
import type { z } from "zod";
import {
  type ApiEnvironment,
  ApiHttpError,
  type ApiRouter,
  apiRoute,
  isStorageUnavailable,
  jsonWithSchema,
  parseJsonBody,
  storageUnavailableError,
} from "../app.ts";

// Storage outages need nothing here: the app's error hook answers them.
// A code that is never an HTTP answer (a session event's) answers 500.
export async function mapped<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof SessionServiceError) {
      throw new ApiHttpError(
        error.code === "GITHUB_REFUSED"
          ? githubRefusalStatus(
              (error.details as { reason_code?: unknown } | null)?.reason_code,
            )
          : (API_ERROR_DEFINITIONS[error.code].status ?? 500),
        error.code,
        error.message,
        error.retry !== undefined,
        error.retry?.afterSeconds,
        error.details,
      );
    }
    if (error instanceof InvalidCursorError) {
      throw new ApiHttpError(400, "BAD_REQUEST", "Invalid cursor");
    }
    throw error;
  }
}

/** For the routes that answer a storage outage themselves, outside `mapped`. */
export async function storageMapped<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isStorageUnavailable(error)) throw storageUnavailableError();
    throw error;
  }
}

export function requireIdempotencyKey(
  context: Context<ApiEnvironment>,
): string {
  const key = idempotencyKeySchema.safeParse(
    context.req.header("Idempotency-Key"),
  );
  if (!key.success) {
    throw new ApiHttpError(
      400,
      "BAD_REQUEST",
      "Idempotency-Key header is required",
    );
  }
  return key.data;
}

// A malformed id is indistinguishable from a missing session on purpose.
export function requireParams<T extends z.ZodType>(
  context: Context<ApiEnvironment>,
  schema: T,
): z.infer<T> {
  const params = schema.safeParse(context.req.param());
  if (!params.success) {
    throw new ApiHttpError(404, "NOT_FOUND", "Resource not found");
  }
  return params.data;
}

export function requireQuery<T extends z.ZodType>(
  context: Context<ApiEnvironment>,
  schema: T,
): z.infer<T> {
  const query = schema.safeParse(context.req.query());
  if (!query.success) {
    throw new ApiHttpError(400, "BAD_REQUEST", "Query parameters are invalid");
  }
  return query.data;
}

export function sessionControlRoute<
  Req extends z.ZodType,
  Res extends z.ZodType,
>(
  router: ApiRouter,
  operationId: Parameters<typeof apiRoute>[1],
  requestSchema: Req,
  responseSchema: Res,
  call: (
    caller: Caller,
    sessionId: string,
    input: { idempotencyKey: string; body: z.infer<Req> },
  ) => Promise<z.input<Res>>,
): void {
  apiRoute(router, operationId, async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    const key = requireIdempotencyKey(context);
    const body = await parseJsonBody(context, requestSchema);
    const accepted = await mapped(() =>
      call(context.get("caller"), params.id, { idempotencyKey: key, body }),
    );
    return jsonWithSchema(context, responseSchema, accepted, 202);
  });
}

export function rateLimited(retryAfterMs: number, what: string): ApiHttpError {
  return new ApiHttpError(
    429,
    "RATE_LIMITED",
    `${what}, try again later`,
    true,
    Math.ceil(retryAfterMs / 1000),
  );
}

export function actorOf(context: Context<ApiEnvironment>): PushActor {
  return {
    caller: context.get("caller"),
    principal: context.get("principal"),
    ownerId: context.get("ownerId"),
    verified: context.get("verified"),
  };
}
