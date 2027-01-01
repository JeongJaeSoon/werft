import type { Caller } from "@werft-ai/platform";
import type { Context } from "hono";
import type { z } from "zod";
import {
  type ApiEnvironment,
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "./app.ts";
import { type ApiDefinition, schemaOf } from "./definitions/define.ts";
import type { HandWrittenRouteId, OldRouteId, RawIn } from "./old-routes.ts";
import {
  requireIdempotencyKey,
  requireParams,
  requireQuery,
} from "./routes/errors.ts";

type SchemaOf<S> = S extends { component: string; schema: infer T } ? T : S;
type Read<S> = SchemaOf<S> extends z.ZodType ? z.output<SchemaOf<S>> : never;

type Input<D> = {
  context: Context<ApiEnvironment>;
  caller: Caller;
  params: D extends { params: infer S } ? Read<S> : undefined;
  query: D extends { query: infer S } ? Read<S> : undefined;
  body: D extends { bodyAfterAccess: true }
    ? undefined
    : D extends { body: infer S }
      ? Read<S>
      : undefined;
  /** In place of `body`, with `bodyAfterAccess`. */
  readBody: D extends { bodyAfterAccess: true; body: infer S }
    ? () => Promise<Read<S>>
    : undefined;
  key: D extends { method: "get" } | { idempotent: false } ? undefined : string;
};

/** What the handler returns, before the answer's schema reads it. */
type Answer<D> = D extends { success: { schema: infer S } }
  ? SchemaOf<S> extends z.ZodType
    ? z.input<SchemaOf<S>>
    : never
  : undefined;

export type Handlers<A> = {
  [K in Exclude<keyof A, OldRouteId | RawIn<A>>]: (
    input: Input<A[K]>,
  ) => Promise<Answer<A[K]>>;
};

/**
 * Serves the operations of one definition file under /v1. Each request is
 * checked, and each answer built, as its definition says. They are registered
 * in the order of `handlers`: a fixed path goes before the `{id}` it would
 * match.
 */
export function serve<A extends Record<string, ApiDefinition>>(
  router: ApiRouter,
  api: A,
  handlers: Handlers<A>,
): void {
  for (const [id, handler] of Object.entries(handlers)) {
    const definition = api[id] as ApiDefinition;
    const { params, query, body, method, idempotent, success } = definition;
    const answer = handler as (input: unknown) => Promise<unknown>;
    apiRoute(router, id as HandWrittenRouteId, async (context) => {
      const readBody = body && (() => parseJsonBody(context, schemaOf(body)));
      const value = await answer({
        context,
        caller: context.get("caller"),
        params: params && requireParams(context, params),
        query: query && requireQuery(context, schemaOf(query)),
        key:
          method === "get" || idempotent === false
            ? undefined
            : requireIdempotencyKey(context),
        ...(definition.bodyAfterAccess
          ? { readBody }
          : { body: await readBody?.() }),
      });
      return "schema" in success
        ? jsonWithSchema(
            context,
            schemaOf(success.schema),
            value,
            success.status,
          )
        : context.body(null, 204);
    });
  }
}
