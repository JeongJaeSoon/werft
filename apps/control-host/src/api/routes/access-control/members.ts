import {
  agentIdParamsSchema,
  confirmMemberTokenRevokedResponseSchema,
  listDepartedRequesterSessionsResponseSchema,
  listFrozenSessionsResponseSchema,
  listMembersQuerySchema,
  listMembersResponseSchema,
  memberDepartureSchema,
  memberTokenRevocationParamsSchema,
  memberUserParamsSchema,
  setAccessRequestSchema,
  setAccessResponseSchema,
  unblockMemberResponseSchema,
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
    | "listFrozenSessions"
    | "disableMember"
    | "enableMember"
    | "disableUser"
    | "enableUser"
    | "getDeparture"
    | "unblockMember"
    | "confirmTokenRevoked"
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
        body.new_company_account ?? false,
      );
      return jsonWithSchema(context, setAccessResponseSchema, {
        member: change.member,
        receipt_id: change.receiptId,
        agents_left_without_manager:
          change.effects?.disabled === true
            ? change.effects.agentsLeftWithoutAdmin
            : [],
      });
    });
  }

  apiRoute(router, "getMemberDeparture", async (context) => {
    const { user_id } = requireParams(context, memberUserParamsSchema);
    const left = await service.getDeparture(context.get("caller"), user_id);
    return jsonWithSchema(context, memberDepartureSchema, left);
  });

  apiRoute(router, "unblockMember", async (context) => {
    const { user_id } = requireParams(context, memberUserParamsSchema);
    const change = await service.unblockMember(context.get("caller"), user_id);
    return jsonWithSchema(context, unblockMemberResponseSchema, change);
  });

  apiRoute(router, "confirmMemberTokenRevoked", async (context) => {
    const { user_id, revocation_id } = requireParams(
      context,
      memberTokenRevocationParamsSchema,
    );
    const done = await service.confirmTokenRevoked(
      context.get("caller"),
      user_id,
      revocation_id,
    );
    return jsonWithSchema(
      context,
      confirmMemberTokenRevokedResponseSchema,
      done,
    );
  });

  apiRoute(router, "listFrozenSessions", async (context) => {
    const page = await service.listFrozenSessions(context.get("caller"));
    return jsonWithSchema(context, listFrozenSessionsResponseSchema, page);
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
}
