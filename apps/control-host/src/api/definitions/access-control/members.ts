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
  memberViewSchema,
  setAccessRequestSchema,
  setAccessResponseSchema,
  unblockMemberResponseSchema,
  updateMemberRequestSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import {
  EXAMPLE_AGENT_ID,
  EXAMPLE_RECEIPT_ID,
  EXAMPLE_SESSION_ID,
  EXAMPLE_USER_ID,
} from "../shared.ts";

const KEPT_ADMIN_NOTE =
  "The person is the primary owner (`details.reason_code: primary_owner`: transfer primary owner first), or, on an installation upgraded with password sign-in closed, the one who still signs in with a password until the primary owner has one (`emergency_login`).";

const USERS_USER_ID_PARAMETER = "The user's id.";

export const membersApi = defineApi({
  listMembers: {
    method: "get",
    path: "/v1/members",
    tag: "Members",
    summary: "Members of the workspace, oldest first",
    description:
      "Lists the workspace's members, disabled ones included, oldest membership first, `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. `q` keeps the members whose display name or email contains it, ignoring case. `user_ids` (comma-separated, at most 100) keeps the members among those users, as one page of a screen that already holds the ids and needs their names or roles. Each row names the member's teams in `teams`, so a list needs no read per team. `total` is how many members match on all pages. Each row's `actions` says, for the caller as the list was read, whether each role change, disable and enable would be accepted, and if not, why: the reason is the lower-cased error code the write answers with, or `unchanged` when it would answer 200 and change nothing. The write checks again when it runs. A client that validates responses strictly needs this version's schema to read the field.",
    auth: "session",
    query: listMembersQuerySchema,
    success: { status: 200, schema: listMembersResponseSchema },
    errors: [400, 401, 403, 503],
  },
  updateMember: {
    method: "patch",
    path: "/v1/members/{user_id}",
    params: memberUserParamsSchema,
    tag: "Members",
    summary: "Change a member's role",
    description:
      "When several apply, the first answers: no `member.manage` (403 FORBIDDEN), your own role (403 SELF_PROTECTED), no such member (404), a suspended account (409 ACCOUNT_DISABLED), a disabled membership (409 MEMBER_DISABLED), the role it already has (200, nothing written), demoting the workspace's last owner who can sign in, one whose login is blocked not counted (409 LAST_OWNER), demoting the primary owner (409 REVISION_CONFLICT, `details.reason_code: primary_owner`) or whoever else still signs in with a password while that is closed (`emergency_login`). Writes a `change_member_role` receipt when the role changes.",
    auth: "session",
    body: updateMemberRequestSchema,
    success: { status: 200, schema: memberViewSchema },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: {
      403: ["FORBIDDEN", "SELF_PROTECTED"],
      409: [
        "ACCOUNT_DISABLED",
        "MEMBER_DISABLED",
        "LAST_OWNER",
        "REVISION_CONFLICT",
      ],
    },
    errorNotes: {
      REVISION_CONFLICT: KEPT_ADMIN_NOTE,
    },
    idempotent: false,
  },
  disableMember: {
    method: "post",
    path: "/v1/members/{user_id}/disable",
    params: memberUserParamsSchema,
    tag: "Members",
    summary: "Disable a member of the workspace",
    description:
      "In the same transaction: the membership is disabled, every web session of the person is revoked (open event streams end), their personal keys in the workspace, their linked Slack and GitHub accounts, their own MCP connections and the pending invites they sent to it are revoked, and the turns they asked for stop: queued ones are cancelled, running ones interrupted and parked ones given up, while other people's turns go on. What they had an agent wait for or come back to ends too. The services of their MCP connections are asked to revoke the tokens, for up to a day (`token_revocations` of the member list). Their open private sessions freeze: they take no input, answers or resume until the person is enabled again. Owners may end them from `GET /v1/workspace/frozen-sessions`. Sessions shared with anyone else stay open to their other writers. Agent keys are untouched. Disabling yourself answers 403 SELF_PROTECTED, the last owner who can sign in 409 LAST_OWNER: one whose login is blocked is not counted. When several apply, the first answers: no `member.manage` (403 FORBIDDEN), no such member (404), yourself (403 SELF_PROTECTED), already disabled (200, nothing written), the last owner who can sign in (409), the primary owner (409 REVISION_CONFLICT, `details.reason_code: primary_owner`), whoever else still signs in with a password while that is closed (`emergency_login`). Writes a `disable_member` receipt, which names the revoked invites in `revoked_invite_ids`, unless the membership was already disabled (`receipt_id` null). Never refused for the agents it leaves with no active manager: `agents_left_without_manager` names them. The active people of their teams still answer what they ask; an owner names a manager.",
    auth: "session",
    body: setAccessRequestSchema,
    success: { status: 200, schema: setAccessResponseSchema },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: {
      403: ["FORBIDDEN", "SELF_PROTECTED"],
      409: ["LAST_OWNER", "REVISION_CONFLICT"],
    },
    errorNotes: {
      REVISION_CONFLICT: KEPT_ADMIN_NOTE,
    },
    idempotent: false,
  },
  enableMember: {
    method: "post",
    path: "/v1/members/{user_id}/enable",
    params: memberUserParamsSchema,
    tag: "Members",
    summary: "Enable a disabled member again",
    description:
      "Revoked web sessions, personal keys, linked accounts and MCP connections stay revoked: the person signs in and connects them again. Frozen sessions no manager took over open again; stopped turns do not run again. When several apply, the first answers: no `member.manage` (403 FORBIDDEN), no such member (404), yourself (403 SELF_PROTECTED), a suspended account (409 ACCOUNT_DISABLED: the membership alone would not bring them back, lift the suspension), already live (200, nothing written), a member whose place a new account took by an invite (409 REVISION_CONFLICT, `details.reason_code: replaced` where that account has the email, `sign_in_replaced` where it has only the company account: that account is the one in use), a followed sign-in provider that says their account is off (409 REVISION_CONFLICT, `details.reason_code: company_account_off`). A company account with their address that is not known to be theirs is not linked: they connect it themselves, where they can sign in another way (`company_account.way_in` of the member list). Writes an `enable_member` receipt unless the membership was already live (`receipt_id` null).",
    auth: "session",
    body: setAccessRequestSchema,
    success: { status: 200, schema: setAccessResponseSchema },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: {
      403: ["FORBIDDEN", "SELF_PROTECTED"],
      409: ["ACCOUNT_DISABLED", "REVISION_CONFLICT"],
    },
    idempotent: false,
  },
  getMemberDeparture: {
    method: "get",
    path: "/v1/members/{user_id}/departure",
    params: memberUserParamsSchema,
    tag: "Members",
    summary: "What a member's leaving would leave the team to see to",
    description:
      "Signed-in workspace owners (`member.manage`). As it is now: the agents that would have no active manager without the member, and how many invites they sent would be canceled if they were disabled or stopped being an owner. A user who is no member of the workspace answers 404.",
    auth: "session",
    success: {
      status: 200,
      schema: memberDepartureSchema,
      description: "What there is to see to; both are empty when nothing is.",
      example: {
        agents_without_manager: [
          { id: EXAMPLE_AGENT_ID, name: "Support triage" },
        ],
        pending_invites: 2,
      },
    },
    errors: [401, 403, 404, 503],
  },
  unblockMember: {
    method: "post",
    path: "/v1/members/{user_id}/unblock",
    params: memberUserParamsSchema,
    tag: "Members",
    summary: "Let a blocked member sign in again",
    description:
      "For a member whose sign-ins Werft blocked because their Slack account was deactivated and the workspace cannot do without them. Personal API keys that ended stay revoked. The same deactivation does not block them again. When several apply, the first answers: no `member.manage` (403 FORBIDDEN), no such member (404), yourself (403 SELF_PROTECTED), not blocked (200, nothing written). Writes an `unblock_member` receipt when a block was lifted (`receipt_id` null otherwise).",
    auth: "session",
    success: {
      status: 200,
      schema: unblockMemberResponseSchema,
      description: "The member, who can sign in again.",
      example: {
        member: {
          user_id: EXAMPLE_USER_ID,
          email: "ada@example.com",
          display_name: "Ada Owner",
          role: "owner",
          disabled_at: null,
          created_at: "2026-10-23T09:00:00Z",
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [401, 403, 404, 503],
    errorCodes: { 403: ["FORBIDDEN", "SELF_PROTECTED"] },
    idempotent: false,
  },
  confirmMemberTokenRevoked: {
    method: "post",
    path: "/v1/members/{user_id}/token-revocations/{revocation_id}/confirm",
    params: memberTokenRevocationParamsSchema,
    tag: "Members",
    summary: "Say a token was cut off by hand",
    description:
      "Signed-in workspace owners (`member.manage`). Takes an `unconfirmed` entry off a disabled member's `token_revocations`, once somebody cut the connection off at the service itself. Werft asks the service nothing. An entry still `revoking`, or already gone, answers 404. Writes a `confirm_mcp_token_revoked` receipt.",
    auth: "session",
    success: {
      status: 200,
      schema: confirmMemberTokenRevokedResponseSchema,
      description: "The entry is off the list.",
      example: { receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  disableUser: {
    method: "post",
    path: "/v1/users/{user_id}/disable",
    params: memberUserParamsSchema,
    parameters: { user_id: USERS_USER_ID_PARAMETER },
    tag: "Members",
    summary: "Suspend an account",
    description:
      "Allowed only when every live membership of the account is in a workspace the caller administers; otherwise 403 FORBIDDEN. The account cannot sign in anywhere, and the same cut-off as disabling a member, the pending invites they sent included, applies in each of its workspaces. Suspending yourself answers 403 SELF_PROTECTED. Suspending the primary owner of any workspace, or whoever else still signs in with a password while that is closed, answers 409 (`details.reason_code` names which). Writes a `disable_user` receipt unless the account was already suspended (`receipt_id` null). Never refused for the agents it leaves with no manager: `agents_left_without_manager` names those of the caller's workspace.",
    auth: "session",
    body: setAccessRequestSchema,
    success: { status: 200, schema: setAccessResponseSchema },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: {
      403: ["FORBIDDEN", "SELF_PROTECTED"],
      409: ["REVISION_CONFLICT"],
    },
    errorNotes: {
      REVISION_CONFLICT: KEPT_ADMIN_NOTE,
    },
    idempotent: false,
  },
  enableUser: {
    method: "post",
    path: "/v1/users/{user_id}/enable",
    params: memberUserParamsSchema,
    parameters: { user_id: USERS_USER_ID_PARAMETER },
    tag: "Members",
    summary: "Lift an account suspension",
    description:
      "The same rules as suspending. Revoked web sessions and personal keys stay revoked. What a followed sign-in provider says of their account refuses it, and has them come back as a member, as it does with a disabled member. Writes an `enable_user` receipt unless the account was not suspended (`receipt_id` null).",
    auth: "session",
    body: setAccessRequestSchema,
    success: { status: 200, schema: setAccessResponseSchema },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 403: ["FORBIDDEN"], 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  listFrozenSessions: {
    method: "get",
    path: "/v1/workspace/frozen-sessions",
    tag: "Owner",
    summary: "List the sessions frozen because their requester was disabled",
    description:
      "Private sessions that take no further input because the person who asked for them was disabled, longest frozen first, at most 200. `total` counts them all. A row has identifiers, state, times and the open pull requests by number and link, never a title or other text of the session. Owners. API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: listFrozenSessionsResponseSchema,
      description: "The frozen sessions, longest frozen first.",
      example: {
        items: [
          {
            session_id: EXAMPLE_SESSION_ID,
            agent_id: null,
            departed_user_id: EXAMPLE_USER_ID,
            status: "idle",
            admission_state: "active",
            revision: 4,
            created_at: "2026-10-11T00:00:00.000Z",
            frozen_at: "2026-10-12T00:00:00.000Z",
            open_pull_requests: [
              { number: 7, url: "https://github.com/acme/app/pull/7" },
            ],
          },
        ],
        total: 1,
      },
    },
    errors: [401, 403, 503],
  },
  listDepartedRequesterSessions: {
    method: "get",
    path: "/v1/agents/{id}/departed-requester-sessions",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Sessions that go on without the person who asked for them",
    description:
      "The agent's open sessions whose requester is no longer a live member of the workspace, newest first, at most 200; `total` counts them all. Only sessions the caller may read are listed, so a private session of a departed member is not. Owners and the people of the agent's teams (`launch_record.read` on the agent); anyone else is 403. API keys are refused. An id that is no agent of this workspace, or a deleted one, is 404.",
    auth: "session",
    success: {
      status: 200,
      schema: listDepartedRequesterSessionsResponseSchema,
      example: {
        items: [
          {
            session_id: EXAMPLE_SESSION_ID,
            created_at: "2026-10-11T00:00:00.000Z",
            departed_user: { id: EXAMPLE_USER_ID, display_name: "Dana" },
          },
        ],
        total: 1,
      },
    },
    errors: [401, 403, 404, 503],
  },
});
