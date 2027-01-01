import {
  AUDIT_COUNT_CAP,
  type AuthorizationRequest,
  type CountAuditEventsQuery,
  type CountAuditEventsResponse,
  type ListAuditActorsResponse,
  type ListAuditEventsQuery,
  type ListAuditEventsResponse,
} from "@werft-ai/contracts";
import { maskSecretShapes } from "@werft-ai/system";
import type { AuthorizationPolicy, Caller } from "./policy.ts";
import type {
  AuditLogFilter,
  AuditLogPage,
  AuditLogReader,
  AuditTargetNames,
} from "./ports/audit-log-reader.ts";
import {
  refusedUnlessUndecided,
  requirePermitted,
} from "./require-permitted.ts";
import { SessionServiceError } from "./service-errors.ts";

export interface AuditExport {
  /**
   * The next page, read only while the caller still holds `audit_log.read`:
   * a demotion or removal mid-export refuses it.
   */
  page(cursor: string | undefined, limit: number): Promise<AuditLogPage>;
}

export interface AuditLogService {
  list(
    caller: Caller,
    query: ListAuditEventsQuery,
  ): Promise<ListAuditEventsResponse>;
  startExport(caller: Caller, filter: AuditLogFilter): Promise<AuditExport>;
  count(
    caller: Caller,
    query: CountAuditEventsQuery,
  ): Promise<CountAuditEventsResponse>;
  actors(caller: Caller): Promise<ListAuditActorsResponse>;
}

// Reasons stored before request bodies were masked still hold what was pasted.
const masked = (page: AuditLogPage): AuditLogPage => ({
  ...page,
  items: page.items.map((item) => ({
    ...item,
    justification: item.justification && maskSecretShapes(item.justification),
    justification_reference:
      item.justification_reference &&
      maskSecretShapes(item.justification_reference),
  })),
});

const NO_AGENT = "00000000-0000-0000-0000-000000000000";

const capped = (rows: number) => ({
  count: Math.min(rows, AUDIT_COUNT_CAP),
  more: rows > AUDIT_COUNT_CAP,
});

export function createAuditLogService(deps: {
  authorization: AuthorizationPolicy;
  reader: AuditLogReader;
  targetNames: AuditTargetNames;
}): AuditLogService {
  const { authorization, reader, targetNames } = deps;
  // A management action: the decision, allow included, is on record, so
  // reading the audit log is itself in it.
  const requireReader = (caller: Caller) =>
    requirePermitted(authorization, caller, "audit_log.read", {
      kind: "workspace",
      id: caller.ownerId,
    });
  // A filter by an agent the caller is not told of finds what one by no agent
  // finds: nothing.
  const toldOf = async <Filter extends AuditLogFilter>(
    caller: Caller,
    filter: Filter,
  ): Promise<Filter> => {
    if (filter.agent_id === undefined) return filter;
    const [agent] = await targetNames(caller, [
      { kind: "agent", id: filter.agent_id },
    ]);
    return agent?.hidden ? { ...filter, agent_id: NO_AGENT } : filter;
  };
  // `audit_log.read` opens the rows, not the names in them: each target, and
  // the routine a call's row names beside it, is named only to a caller who
  // sees that name elsewhere, and the agent that acted only to one who is told
  // of it. Why a key was revoked goes with its name, and
  // the package a session was refused with the session.
  const pageFor = async (
    caller: Caller,
    filter: AuditLogFilter,
    cursor: string | undefined,
    limit: number,
  ): Promise<AuditLogPage> => {
    const page = await reader.page(
      caller.ownerId,
      await toldOf(caller, filter),
      cursor,
      limit,
    );
    const { items } = page;
    const names = await targetNames(caller, [
      ...items.map((item) => item.target),
      ...items.map(({ routine }) => ({
        kind: "routine",
        id: routine?.id ?? null,
      })),
      ...items.map(({ actor }) => ({ kind: "agent", id: actor.agent_id })),
    ]);
    const shown = (id: string | null, at: number) => ({
      id: names[at]?.hidden ? null : id,
      name: maskSecretShapes(names[at]?.name ?? "") || null,
    });
    return masked({
      ...page,
      items: items.map(({ package: refused, ...item }, at) => ({
        ...item,
        ...(names[2 * items.length + at]?.hidden && {
          actor: { ...item.actor, agent_id: null, agent_hidden: true as const },
        }),
        target: { ...item.target, ...shown(item.target.id, at) },
        ...(refused && names[at]?.seen && { package: refused }),
        ...(item.routine && {
          routine: shown(item.routine.id, items.length + at),
        }),
        ...(item.key_revocation &&
          names[at]?.hidden && {
            key_revocation: { name: null, reason: null },
          }),
        ...(item.cause && {
          cause: {
            ...item.cause,
            name: maskSecretShapes(item.cause.name ?? "") || null,
          },
        }),
        ...(item.token_revocation && {
          token_revocation: {
            ...item.token_revocation,
            server:
              maskSecretShapes(item.token_revocation.server ?? "") || null,
          },
        }),
      })),
    });
  };
  return {
    async list(caller, query) {
      await requireReader(caller);
      const { cursor, limit, ...filter } = query;
      const { cursors: _cursors, ...page } = await pageFor(
        caller,
        filter,
        cursor,
        limit,
      );
      return page;
    },

    async count(caller, query) {
      // Recorded like a list read: a count tells as much about the log.
      await requireReader(caller);
      // One past the cap tells "more" from exactly the cap.
      const rows = await reader.count(
        caller.ownerId,
        await toldOf(caller, query),
        AUDIT_COUNT_CAP + 1,
      );
      return {
        counts: {
          decision: capped(rows.decision),
          receipt: capped(rows.receipt),
        },
        total: capped(rows.decision + rows.receipt),
      };
    },

    async actors(caller) {
      await requireReader(caller);
      return { items: await reader.actors(caller.ownerId) };
    },

    async startExport(caller, filter) {
      await requireReader(caller);
      const request: AuthorizationRequest = {
        subject: caller.subject,
        action: "audit_log.read",
        resource: {
          kind: "workspace",
          id: caller.ownerId,
          owner_scope: caller.ownerId,
        },
        request_id: caller.requestId,
      };
      return {
        async page(cursor, limit) {
          // Asked again per page and kept off the record: the export's one
          // row is the allow above.
          const decision = await authorization
            .authorize(request, { record: false })
            .catch(refusedUnlessUndecided);
          if (decision?.outcome !== "allow") {
            throw new SessionServiceError(
              "FORBIDDEN",
              "This principal no longer holds audit_log.read",
              undefined,
              { reason_code: decision?.reason_code ?? "error" },
            );
          }
          return pageFor(caller, filter, cursor, limit);
        },
      };
    },
  };
}
