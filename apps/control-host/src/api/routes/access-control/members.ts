import {
  agentIdParamsSchema,
  listDepartedRequesterSessionsResponseSchema,
  listMembersQuerySchema,
  listMembersResponseSchema,
  listTakeoversQuerySchema,
  listTakeoversResponseSchema,
  memberUserParamsSchema,
  sessionIdParamsSchema,
  setAccessRequestSchema,
  setAccessResponseSchema,
  takeOverSessionRequestSchema,
  takeOverSessionResponseSchema,
  updateMemberRequestSchema,
  updateMemberResponseSchema,
} from "@werft-ai/contracts";
import type { InviteService, MemberService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requireParams, requireQuery } from "../errors.ts";

export function registerMemberRoutes(
  router: ApiRouter,
  service: Pick<
    MemberService,
    | "listDepartedRequesterSessions"
    | "listTakeovers"
    | "takeOverSession"
    | "disableMember"
    | "enableMember"
    | "disableUser"
    | "enableUser"
  >,
  roles: Pick<InviteService, "listMembers" | "changeMemberRole">,
) {
  apiRoute(router, "listMembers", async (context) => {
    const query = requireQuery(context, listMembersQuerySchema);
    const page = await roles.listMembers(context.get("caller"), query);
    return jsonWithSchema(context, listMembersResponseSchema, page);
  });

  apiRoute(router, "updateMember", async (context) => {
    const params = requireParams(context, memberUserParamsSchema);
    const body = await parseJsonBody(context, updateMemberRequestSchema);
    const member = await roles.changeMemberRole(
      context.get("caller"),
      params.user_id,
      body.role,
    );
    return jsonWithSchema(context, updateMemberResponseSchema, member);
  });

  for (const operation of [
    "disableMember",
    "enableMember",
    "disableUser",
    "enableUser",
  ] as const) {
    apiRoute(router, operation, async (context) => {
      const params = requireParams(context, memberUserParamsSchema);
      const body = await parseJsonBody(context, setAccessRequestSchema);
      const change = await service[operation](
        context.get("caller"),
        params.user_id,
        body.reason ?? null,
      );
      return jsonWithSchema(context, setAccessResponseSchema, {
        member: change.member,
        receipt_id: change.receiptId,
        agents_left_without_admin:
          change.effects?.disabled === true
            ? change.effects.agentsLeftWithoutAdmin
            : [],
      });
    });
  }

  apiRoute(router, "listTakeovers", async (context) => {
    const query = requireQuery(context, listTakeoversQuerySchema);
    const page = await service.listTakeovers(context.get("caller"), query);
    return jsonWithSchema(context, listTakeoversResponseSchema, page);
  });

  apiRoute(router, "listDepartedRequesterSessions", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const page = await service.listDepartedRequesterSessions(
      context.get("caller"),
      params.id,
    );
    return jsonWithSchema(
      context,
      listDepartedRequesterSessionsResponseSchema,
      page,
    );
  });

  apiRoute(router, "takeOverSession", async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    // The body is optional: a takeover inside the caller's share needs none.
    const body =
      (await context.req.arrayBuffer()).byteLength === 0
        ? {}
        : await parseJsonBody(context, takeOverSessionRequestSchema);
    const receipt = await service.takeOverSession(
      context.get("caller"),
      params.id,
      body.justification ?? null,
    );
    return jsonWithSchema(context, takeOverSessionResponseSchema, receipt);
  });
}
