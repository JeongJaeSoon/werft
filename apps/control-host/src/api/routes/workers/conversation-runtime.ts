import {
  CONVERSATION_RUNTIME_ROUTE_PREFIX,
  CONVERSATION_RUNTIME_ROUTES,
  conversationDecisionToolsKnown,
} from "@werft-ai/contracts";
import { followUpToolArgsSchema } from "@werft-ai/contracts/follow-ups";
import { conversationRepositoryReadSchema } from "@werft-ai/contracts/repository-reads";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type ConversationReadTools,
  type ConversationRuntimeToken,
  type ConversationRuntimeTurns,
  type FollowUpTool,
  SessionServiceError,
} from "@werft-ai/platform";
import type { Context } from "hono";
import {
  type ApiEnvironment,
  ApiHttpError,
  type ApiRouter,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";

// The token the front check found, which every route below has.
function caller(context: Context<ApiEnvironment>) {
  const token = context.get("runtimeToken");
  return token === undefined ? {} : { token };
}

function bearerToken(value: string | undefined): string | null {
  const match = value ? /^Bearer ([^\s]+)$/.exec(value) : null;
  return match?.[1] ?? null;
}

const routePaths = new Set(
  Object.keys(CONVERSATION_RUNTIME_ROUTES).map(
    (path) => `/internal${CONVERSATION_RUNTIME_ROUTE_PREFIX}${path}`,
  ),
);

/**
 * The conversation runtime's routes, behind a bearer of its own. The runtime
 * bearer opens its own routes and the ingest listener for spans of the turn
 * it holds, up to 300 s after that turn ends. Under /internal it opens
 * nothing else, and nothing but that bearer opens these: register this
 * before the worker routes, so a runtime's bearer on one of them is refused
 * here and never reaches their credential lookup.
 * `stop` ends a waiting poll when the API shuts down, as does its caller
 * leaving.
 */
export function registerConversationRuntimeRoutes(
  router: ApiRouter,
  deps: {
    turns: ConversationRuntimeTurns;
    readTools: Pick<ConversationReadTools, "call" | "decide">;
    followUps?: Pick<FollowUpTool, "call">;
    runtimeTokenOf: (
      token: string | null,
    ) => Promise<ConversationRuntimeToken | null>;
    /** Whose request lines carry the runtime token's id. */
    logger?: Pick<StructuredLogger, "withContext">;
    stop?: AbortSignal;
  },
) {
  router.use("*", async (context, next) => {
    const token = bearerToken(context.req.header("Authorization"));
    const runtime = await deps.runtimeTokenOf(token);
    const own = routePaths.has(context.req.path.replace(/\/$/, ""));
    if ((runtime !== null) !== own) {
      // A worker's credential on these routes, or the runtime's on any other.
      if (own && token === null) {
        throw new ApiHttpError(401, "UNAUTHORIZED", "A bearer is required");
      }
      throw new ApiHttpError(
        403,
        "FORBIDDEN",
        own
          ? "These routes take the conversation runtime's bearer"
          : "The conversation runtime's bearer opens its own routes only",
      );
    }
    // Each route acts as this token: a lease it took is its own alone.
    if (runtime !== null) context.set("runtimeToken", runtime);
    if (runtime === null || deps.logger === undefined) {
      await next();
      return;
    }
    await deps.logger.withContext({ runtime_token_id: runtime.id }, next);
  });

  router.post(
    `${CONVERSATION_RUNTIME_ROUTE_PREFIX}/next-turn`,
    async (context) => {
      const { request, response } = CONVERSATION_RUNTIME_ROUTES["/next-turn"];
      const body = await parseJsonBody(context, request);
      // A runtime that went down while its poll waited is gone with the
      // connection, and must not be leased the next turn.
      const gone = context.req.raw.signal;
      const turn = await deps.turns.nextTurn({
        runtimeId: body.runtime_id,
        ...caller(context),
        waitMs: body.wait_ms ?? 0,
        ...(body.turns_at_once === undefined
          ? {}
          : { turnsAtOnce: body.turns_at_once }),
        ...(body.first_poll === undefined
          ? {}
          : { firstPoll: body.first_poll }),
        ...(body.takes === undefined ? {} : { takes: body.takes }),
        stop:
          deps.stop === undefined ? gone : AbortSignal.any([deps.stop, gone]),
      });
      // A turn is queued with every tool its requester may use; a runtime
      // gets only those it can parse.
      return jsonWithSchema(context, response, {
        turn:
          turn?.decision_tools === undefined
            ? turn
            : {
                ...turn,
                decision_tools: conversationDecisionToolsKnown(
                  turn.decision_tools,
                  body.known_decision_tools,
                ),
              },
      });
    },
  );

  router.post(
    `${CONVERSATION_RUNTIME_ROUTE_PREFIX}/turn-result`,
    async (context) => {
      const { request, response } = CONVERSATION_RUNTIME_ROUTES["/turn-result"];
      const body = await parseJsonBody(context, request);
      const reported = await deps.turns.turnResult({
        runtimeId: body.runtime_id,
        ...caller(context),
        turnId: body.turn_id,
        leaseId: body.lease_id,
        result: body.result,
      });
      switch (reported) {
        case "recorded":
          return jsonWithSchema(context, response, { recorded: true });
        case "duplicate":
          return jsonWithSchema(context, response, { recorded: false });
        case "unknown_turn":
          throw new ApiHttpError(404, "NOT_FOUND", "No such turn");
        case "not_holder":
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "The turn is not leased to this runtime under this lease",
          );
        case "lease_expired":
          throw new ApiHttpError(
            409,
            "REQUEST_EXPIRED",
            "The lease ended before the report: the turn is closed as failed",
          );
        case "conflict":
          throw new ApiHttpError(
            409,
            "IDEMPOTENCY_CONFLICT",
            "The turn was already reported with another result",
          );
      }
    },
  );

  router.post(
    `${CONVERSATION_RUNTIME_ROUTE_PREFIX}/heartbeat`,
    async (context) => {
      const { request, response } = CONVERSATION_RUNTIME_ROUTES["/heartbeat"];
      const body = await parseJsonBody(context, request);
      // Timed here, as the beat is taken: the body names no time.
      const lost = await deps.turns.beat({
        runtimeId: body.runtime_id,
        ...caller(context),
        leases: body.leases.map((lease) => ({
          turnId: lease.turn_id,
          leaseId: lease.lease_id,
        })),
      });
      return jsonWithSchema(context, response, { lost });
    },
  );

  router.post(
    `${CONVERSATION_RUNTIME_ROUTE_PREFIX}/read-tool`,
    async (context) => {
      const { request, response } = CONVERSATION_RUNTIME_ROUTES["/read-tool"];
      const body = await parseJsonBody(context, request);
      const answered = await deps.readTools.call({
        runtimeId: body.runtime_id,
        ...caller(context),
        turnId: body.turn_id,
        leaseId: body.lease_id,
        // The protocol names a repository read's tool; what its arguments
        // may be is the conversations contract's, read from the same body
        // and refused the same way before anything is served.
        ...("args" in body
          ? await parseJsonBody(context, conversationRepositoryReadSchema)
          : { tool: body.tool }),
      });
      switch (answered.outcome) {
        case "read":
        case "refused":
          return jsonWithSchema(context, response, answered);
        case "unknown_turn":
          throw new ApiHttpError(404, "NOT_FOUND", "No such turn");
        case "not_holder":
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "The turn is not leased to this runtime under this lease",
          );
        case "lease_expired":
          throw new ApiHttpError(
            409,
            "REQUEST_EXPIRED",
            "The turn's lease is over: it reads nothing more",
          );
      }
    },
  );

  router.post(
    `${CONVERSATION_RUNTIME_ROUTE_PREFIX}/decision-tool`,
    async (context) => {
      const { request, response } =
        CONVERSATION_RUNTIME_ROUTES["/decision-tool"];
      const body = await parseJsonBody(context, request);
      const answered = await deps.readTools.decide({
        runtimeId: body.runtime_id,
        ...caller(context),
        turnId: body.turn_id,
        leaseId: body.lease_id,
        decision: body.decision,
      });
      switch (answered.outcome) {
        case "accepted":
        case "refused":
          return jsonWithSchema(context, response, answered);
        case "unknown_turn":
          throw new ApiHttpError(404, "NOT_FOUND", "No such turn");
        case "not_holder":
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "The turn is not leased to this runtime under this lease",
          );
        case "lease_expired":
          throw new ApiHttpError(
            409,
            "REQUEST_EXPIRED",
            "The turn's lease is over: it decides nothing more",
          );
      }
    },
  );

  router.post(
    `${CONVERSATION_RUNTIME_ROUTE_PREFIX}/follow-up-tool`,
    async (context) => {
      const { request, response } =
        CONVERSATION_RUNTIME_ROUTES["/follow-up-tool"];
      // What the arguments may be is the follow-ups contract's, refused as
      // a bad request before anything is judged.
      const body = await parseJsonBody(
        context,
        request.extend({ args: followUpToolArgsSchema }),
      );
      // A control host built without the tool sets none.
      if (deps.followUps === undefined) {
        return jsonWithSchema(context, response, {
          outcome: "refused",
          reason: "tool_not_allowed",
        });
      }
      const answered = await deps.followUps.call({
        runtimeId: body.runtime_id,
        ...caller(context),
        turnId: body.turn_id,
        leaseId: body.lease_id,
        args: body.args,
      });
      switch (answered.outcome) {
        case "set":
        case "cancelled":
        case "none_set":
        case "refused":
          return jsonWithSchema(context, response, answered);
        case "unknown_turn":
          throw new SessionServiceError("NOT_FOUND", "No such turn");
        case "not_holder":
          throw new SessionServiceError(
            "FORBIDDEN",
            "The turn is not leased to this runtime under this lease",
          );
        case "lease_expired":
          throw new SessionServiceError(
            "REQUEST_EXPIRED",
            "The turn's lease is over: it sets nothing more",
          );
      }
    },
  );
}
