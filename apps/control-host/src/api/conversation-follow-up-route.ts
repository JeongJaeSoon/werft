import {
  CONVERSATION_RUNTIME_ROUTE_PREFIX,
  CONVERSATION_RUNTIME_ROUTES,
} from "@werft-ai/contracts";
import { followUpToolArgsSchema } from "@werft-ai/contracts/follow-ups";
import { type FollowUpTool, SessionServiceError } from "@werft-ai/platform";
import type { Context } from "hono";
import {
  type ApiEnvironment,
  type ApiRouter,
  jsonWithSchema,
  parseJsonBody,
} from "./app.ts";

export type FollowUpToolCall = Pick<FollowUpTool, "call">;

export function registerFollowUpToolRoute(
  router: ApiRouter,
  followUps: FollowUpToolCall | undefined,
  runtime: {
    /** Refuses a token used by another process than the one it was given to. */
    ownProcess(
      context: Context<ApiEnvironment>,
      runtimeId: string,
    ): Promise<unknown>;
    caller(context: Context<ApiEnvironment>): {
      token?: NonNullable<Parameters<FollowUpTool["call"]>[0]["token"]>;
    };
  },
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
      // A control host built without the tool sets none.
      if (followUps === undefined) {
        return jsonWithSchema(context, response, {
          outcome: "refused",
          reason: "tool_not_allowed",
        });
      }
      const answered = await followUps.call({
        runtimeId: body.runtime_id,
        ...runtime.caller(context),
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
