import {
  CONVERSATION_RUNTIME_ENROLL_ROUTE,
  CONVERSATION_RUNTIME_ENROLLMENT_REFUSED,
  CONVERSATION_RUNTIME_ROUTE_PREFIX,
  CONVERSATION_RUNTIME_ROUTES,
  type ConversationTurnTake,
  conversationChannelReadSchema,
  conversationDecisionToolsKnown,
  conversationReadKind,
} from "@werft-ai/contracts";
import { conversationRepositoryReadSchema } from "@werft-ai/contracts/repository-reads";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type ClaimTelemetrySource,
  type ConversationReadTools,
  type ConversationRuntimeBearer,
  type ConversationRuntimeTurns,
  SessionServiceError,
} from "@werft-ai/platform";
import type { Context } from "hono";
import { z } from "zod";
import {
  type ApiEnvironment,
  ApiHttpError,
  type ApiRouter,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import {
  type FollowUpToolCall,
  type HandoffToolCall,
  registerFollowUpToolRoute,
  registerHandoffToolRoute,
  registerScheduledWorkToolRoute,
  registerWaitToolRoute,
  type ScheduledWorkToolCall,
  toldAnswer,
  type WaitToolCall,
} from "../../conversation-follow-up-route.ts";
import type { RuntimeEnrollmentService } from "../../conversation-runtime-enrollment.ts";
import type { RuntimeTokenCheck } from "../../kubernetes-enrollment.ts";

// The token the front check found, which every route below has.
function caller(context: Context<ApiEnvironment>) {
  const token = context.get("runtimeToken");
  if (token === undefined) return {};
  // What a lease records of it: not the process it is bound to.
  const { id, seat, origin } = token;
  return { token: { id, seat, origin } };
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
const enrollPath = `/internal${CONVERSATION_RUNTIME_ROUTE_PREFIX}${CONVERSATION_RUNTIME_ENROLL_ROUTE.path}`;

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
    followUpTool?: FollowUpToolCall;
    waitTool?: WaitToolCall;
    scheduledWorkTool?: ScheduledWorkToolCall;
    handoffTools?: HandoffToolCall;
    /** What a session's claim is told of tracing; left out, a turn is told none. */
    telemetry?: Pick<ClaimTelemetrySource, "claim" | "engine">;
    runtimeTokenOf: (
      token: string | null,
    ) => Promise<ConversationRuntimeBearer | null>;
    /**
     * Enrolling and leaving, and telling a token's own process from
     * another. Left out, no runtime enrols here and a token is any
     * process's that holds it.
     */
    enrollment?: {
      service: RuntimeEnrollmentService;
      /** Checks a Pod's service account token; null outside Kubernetes. */
      kubernetes: RuntimeTokenCheck | null;
    };
    /** Whose request lines carry the runtime token's id. */
    logger?: Pick<StructuredLogger, "withContext"> &
      Partial<Pick<StructuredLogger, "warn">>;
    /** Where a refusal's screens are; left out, the way there in words. */
    consoleOrigin?: string | null;
    stop?: AbortSignal;
  },
) {
  const { consoleOrigin = null } = deps;
  router.use("*", async (context, next) => {
    // Enrolment takes no bearer of the runtime's or a worker's: its route
    // judges what it was sent, and the token table is not asked.
    if (context.req.path.replace(/\/$/, "") === enrollPath) {
      await next();
      return;
    }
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

  // The token the request came with, once the process using it is known to
  // be the one it was given to. Another process holds a copy: the token is
  // taken back and the request answered as an unknown bearer's is.
  async function ownProcess(
    context: Context<ApiEnvironment>,
    runtimeId: string,
  ): Promise<ConversationRuntimeBearer | undefined> {
    const token = context.get("runtimeToken");
    if (token === undefined || deps.enrollment === undefined) return token;
    if (await deps.enrollment.service.usedByOwn(token, runtimeId)) {
      return token;
    }
    throw new SessionServiceError(
      "FORBIDDEN",
      "These routes take the conversation runtime's bearer",
    );
  }

  router.post(
    `${CONVERSATION_RUNTIME_ROUTE_PREFIX}/next-turn`,
    async (context) => {
      const { request, response } = CONVERSATION_RUNTIME_ROUTES["/next-turn"];
      const body = await parseJsonBody(context, request);
      const asking = await ownProcess(context, body.runtime_id);
      if (asking !== undefined) {
        await deps.enrollment?.service.used(asking, body.turns_at_once);
      }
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
      if (turn === null) return jsonWithSchema(context, response, { turn });
      const telemetry = body.takes?.includes(
        "telemetry" satisfies ConversationTurnTake,
      )
        ? await deps.telemetry?.claim()
        : undefined;
      const engineTelemetry = body.takes?.includes(
        "engine_telemetry" satisfies ConversationTurnTake,
      )
        ? deps.telemetry?.engine?.()
        : undefined;
      return jsonWithSchema(context, response, {
        turn: {
          ...turn,
          // A turn is queued with every tool its requester may use; a runtime
          // gets only those it can parse.
          ...(turn.decision_tools === undefined
            ? {}
            : {
                decision_tools: conversationDecisionToolsKnown(
                  turn.decision_tools,
                  body.known_decision_tools,
                ),
              }),
          // The ingest listener keeps no content of a conversation's turn, so
          // the runtime is told to send none.
          ...(telemetry?.enabled === true
            ? { telemetry: { ...telemetry, content_mode: "metadata" as const } }
            : {}),
          ...(engineTelemetry === undefined
            ? {}
            : { engine_telemetry: engineTelemetry }),
        },
      });
    },
  );

  router.post(
    `${CONVERSATION_RUNTIME_ROUTE_PREFIX}/turn-result`,
    async (context) => {
      const { request, response } = CONVERSATION_RUNTIME_ROUTES["/turn-result"];
      const body = await parseJsonBody(context, request);
      await ownProcess(context, body.runtime_id);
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
      const beating = await ownProcess(context, body.runtime_id);
      // A runtime running as many turns as it may asks for none: its beats
      // are then the sign that its token is in use.
      if (beating !== undefined) await deps.enrollment?.service.used(beating);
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
      await ownProcess(context, body.runtime_id);
      const answered = await deps.readTools.call({
        runtimeId: body.runtime_id,
        ...caller(context),
        turnId: body.turn_id,
        leaseId: body.lease_id,
        // The protocol names the tool of a repository read or a channel's;
        // what its arguments may be is the conversations contract's, read
        // from the same body and refused the same way before anything is
        // served.
        ...(!("args" in body)
          ? { tool: body.tool }
          : body.tool === "read_thread"
            ? { tool: body.tool, args: body.args }
            : await parseJsonBody(
                context,
                z.union([
                  conversationRepositoryReadSchema,
                  conversationChannelReadSchema,
                ]),
              )),
      });
      switch (answered.outcome) {
        case "read":
        case "refused":
          return jsonWithSchema(
            context,
            response,
            toldAnswer(
              context,
              conversationReadKind(body.tool),
              answered,
              consoleOrigin,
            ),
          );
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
      await ownProcess(context, body.runtime_id);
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
          return jsonWithSchema(
            context,
            response,
            toldAnswer(context, "decision", answered, consoleOrigin),
          );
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

  router.post(`${CONVERSATION_RUNTIME_ROUTE_PREFIX}/leave`, async (context) => {
    const { request, response } = CONVERSATION_RUNTIME_ROUTES["/leave"];
    const body = await parseJsonBody(context, request);
    const leaving = await ownProcess(context, body.runtime_id);
    // Its own token alone: another runtime of the seat, or of any other,
    // keeps its own.
    if (leaving !== undefined) await deps.enrollment?.service.leave(leaving);
    return jsonWithSchema(context, response, { left: true });
  });

  router.post(
    `${CONVERSATION_RUNTIME_ROUTE_PREFIX}${CONVERSATION_RUNTIME_ENROLL_ROUTE.path}`,
    async (context) => {
      const { request, response } = CONVERSATION_RUNTIME_ENROLL_ROUTE;
      const enrollment = deps.enrollment;
      const credential = bearerToken(context.req.header("Authorization"));
      // Here only a Pod's service account token enrols: no bearer at all,
      // a runtime's and a worker's are none. Reaching this listener proves
      // nothing, as a session's worker reaches it too. Refused before the
      // body is read, as every /internal route refuses a call with no bearer.
      if (
        enrollment === undefined ||
        enrollment.kubernetes === null ||
        credential === null
      ) {
        enrollment?.service.refused("credential", null);
        throw enrollmentRefused();
      }
      const body = await parseJsonBody(context, request);
      const verdict = await enrollment.kubernetes(credential);
      if ("unavailable" in verdict) {
        deps.logger?.warn?.("conversation_runtime.signing_keys_unavailable", {
          reason: verdict.unavailable,
        });
        // No verdict: the runtime asks again, as for an API it cannot reach.
        throw new SessionServiceError(
          "NOT_READY",
          "Enrolment cannot be checked now",
          undefined,
          null,
          "signing_keys_unavailable",
        );
      }
      if (!verdict.ok) {
        enrollment.service.refused(verdict.reason, body.seat);
        throw enrollmentRefused();
      }
      return jsonWithSchema(
        context,
        response,
        await enrolled(enrollment.service, {
          proof: {
            kind: "kubernetes",
            seat: verdict.seat,
            podUid: verdict.podUid,
          },
          runtimeId: body.runtime_id,
          seat: body.seat,
        }),
      );
    },
  );

  const runtime = { ownProcess, caller, consoleOrigin };
  registerFollowUpToolRoute(router, deps.followUpTool, runtime);
  registerWaitToolRoute(router, deps.waitTool, runtime);
  registerScheduledWorkToolRoute(router, deps.scheduledWorkTool, runtime);
  registerHandoffToolRoute(router, deps.handoffTools, runtime);
}

/**
 * The enrolment socket's one route. The socket is on a volume only the API
 * and the conversation runtime mount, so reaching it is the credential and
 * the runtime says its own seat. Nothing else is served there: no other
 * runtime route, and nothing an operator may do.
 */
export function registerConversationRuntimeSocketEnrollment(
  router: ApiRouter,
  deps: { service: RuntimeEnrollmentService },
) {
  router.post(
    `${CONVERSATION_RUNTIME_ROUTE_PREFIX}${CONVERSATION_RUNTIME_ENROLL_ROUTE.path}`,
    async (context) => {
      const { request, response } = CONVERSATION_RUNTIME_ENROLL_ROUTE;
      const body = await parseJsonBody(context, request);
      return jsonWithSchema(
        context,
        response,
        await enrolled(deps.service, {
          proof: { kind: "socket" },
          runtimeId: body.runtime_id,
          seat: body.seat,
        }),
      );
    },
  );
}

// Every enrolment judged and refused answers this, whatever the reason: the
// reason is in the log alone.
function enrollmentRefused(): SessionServiceError {
  return new SessionServiceError(
    "UNAUTHORIZED",
    "Enrolment was refused",
    undefined,
    { reason_code: CONVERSATION_RUNTIME_ENROLLMENT_REFUSED },
  );
}

async function enrolled(
  service: RuntimeEnrollmentService,
  input: Parameters<RuntimeEnrollmentService["enroll"]>[0],
) {
  const token = await service.enroll(input);
  if (token === null) throw enrollmentRefused();
  return { token: token.token, token_id: token.tokenId, seat: token.seat };
}
