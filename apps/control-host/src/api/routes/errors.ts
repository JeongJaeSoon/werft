import {
  idempotencyKeySchema,
  sessionIdParamsSchema,
  TIME_ZONE_HEADER,
} from "@werft-ai/contracts";
import {
  type Caller,
  type PushActor,
  resolvedTimeZone,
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
  refuseRenamed,
  serviceErrorAnswer,
  storageUnavailableError,
} from "../app.ts";

export async function mapped<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw serviceErrorAnswer(error) ?? error;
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

/**
 * The zone the sender's browser says it is in, by the runtime's own name of
 * it. Anything else is as if none was sent: the text goes on to the model.
 */
export function requestTimeZone(context: Context<ApiEnvironment>): {
  timeZone?: string;
} {
  const timeZone = resolvedTimeZone(context.req.header(TIME_ZONE_HEADER) ?? "");
  return timeZone === null ? {} : { timeZone };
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

/** `repeated`: the parameters read as the list of every value they are given. */
export function requireQuery<T extends z.ZodType>(
  context: Context<ApiEnvironment>,
  schema: T,
  repeated: readonly string[] = [],
): z.infer<T> {
  refuseRenamed(context.req.query());
  const query = schema.safeParse({
    ...context.req.query(),
    ...Object.fromEntries(
      repeated.flatMap((name) => {
        const values = context.req.queries(name);
        return values ? [[name, values]] : [];
      }),
    ),
  });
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
    Math.ceil(retryAfterMs / 1000),
  );
}

export function actorOf(context: Context<ApiEnvironment>): PushActor {
  return {
    caller: context.get("caller"),
    principal: context.get("principal"),
    ownerId: context.get("ownerId"),
  };
}
