import {
  auditRetentionRequestSchema,
  auditRetentionResponseSchema,
  slackGuestRequestSchema,
  slackGuestResponseSchema,
  webFetchPreflightRequestSchema,
  webFetchPreflightResponseSchema,
  workspaceParamsSchema,
} from "@werft-ai/contracts";
import type {
  AuditRetentionStore,
  AuthorizationPolicy,
  SlackGuestSettingStore,
  WebFetchPreflightSettingStore,
} from "@werft-ai/platform";
import {
  ApiHttpError,
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requireParams } from "../errors.ts";

export interface WorkspaceRouteDeps {
  authorization: AuthorizationPolicy;
  retention: AuditRetentionStore;
  slackGuests: SlackGuestSettingStore;
  webFetchPreflight: WebFetchPreflightSettingStore;
}

export function registerWorkspaceRoutes(
  router: ApiRouter,
  deps: WorkspaceRouteDeps,
) {
  apiRoute(router, "setAuditRetention", async (context) => {
    const caller = context.get("caller");
    const principal = context.get("principal");
    const params = requireParams(context, workspaceParamsSchema);
    // Principals carry lowercase ids, and the policy compares strings.
    const workspaceId = params.id.toLowerCase();
    // Asked before the body is read, so a refused caller learns nothing
    // about the request shape and every attempt leaves a decision row.
    const decision = await deps.authorization.authorize({
      subject: caller.subject,
      action: "audit_retention.manage",
      resource: {
        kind: "workspace",
        id: workspaceId,
        owner_scope: workspaceId,
      },
      request_id: caller.requestId,
    });
    if (decision.reason_code === "not_found") {
      throw new ApiHttpError(404, "NOT_FOUND", "Resource not found");
    }
    // The policy already holds this to owners; the principal check keeps
    // the store's ownerUserId a person's.
    if (
      decision.outcome !== "allow" ||
      principal.kind !== "user" ||
      principal.role !== "owner"
    ) {
      throw new ApiHttpError(
        403,
        "FORBIDDEN",
        "Only an owner can change audit retention",
      );
    }
    const body = await parseJsonBody(context, auditRetentionRequestSchema);
    if (
      !(await deps.retention.setAuditRetentionDays({
        workspaceId,
        ownerUserId: principal.id,
        principal: caller,
        days: body.audit_retention_days,
      }))
    ) {
      throw new ApiHttpError(404, "NOT_FOUND", "Resource not found");
    }
    return jsonWithSchema(context, auditRetentionResponseSchema, body);
  });
  apiRoute(router, "setSlackGuest", async (context) => {
    const caller = context.get("caller");
    const principal = context.get("principal");
    const params = requireParams(context, workspaceParamsSchema);
    const workspaceId = params.id.toLowerCase();
    // Asked before the body is read, as for audit retention.
    const decision = await deps.authorization.authorize({
      subject: caller.subject,
      action: "workspace.manage",
      resource: {
        kind: "workspace",
        id: workspaceId,
        owner_scope: workspaceId,
      },
      request_id: caller.requestId,
    });
    if (decision.reason_code === "not_found") {
      throw new ApiHttpError(404, "NOT_FOUND", "Resource not found");
    }
    if (decision.outcome !== "allow" || principal.kind !== "user") {
      throw new ApiHttpError(
        403,
        "FORBIDDEN",
        "Only an owner or admin can change the Slack guest setting",
        false,
        undefined,
        { reason_code: decision.reason_code },
      );
    }
    const body = await parseJsonBody(context, slackGuestRequestSchema);
    if (
      !(await deps.slackGuests.setSlackGuestEnabled({
        workspaceId,
        actorUserId: principal.id,
        enabled: body.slack_guest_enabled,
      }))
    ) {
      throw new ApiHttpError(404, "NOT_FOUND", "Resource not found");
    }
    return jsonWithSchema(context, slackGuestResponseSchema, body);
  });
  apiRoute(router, "setWebFetchPreflight", async (context) => {
    const caller = context.get("caller");
    const principal = context.get("principal");
    const params = requireParams(context, workspaceParamsSchema);
    const workspaceId = params.id.toLowerCase();
    // Asked before the body is read, as for audit retention.
    const decision = await deps.authorization.authorize({
      subject: caller.subject,
      action: "workspace.manage",
      resource: {
        kind: "workspace",
        id: workspaceId,
        owner_scope: workspaceId,
      },
      request_id: caller.requestId,
    });
    if (decision.reason_code === "not_found") {
      throw new ApiHttpError(404, "NOT_FOUND", "Resource not found");
    }
    if (decision.outcome !== "allow" || principal.kind !== "user") {
      throw new ApiHttpError(
        403,
        "FORBIDDEN",
        "Only an owner or admin can change the WebFetch host check",
        false,
        undefined,
        { reason_code: decision.reason_code },
      );
    }
    const body = await parseJsonBody(context, webFetchPreflightRequestSchema);
    const receiptId = await deps.webFetchPreflight.setWebFetchPreflight({
      workspaceId,
      actorUserId: principal.id,
      principal: caller,
      enabled: body.web_fetch_preflight,
    });
    if (receiptId === null) {
      throw new ApiHttpError(404, "NOT_FOUND", "Resource not found");
    }
    return jsonWithSchema(context, webFetchPreflightResponseSchema, {
      web_fetch_preflight: body.web_fetch_preflight,
      receipt_id: receiptId,
    });
  });
}
