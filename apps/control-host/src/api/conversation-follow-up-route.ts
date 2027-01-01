import {
  CONVERSATION_RUNTIME_ROUTE_PREFIX,
  CONVERSATION_RUNTIME_ROUTES,
  type ConversationRuntimeId,
  type ConversationToolKind,
  type ConversationTurnId,
  type ConversationTurnLeaseId,
  conversationRefusalError,
  scheduledWorkToolArgsSchema,
} from "@werft-ai/contracts";
import {
  type AgentError,
  READS_ERROR_TYPE_HEADER,
  withoutType,
} from "@werft-ai/contracts/agent-error";
import { conversationWaitToolArgsSchema } from "@werft-ai/contracts/conversation-waits";
import { followUpToolArgsSchema } from "@werft-ai/contracts/follow-ups";
import {
  type ConversationHandoffTools,
  type ConversationWaitTool,
  type FollowUpTool,
  type ScheduledWorkTool,
  SessionServiceError,
} from "@werft-ai/platform";
import type { Context } from "hono";
import type { z } from "zod";
import {
  type ApiEnvironment,
  type ApiRouter,
  jsonWithSchema,
  parseJsonBody,
} from "./app.ts";

export type FollowUpToolCall = Pick<FollowUpTool, "call">;
export type WaitToolCall = Pick<ConversationWaitTool, "call">;
export type ScheduledWorkToolCall = Pick<ScheduledWorkTool, "call">;
export type HandoffToolCall = Pick<ConversationHandoffTools, "call">;

type Runtime = {
  /** Refuses a token used by another process than the one it was given to. */
  ownProcess(
    context: Context<ApiEnvironment>,
    runtimeId: string,
  ): Promise<unknown>;
  caller(context: Context<ApiEnvironment>): {
    token?: NonNullable<Parameters<FollowUpTool["call"]>[0]["token"]>;
  };
  /** Where a refusal's screens are; null, the way there in words. */
  consoleOrigin: string | null;
};

// A control host built without a tool sets none with it.
const NO_TOOL = { outcome: "refused", reason: "tool_not_allowed" } as const;

/** A tool's answer as it is sent: a refusal with what the model is told of it. */
export function toldAnswer<Answered extends { outcome: string }>(
  context: Context<ApiEnvironment>,
  kind: ConversationToolKind,
  answered: Answered,
  consoleOrigin: string | null,
): Answered & { error?: AgentError } {
  if (!("reason" in answered) || typeof answered.reason !== "string") {
    return answered;
  }
  const error = conversationRefusalError(
    kind,
    { ...answered, reason: answered.reason },
    { consoleOrigin },
  );
  const reads = context.req.header(READS_ERROR_TYPE_HEADER) !== undefined;
  return { ...answered, error: reads ? error : withoutType(error) };
}

/** The status of a call whose turn is not, or no longer, its caller's. */
function turnRefused(
  outcome: "unknown_turn" | "not_holder" | "lease_expired",
): SessionServiceError {
  switch (outcome) {
    case "unknown_turn":
      return new SessionServiceError("NOT_FOUND", "No such turn");
    case "not_holder":
      return new SessionServiceError(
        "FORBIDDEN",
        "The turn is not leased to this runtime under this lease",
      );
    case "lease_expired":
      return new SessionServiceError(
        "REQUEST_EXPIRED",
        "The turn's lease is over: it sets nothing more",
      );
  }
}

const KIND_OF_ROUTE = {
  "/follow-up-tool": "follow_up",
  "/wait-tool": "wait",
  "/scheduled-work-tool": "scheduled_work",
} as const satisfies Record<string, ConversationToolKind>;
type ToolRoute = keyof typeof KIND_OF_ROUTE;
type ToolCall = {
  runtimeId: ConversationRuntimeId;
  turnId: ConversationTurnId;
  leaseId: ConversationTurnLeaseId;
} & ReturnType<Runtime["caller"]>;

