import {
  acceptInviteRequestSchema,
  acceptInviteResponseSchema,
  checkInviteRequestSchema,
  checkInviteResponseSchema,
  createInviteRequestSchema,
  createInviteResponseSchema,
  inviteIdParamsSchema,
  listInvitesResponseSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { TOKEN_REQUESTS_LIMITED } from "../shared.ts";

export const invitesApi = defineApi({
  createInvite: {
    method: "post",
    path: "/v1/invites",
    tag: "Members",
    summary: "Invite a person to the workspace",
    description:
      "The token is returned once and expires in seven days; only its sha256 is stored. Addresses are compared trimmed and lower-cased. Inviting an address that already has a live invite revokes that invite. An address whose membership in the workspace is on, even while its account is suspended, answers 409 ALREADY_EXISTS; the address of a member whose membership is disabled may be invited. Accepting makes a new account with the invite's role, which takes the address, and the disabled one stays as it was; only who signs in by the same provider account with the same address has the disabled one back, with the invite's role. Every invite writes an `invite_member` receipt.",
    auth: "session",
    body: createInviteRequestSchema,
    success: { status: 201, schema: createInviteResponseSchema },
    errors: [400, 401, 403, 409, 413, 503],
    errorCodes: {
      403: ["FORBIDDEN"],
      409: ["ALREADY_EXISTS", "REVISION_CONFLICT"],
    },
    errorNotes: {
      ALREADY_EXISTS:
        'The address belongs to a member of the workspace; `details` is `{ field: "email", reason_code: "already_member" }`.',
      REVISION_CONFLICT:
        "A sign-in provider that is followed keeps whoever has the address out: `details.reason_code` is `company_account_off`.",
    },
    idempotent: false,
  },
  listInvites: {
    method: "get",
    path: "/v1/invites",
    tag: "Members",
    summary: "Invites of the workspace, newest first",
    description:
      "Each invite's status is pending, accepted, revoked or expired. Tokens are never returned.",
    auth: "session",
    success: { status: 200, schema: listInvitesResponseSchema },
    errors: [401, 403, 503],
  },
  revokeInvite: {
    method: "delete",
    path: "/v1/invites/{id}",
    params: inviteIdParamsSchema,
    parameters: { id: "The invite's id." },
    tag: "Members",
    summary: "Revoke an invite",
    description:
      "Writes a `revoke_invite` receipt. Revoking an invite that was already revoked does nothing; an accepted one answers 409.",
    auth: "session",
    success: { status: 204 },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["INVITE_USED"] },
    idempotent: false,
  },
  checkInvite: {
    method: "post",
    path: "/v1/invites/check",
    tag: "Auth",
    summary: "What an invite link is for, while it can be used",
    description:
      "The console asks this before it offers to accept. Does not spend the invite. Names the workspace and enough of the invited email for its owner to know it, and nothing else of whom it is for.",
    auth: "public",
    body: checkInviteRequestSchema,
    bodyAfterAccess: true,
    requestExample: { token: "the-part-of-the-link-after-token" },
    success: {
      status: 200,
      schema: checkInviteResponseSchema,
      description: "The invite can still be accepted.",
      example: { workspace_name: "Acme", email_hint: "a***@example.com" },
    },
    errors: [400, 410, 413, 429, 503],
    errorCodes: { 410: ["INVITE_EXPIRED"] },
    errorNotes: {
      INVITE_EXPIRED:
        "The invite is unknown, expired, revoked, replaced or already accepted; which of them is not said.",
      RATE_LIMITED: TOKEN_REQUESTS_LIMITED,
    },
    idempotent: false,
  },
  acceptInvite: {
    method: "post",
    path: "/v1/invites/accept",
    tag: "Auth",
    summary: "Redeem an invite; sets the session cookie",
    description:
      "Whoever accepts gets a new account with this password, unless the address is that of an account in use: that one joins with its current password, which is never changed. The token is spent once; a revoked, replaced or expired token answers 410, and so does one whose sender is not an active owner of the workspace when it is redeemed; an accepted one answers 409. Writes an `accept_invite` receipt.",
    auth: "public",
    csrf: "always",
    body: acceptInviteRequestSchema,
    success: { status: 200, schema: acceptInviteResponseSchema },
    errors: [400, 401, 403, 409, 410, 413, 429, 503],
    errorCodes: {
      409: ["INVITE_USED"],
      410: ["INVITE_EXPIRED"],
    },
    errorNotes: {
      FORBIDDEN:
        "Also while password sign-in is closed (`details.reason_code: password_login_closed`): the invite is not spent, and is accepted through a sign-in provider instead (POST /v1/auth/providers/{id}/invite/start). The answer is the same whoever the invite is for, the primary owner included, and whatever password was sent.",
      RATE_LIMITED: `${TOKEN_REQUESTS_LIMITED} An existing account's password is also counted against its login failure window and the network's (see POST /v1/auth/login).`,
    },
    idempotent: false,
  },
});
