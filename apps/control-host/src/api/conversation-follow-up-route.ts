import {
  CONVERSATION_RUNTIME_ROUTE_PREFIX,
  CONVERSATION_RUNTIME_ROUTES,
} from "@werft-ai/contracts";
import { conversationWaitToolArgsSchema } from "@werft-ai/contracts/conversation-waits";
import { followUpToolArgsSchema } from "@werft-ai/contracts/follow-ups";
import {
  type ConversationHandoffTools,
  type ConversationWaitTool,
  type FollowUpTool,
  SessionServiceError,
} from "@werft-ai/platform";
import type { Context } from "hono";
import {
  type ApiEnvironment,
  type ApiRouter,
  jsonWithSchema,
  parseJsonBody,
} from "./app.ts";

export type FollowUpToolCall = Pick<FollowUpTool, "call">;
export type WaitToolCall = Pick<ConversationWaitTool, "call">;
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
};

// A control host built without a tool sets none with it.
const NO_TOOL = { outcome: "refused", reason: "tool_not_allowed" } as const;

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

export function registerFollowUpToolRoute(
  router: ApiRouter,
  followUps: FollowUpToolCall | undefined,
  runtime: Runtime,
): void {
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
      await runtime.ownProcess(context, body.runtime_id);
      if (followUps === undefined) {
        return jsonWithSchema(context, response, NO_TOOL);
      }
      const answered = await followUps.call({
        runtimeId: body.runtime_id,
        ...runtime.caller(context),
        turnId: body.turn_id,
        leaseId: body.lease_id,
        args: body.args,
      });
      switch (answered.outcome) {
        case "unknown_turn":
        case "not_holder":
        case "lease_expired":
          throw turnRefused(answered.outcome);
        default:
          return jsonWithSchema(context, response, answered);
      }
    },
  );
}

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
      if (handoffs === undefined) {
        return jsonWithSchema(context, response, NO_TOOL);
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
          return jsonWithSchema(context, response, answered);
      }
    },
  );
}

/** As the follow-up tool's, its arguments the conversation waits contract's. */
export function registerWaitToolRoute(
  router: ApiRouter,
  waits: WaitToolCall | undefined,
  runtime: Runtime,
): void {
  router.post(
    `${CONVERSATION_RUNTIME_ROUTE_PREFIX}/wait-tool`,
    async (context) => {
      const { request, response } = CONVERSATION_RUNTIME_ROUTES["/wait-tool"];
      const body = await parseJsonBody(
        context,
        request.extend({ args: conversationWaitToolArgsSchema }),
      );
      await runtime.ownProcess(context, body.runtime_id);
      if (waits === undefined) {
        return jsonWithSchema(context, response, NO_TOOL);
      }
      const answered = await waits.call({
        runtimeId: body.runtime_id,
        ...runtime.caller(context),
        turnId: body.turn_id,
        leaseId: body.lease_id,
        args: body.args,
      });
      switch (answered.outcome) {
        case "unknown_turn":
        case "not_holder":
        case "lease_expired":
          throw turnRefused(answered.outcome);
        default:
          return jsonWithSchema(context, response, answered);
      }
    },
  );
}
