import {
  auditExportLineSchema,
  countAuditEventsQuerySchema,
  countAuditEventsResponseSchema,
  listAuditActorsResponseSchema,
  listAuditEventsQuerySchema,
  listAuditEventsResponseSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";

export const auditLogApi = defineApi({
  listAuditEvents: {
    method: "get",
    path: "/v1/audit/events",
    tag: "Audit log",
    summary: "List or export the workspace's audit log",
    description:
      "Lists the caller's workspace's access decisions (`kind: decision`: who tried what, and whether it was allowed or why it was refused) and command receipts (`kind: receipt`: what was changed), newest first by `at`, `kind` and `id`. An attempt to open or change an agent the caller may not see is kept as a refused `agent.read`. Rows of one request share `request_id`, the `X-Request-Id` of that request. Only rows inside the workspace's retention window (`audit_retention_days`) are listed, from both sources; `retention_start` is its start, and an earlier `from` reads as it. A receipt's `result` and `error` are not listed, except the server and tool of an MCP call (`mcp`), the names before and after a workspace's rename (`renamed`), the end of a revoked token and, for an agent's or the workspace's connection, its MCP server (`token_revocation`; `server` is null for a person's own connection and where the receipt does not say whose it was) and, for an owner's revoke of a member's personal key, the key's name and the reason (`key_revocation`). GET /v1/receipts/{id} has the rest, for those who can see what the receipt is about: `audit_log.read` covers this list alone. A name is given only to a reader who may see what it names: a routine's to those who see its agent, a key's, and the reason of its revoke, to its owner and to those who manage members; to anyone else it is null. Pass `next_cursor` back as `cursor` for the next page; it is null on the last one.\n\nWith `Accept: application/x-ndjson` the same filters stream every matching row, one JSON object per line and `limit` ignored, starting after `cursor` when one is sent. Each row also carries `cursor`, its own position. The export reads page by page to the last matching row, however many there are. The last line is `{\"kind\":\"end\",\"rows\":N}`; a stream without it was cut short (the reader signed out or lost access, storage failed, or the client stopped reading) and resumes with the `cursor` of the last row received. One export per workspace runs at a time in each API process; another waits its turn instead of being refused, and until then its stream carries only `{\"kind\":\"waiting\",\"ahead\":N}` lines, N being how many exports go first, again each time that changes and every 15 seconds.\n\nRequires a signed-in member with `audit_log.read`. Owners have this permission by default. A team or individual assignment can grant it to other members. An explicit denial takes precedence, including for owners. Members without access receive 403. Each allowed or refused read records an access decision.",
    scope: "read",
    auth: "session",
    query: listAuditEventsQuerySchema,
    success: {
      status: 200,
      schema: listAuditEventsResponseSchema,
      ndjson: auditExportLineSchema,
      description:
        "One page of audit rows, or with `Accept: application/x-ndjson` the export: any waiting lines first, then one row per line and the end line last.",
      example: {
        items: [
          {
            kind: "decision",
            id: "019a0000-0000-7000-8000-0000000000d1",
            at: "2026-11-20T06:51:25.123456Z",
            request_id: "req_01",
            actor: {
              principal_kind: "user",
              principal_id: "019a0000-0000-7000-8000-0000000000e1",
              user_id: "019a0000-0000-7000-8000-0000000000e1",
              agent_id: null,
            },
            action: "member.manage",
            target: {
              kind: "workspace",
              id: "019a0000-0000-7000-8000-0000000000a1",
              name: "Acme",
            },
            outcome: "deny",
            reason_code: "last_owner",
            surface: "web",
            mcp: null,
          },
        ],
        next_cursor: null,
        retention_start: "2026-08-22T06:51:25.000000Z",
      },
    },
    errors: [400, 401, 403, 503],
  },
  countAuditEvents: {
    method: "get",
    path: "/v1/audit/events/counts",
    tag: "Audit log",
    summary: "Count matching audit events by kind",
    description:
      "Counts, for each `kind`, the rows GET /v1/audit/events would list with the same filters when read to its last page, inside the same retention window; `total` is their sum. Each count stops at 1,000: past it `count` is 1,000 and `more` is true. Requires a signed-in member with `audit_log.read`. Owners have this permission by default. A team or individual assignment can grant it to other members. An explicit denial takes precedence, including for owners. Members without access receive 403. Each allowed or refused read records an access decision.",
    scope: "read",
    auth: "session",
    query: countAuditEventsQuerySchema,
    success: {
      status: 200,
      schema: countAuditEventsResponseSchema,
      description: "The number of audit rows per kind, up to 1,000 each.",
      example: {
        counts: {
          decision: { count: 1000, more: true },
          receipt: { count: 42, more: false },
        },
        total: { count: 1000, more: true },
      },
    },
    errors: [400, 401, 403, 503],
  },
  listAuditActors: {
    method: "get",
    path: "/v1/audit/actors",
    tag: "Audit log",
    summary: "List the names of the people the audit log can name",
    description:
      "Lists every member of the workspace, disabled ones too, oldest membership first, by `user_id` and `display_name` alone: match them to a row's `actor.user_id` or send one as `actor_user_id`. It needs `audit_log.read` as GET /v1/audit/events does, not the right to manage members that GET /v1/members needs, so it carries no email, role or team. Requires a signed-in member. Members without access receive 403. Each allowed or refused read records an access decision.",
    scope: "read",
    auth: "session",
    success: {
      status: 200,
      schema: listAuditActorsResponseSchema,
      description: "The workspace's members by name.",
      example: {
        items: [
          {
            user_id: "019a0000-0000-7000-8000-0000000000e1",
            display_name: "Mina",
          },
        ],
      },
    },
    errors: [401, 403, 503],
  },
});
