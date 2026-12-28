import {
  adminTerminateSessionRequestSchema,
  auditReadRequestSchema,
  auditReadResponseSchema,
  auditTargetsQuerySchema,
  auditToolCallsRequestSchema,
  auditToolCallsResponseSchema,
  listAdminSessionsResponseSchema,
  listAuditTargetsResponseSchema,
  recoveryDecisionRequestSchema,
  recoveryDecisionResponseSchema,
  sessionIdParamsSchema,
  sessionShareAccessQuerySchema,
  sessionShareAccessSchema,
  sessionShareSchema,
  setSessionShareRequestSchema,
  setSessionShareResponseSchema,
  terminateSessionResponseSchema,
  turnIdParamsSchema,
} from "@werft-ai/contracts";
import type { SessionService, SessionShareService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import {
  requireIdempotencyKey,
  requireParams,
  requireQuery,
} from "../errors.ts";

export function registerSessionShareRoutes(
  router: ApiRouter,
  shares: SessionShareService,
  sessions: Pick<
    SessionService,
    "auditRead" | "auditReadToolCalls" | "terminateSession" | "decideRecovery"
  >,
) {
  apiRoute(router, "getSessionShare", async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    const share = await shares.getShare(context.get("caller"), params.id);
    return jsonWithSchema(context, sessionShareSchema, share);
  });

  apiRoute(router, "getSessionShareAccess", async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    const query = requireQuery(context, sessionShareAccessQuerySchema);
    const access = await shares.getShareAccess(
      context.get("caller"),
      params.id,
      query,
    );
    return jsonWithSchema(context, sessionShareAccessSchema, access);
  });

  apiRoute(router, "setSessionShare", async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    const body = await parseJsonBody(context, setSessionShareRequestSchema);
    const change = await shares.setShare(
      context.get("caller"),
      params.id,
      body,
    );
    return jsonWithSchema(context, setSessionShareResponseSchema, change);
  });

  apiRoute(router, "auditReadSession", async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    const body = await parseJsonBody(context, auditReadRequestSchema);
    const read = await sessions.auditRead(
      context.get("caller"),
      params.id,
      body,
    );
    return jsonWithSchema(context, auditReadResponseSchema, read);
  });

  apiRoute(router, "auditReadSessionToolCalls", async (context) => {
    const params = requireParams(context, turnIdParamsSchema);
    const body = await parseJsonBody(context, auditToolCallsRequestSchema);
    const read = await sessions.auditReadToolCalls(
      context.get("caller"),
      params.id,
      params.turn_id,
      body,
    );
    return jsonWithSchema(context, auditToolCallsResponseSchema, read);
  });

  apiRoute(router, "listAdminSessions", async (context) => {
    const page = await shares.listForAdmin(context.get("caller"));
    return jsonWithSchema(context, listAdminSessionsResponseSchema, page);
  });

  apiRoute(router, "listAuditTargets", async (context) => {
    const query = requireQuery(context, auditTargetsQuerySchema);
    const page = await shares.listAuditTargets(context.get("caller"), query);
    return jsonWithSchema(context, listAuditTargetsResponseSchema, page);
  });

  apiRoute(router, "adminTerminateSession", async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    const key = requireIdempotencyKey(context);
    const body = await parseJsonBody(
      context,
      adminTerminateSessionRequestSchema,
    );
    const accepted = await sessions.terminateSession(
      context.get("caller"),
      params.id,
      {
        idempotencyKey: key,
        body: { expected_revision: body.expected_revision },
        justification: body.justification,
      },
    );
    return jsonWithSchema(
      context,
      terminateSessionResponseSchema,
      accepted,
      202,
    );
  });
  // The decision's reason doubles as the justification the policy asks for.
  apiRoute(router, "adminDecideSessionRecovery", async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    const key = requireIdempotencyKey(context);
    const body = await parseJsonBody(context, recoveryDecisionRequestSchema);
    const accepted = await sessions.decideRecovery(
      context.get("caller"),
      params.id,
      {
        idempotencyKey: key,
        body,
        justification: body.reason,
      },
    );
    return jsonWithSchema(
      context,
      recoveryDecisionResponseSchema,
      accepted,
      202,
    );
  });
}
