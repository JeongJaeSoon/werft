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
import { defineApi, named } from "../define.ts";

export const apiKeysApi = defineApi({
  listMemberApiKeys: {
    method: "get",
    path: "/v1/members/{user_id}/api-keys",
    params: memberUserParamsSchema,
    tag: "Members",
    summary: "A member's personal keys",
    description:
      "Signed-in workspace owners (`member.manage`). The member's personal keys that still work, newest first: name and times only, never the secret or any part of it. Paged as GET /v1/api-keys is. A user who is no member of the workspace answers 404.",
    auth: "session",
    query: named("ListApiKeysQuery", listApiKeysQuerySchema),
    success: { status: 200, schema: listMemberApiKeysResponseSchema },
    errors: [400, 401, 403, 404, 503],
  },
  revokeMemberApiKey: {
    method: "post",
    path: "/v1/members/{user_id}/api-keys/{key_id}/revoke",
    params: memberApiKeyParamsSchema,
    tag: "Members",
    summary: "Revoke a member's personal key",
    description:
      "Signed-in workspace owners (`member.manage`). Revokes the one key: the member's web sessions and other keys go on. The reason (1-1000 characters once trimmed) is required; the key's owner sees it on their own keys (GET /v1/api-keys), without who revoked it, and the audit log shows it with the workspace owner who did, to the key's owner and to those who manage members only. A key that is not this member's personal key answers 404. Revoking a key already revoked changes nothing and answers a null `receipt_id`; otherwise writes a `revoke_api_key` receipt.",
    auth: "session",
    body: revokeMemberApiKeyRequestSchema,
    success: { status: 200, schema: revokeMemberApiKeyResponseSchema },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  createApiKey: {
    method: "post",
    path: "/v1/api-keys",
    tag: "API keys",
    summary: "Issue a personal key or an agent key",
    description:
      "A personal key is the caller's own; an agent key names its agent in `agent_id` and takes an owner or that agent's manager. No key reaches a whole workspace: an agent key without `agent_id` is a 400. `name` (1-64 characters once trimmed) is optional. `scopes` may not exceed what the caller holds now (403 SCOPE_NOT_GRANTABLE); within that, either kind may hold any scope, `sessions:approve` included. A personal or agent key holding `sessions:approve` still never approves a session it started itself. An API key never issues one. `expires_at` stays inside the installation's maximum for the key's kind (GET /v1/credential-lifetimes, 365 days unless an owner changed it): left out, the key expires 90 days from now, or at that maximum when it is shorter; later than the maximum is a 400 with `details.reason_code: expires_beyond_max` and the maximum in `details.max_days`. Only where an owner set that kind to no maximum does a key issued without `expires_at` stay valid until revoked. The secret is returned once; only its sha256 is stored. Writes a `create_api_key` receipt.",
    auth: "session",
    body: createApiKeyRequestSchema,
    success: { status: 201, schema: createApiKeyResponseSchema },
    errors: [400, 401, 403, 404, 413, 503],
    errorCodes: { 403: ["FORBIDDEN", "SCOPE_NOT_GRANTABLE"] },
    idempotent: false,
  },
  listApiKeys: {
    method: "get",
    path: "/v1/api-keys",
    tag: "API keys",
    summary: "The caller's personal keys and the agent keys they manage",
    description:
      "Owners see every agent key; an agent's manager sees that agent's keys. Who sees which agent keys is read from the caller's role on every page, so a page read after a role change follows the new role. Newest `created_at` first, `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. A cursor that does not decode to a position in that order answers 400; a cursor only positions the read, so one from another workspace shows nothing of it. Secrets are never returned.",
    auth: "session",
    query: named("ListApiKeysQuery", listApiKeysQuerySchema),
    success: { status: 200, schema: listApiKeysResponseSchema },
    errors: [400, 401, 403, 503],
  },
  revokeApiKey: {
    method: "delete",
    path: "/v1/api-keys/{id}",
    params: apiKeyIdParamsSchema,
    parameters: { id: "The API key's id." },
    tag: "API keys",
    summary: "Revoke a key",
    description:
      "Takes the right issuing that kind of key takes. Revoking a key already revoked changes nothing and answers a null `receipt_id`; otherwise writes a `revoke_api_key` receipt.",
    auth: "session",
    success: { status: 200, schema: revokeApiKeyResponseSchema },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
});
