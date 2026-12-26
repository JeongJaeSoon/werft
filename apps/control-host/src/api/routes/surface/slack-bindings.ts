import {
  agentIdParamsSchema,
  emergencyStopSlackBindingRequestSchema,
  emergencyStopSlackBindingResponseSchema,
  listSlackBindingsResponseSchema,
  patchSlackBindingRequestSchema,
  putSlackBindingRequestSchema,
  putSlackBindingResponseSchema,
  reenableSlackBindingRequestSchema,
  reenableSlackBindingResponseSchema,
  removeSlackBindingResponseSchema,
  resolveSlackBindingRequestSchema,
  resolveSlackBindingResponseSchema,
  slackBindingParamsSchema,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import type { SurfaceBindingService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requireParams } from "../errors.ts";

export function registerSlackBindingRoutes(
  router: ApiRouter,
  deps: { service: SurfaceBindingService; logger?: StructuredLogger },
) {
  const { service, logger } = deps;

  apiRoute(router, "listSlackBindings", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const page = await service.listSlackBindings(
      context.get("caller"),
      params.id,
    );
    return jsonWithSchema(context, listSlackBindingsResponseSchema, page);
  });

  apiRoute(router, "putSlackBinding", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const body = await parseJsonBody(context, putSlackBindingRequestSchema);
    const set = await service.putSlackBinding(
      context.get("caller"),
      params.id,
      body,
    );
    logger?.info("Slack binding set", {
      agent_id: params.id,
      surface_binding_id: set.slack_binding.id,
      channel_id: set.slack_binding.external_surface_id,
      mode: set.slack_binding.mode,
      home: set.slack_binding.home,
    });
    return jsonWithSchema(context, putSlackBindingResponseSchema, set);
  });

  apiRoute(router, "patchSlackBinding", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const body = await parseJsonBody(context, patchSlackBindingRequestSchema);
    const set = await service.patchSlackBinding(
      context.get("caller"),
      params.id,
      body,
    );
    logger?.info("Slack binding changed", {
      agent_id: params.id,
      surface_binding_id: set.slack_binding.id,
      channel_id: set.slack_binding.external_surface_id,
      mode: set.slack_binding.mode,
      home: set.slack_binding.home,
    });
    return jsonWithSchema(context, putSlackBindingResponseSchema, set);
  });

  apiRoute(router, "emergencyStopSlackBinding", async (context) => {
    const params = requireParams(context, slackBindingParamsSchema);
    const body = await parseJsonBody(
      context,
      emergencyStopSlackBindingRequestSchema,
    );
    const stopped = await service.emergencyStopSlackBinding(
      context.get("caller"),
      params.id,
      params.binding_id,
      body,
    );
    // Ids and counts only: the reason is the receipt's.
    logger?.warn("Slack binding emergency-stopped", {
      agent_id: params.id,
      surface_binding_id: params.binding_id,
      channel_id: stopped.slack_binding.external_surface_id,
      receipt_id: stopped.receipt_id,
      stopped_sessions: stopped.stopped.sessions,
      stopped_turns: stopped.stopped.turns,
      cancelled_posts: stopped.stopped.posts,
    });
    return jsonWithSchema(
      context,
      emergencyStopSlackBindingResponseSchema,
      stopped,
    );
  });

  apiRoute(router, "reenableSlackBinding", async (context) => {
    const params = requireParams(context, slackBindingParamsSchema);
    const body = await parseJsonBody(
      context,
      reenableSlackBindingRequestSchema,
    );
    const reenabled = await service.reenableSlackBinding(
      context.get("caller"),
      params.id,
      params.binding_id,
      body,
    );
    // Ids only: the reason is the receipt's.
    logger?.warn("Slack binding turned on by a channel member", {
      agent_id: params.id,
      surface_binding_id: reenabled.surface_binding_id,
      receipt_id: reenabled.receipt_id,
      replayed: reenabled.receipt_id === null,
    });
    return jsonWithSchema(
      context,
      reenableSlackBindingResponseSchema,
      reenabled,
    );
  });

  apiRoute(router, "removeSlackBinding", async (context) => {
    const params = requireParams(context, slackBindingParamsSchema);
    const removed = await service.removeSlackBinding(
      context.get("caller"),
      params.id,
      params.binding_id,
    );
    logger?.info("Deleted Slack channel taken off the agent's list", {
      agent_id: params.id,
      surface_binding_id: removed.surface_binding_id,
      receipt_id: removed.receipt_id,
      replayed: removed.receipt_id === null,
    });
    return jsonWithSchema(context, removeSlackBindingResponseSchema, removed);
  });

  for (const decision of ["approve", "reject"] as const) {
    apiRoute(router, `${decision}SlackBinding`, async (context) => {
      const params = requireParams(context, slackBindingParamsSchema);
      const body = await parseJsonBody(
        context,
        resolveSlackBindingRequestSchema,
      );
      const resolved =
        decision === "approve"
          ? await service.approveSlackBinding(
              context.get("caller"),
              params.id,
              params.binding_id,
              body,
            )
          : await service.rejectSlackBinding(
              context.get("caller"),
              params.id,
              params.binding_id,
              body,
            );
      logger?.info("Slack binding resolved", {
        agent_id: params.id,
        surface_binding_id: params.binding_id,
        decision,
        replayed: resolved.receipt_id === null,
      });
      return jsonWithSchema(
        context,
        resolveSlackBindingResponseSchema,
        resolved,
      );
    });
  }
}