/**
 * One tool's route: what the arguments may be is `args`, refused as a bad
 * request before anything is judged.
 */
function registerToolRoute<Args>(
  router: ApiRouter,
  path: ToolRoute,
  args: z.ZodType<Args>,
  tool:
    | {
        call(
          input: ToolCall & { args: Args; localUntil?: true },
        ): ReturnType<
          (FollowUpToolCall | WaitToolCall | ScheduledWorkToolCall)["call"]
        >;
      }
    | undefined,
  runtime: Runtime,
): void {
  router.post(
    `${CONVERSATION_RUNTIME_ROUTE_PREFIX}${path}`,
    async (context) => {
      const { request, response } = CONVERSATION_RUNTIME_ROUTES[path];
      const body = await parseJsonBody(context, request.extend({ args }));
      await runtime.ownProcess(context, body.runtime_id);
      const told = <Answered extends { outcome: string }>(answer: Answered) =>
        toldAnswer(context, KIND_OF_ROUTE[path], answer, runtime.consoleOrigin);
      if (tool === undefined) {
        return jsonWithSchema(context, response, told(NO_TOOL));
      }
      const answered = await tool.call({
        runtimeId: body.runtime_id,
        ...runtime.caller(context),
        turnId: body.turn_id,
        leaseId: body.lease_id,
        args: body.args,
        ...("local_until" in body && body.local_until && { localUntil: true }),
      });
      switch (answered.outcome) {
        case "unknown_turn":
        case "not_holder":
        case "lease_expired":
          throw turnRefused(answered.outcome);
        default:
          return jsonWithSchema(context, response, told(answered));
      }
    },
  );
}

export const registerFollowUpToolRoute = (
  router: ApiRouter,
  followUps: FollowUpToolCall | undefined,
  runtime: Runtime,
) =>
  registerToolRoute(
    router,
    "/follow-up-tool",
    followUpToolArgsSchema,
    followUps,
    runtime,
  );

/** The tools that hand work on judge their own arguments, for the model to mend. */
export function registerHandoffToolRoute(
  router: ApiRouter,
  handoffs: HandoffToolCall | undefined,
  runtime: Runtime,
): void {
  router.post(
    `${CONVERSATION_RUNTIME_ROUTE_PREFIX}/handoff-tool`,
    async (context) => {
      const { request, response } =
        CONVERSATION_RUNTIME_ROUTES["/handoff-tool"];
      const body = await parseJsonBody(context, request);
      await runtime.ownProcess(context, body.runtime_id);
      const told = <Answered extends { outcome: string }>(answer: Answered) =>
        toldAnswer(context, "handoff", answer, runtime.consoleOrigin);
      if (handoffs === undefined) {
        return jsonWithSchema(context, response, told(NO_TOOL));
      }
      const answered = await handoffs.call({
        runtimeId: body.runtime_id,
        ...runtime.caller(context),
        turnId: body.turn_id,
        leaseId: body.lease_id,
        tool: body.tool,
        args: body.args,
        requestId: context.get("requestId"),
      });
      switch (answered.outcome) {
        case "unknown_turn":
        case "not_holder":
        case "lease_expired":
          throw turnRefused(answered.outcome);
        default:
          return jsonWithSchema(context, response, told(answered));
      }
    },
  );
}

export const registerWaitToolRoute = (
  router: ApiRouter,
  waits: WaitToolCall | undefined,
  runtime: Runtime,
) =>
  registerToolRoute(
    router,
    "/wait-tool",
    conversationWaitToolArgsSchema,
    waits,
    runtime,
  );

export const registerScheduledWorkToolRoute = (
  router: ApiRouter,
  work: ScheduledWorkToolCall | undefined,
  runtime: Runtime,
) =>
  registerToolRoute(
    router,
    "/scheduled-work-tool",
    scheduledWorkToolArgsSchema,
    work,
    runtime,
  );
