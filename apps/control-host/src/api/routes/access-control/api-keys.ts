import {
  apiKeyIdParamsSchema,
  createApiKeyRequestSchema,
  createApiKeyResponseSchema,
  listApiKeysQuerySchema,
  listApiKeysResponseSchema,
  listMemberApiKeysResponseSchema,
  memberApiKeyParamsSchema,
  memberUserParamsSchema,
  revokeApiKeyResponseSchema,
  revokeMemberApiKeyRequestSchema,
  revokeMemberApiKeyResponseSchema,
} from "@werft-ai/contracts";
import type { ApiKeyService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requireParams, requireQuery } from "../errors.ts";

export function registerApiKeyRoutes(
  router: ApiRouter,
  service: ApiKeyService,
) {
  apiRoute(router, "createApiKey", async (context) => {
    const body = await parseJsonBody(context, createApiKeyRequestSchema);
    const created = await service.issue(context.get("caller"), body);
    context.header("Cache-Control", "no-store");
    return jsonWithSchema(context, createApiKeyResponseSchema, created, 201);
  });

  apiRoute(router, "listApiKeys", async (context) => {
    const query = requireQuery(context, listApiKeysQuerySchema);
    const listed = await service.list(context.get("caller"), query);
    return jsonWithSchema(context, listApiKeysResponseSchema, listed);
  });

  apiRoute(router, "revokeApiKey", async (context) => {
    const params = requireParams(context, apiKeyIdParamsSchema);
    const revoked = await service.revoke(context.get("caller"), params.id);
    return jsonWithSchema(context, revokeApiKeyResponseSchema, revoked);
  });

  apiRoute(router, "listMemberApiKeys", async (context) => {
    const params = requireParams(context, memberUserParamsSchema);
    const query = requireQuery(context, listApiKeysQuerySchema);
    const listed = await service.listForMember(
      context.get("caller"),
      params.user_id,
      query,
    );
    return jsonWithSchema(context, listMemberApiKeysResponseSchema, listed);
  });

  apiRoute(router, "revokeMemberApiKey", async (context) => {
    const params = requireParams(context, memberApiKeyParamsSchema);
    const body = await parseJsonBody(context, revokeMemberApiKeyRequestSchema);
    const revoked = await service.revokeForMember(context.get("caller"), {
      userId: params.user_id,
      keyId: params.key_id,
      reason: body.reason,
    });
    return jsonWithSchema(context, revokeMemberApiKeyResponseSchema, revoked);
  });
}
