import {
  AUDIT_EXPORT_MEDIA_TYPE,
  type AuditExportEnd,
  type AuditExportRow,
  type AuditExportWaiting,
  countAuditEventsQuerySchema,
  countAuditEventsResponseSchema,
  listAuditActorsResponseSchema,
  listAuditEventsQuerySchema,
  listAuditEventsResponseSchema,
} from "@werft-ai/contracts";
import type { AuditLogPage, AuditLogService } from "@werft-ai/platform";
import { stream } from "hono/streaming";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";
import { requireQuery } from "../errors.ts";

const EXPORT_PAGE_ROWS = 500;
// As the session event stream: a credential check is good for this long,
// the next starts halfway through, and a write blocked longer is a dead peer.
// A waiting export also says again how many are ahead this often.
const EXPORT_CHECK_MS = 15_000;

export interface AuditLogRouteOptions {
  pageRows?: number;
  checkMs?: number;
}

type ExportTurn = { wake: () => void };

function wantsExport(accept: string | undefined): boolean {
  return (accept ?? "")
    .split(",")
    .some((part) => part.split(";")[0]?.trim() === AUDIT_EXPORT_MEDIA_TYPE);
}

export function registerAuditLogRoutes(
  router: ApiRouter,
  service: AuditLogService,
  options: AuditLogRouteOptions = {},
) {
  const pageRows = options.pageRows ?? EXPORT_PAGE_ROWS;
  const checkMs = options.checkMs ?? EXPORT_CHECK_MS;
  // Each workspace's exports in this process, in arrival order: the first
  // runs, the rest wait their turn.
  const queues = new Map<string, ExportTurn[]>();

  apiRoute(router, "countAuditEvents", async (context) => {
    const query = requireQuery(context, countAuditEventsQuerySchema);
    const counts = await service.count(context.get("caller"), query);
    return jsonWithSchema(context, countAuditEventsResponseSchema, counts);
  });

  apiRoute(router, "listAuditActors", async (context) =>
    jsonWithSchema(
      context,
      listAuditActorsResponseSchema,
      await service.actors(context.get("caller")),
    ),
  );

  apiRoute(router, "listAuditEvents", async (context) => {
    const query = requireQuery(context, listAuditEventsQuerySchema);
    const caller = context.get("caller");
    if (!wantsExport(context.req.header("Accept"))) {
      const page = await service.list(caller, query);
      return jsonWithSchema(context, listAuditEventsResponseSchema, page);
    }

    const { cursor: after, limit: _limit, ...filter } = query;
    // Decided (and recorded) before the export joins the line, so a refused
    // caller's attempt is on record whatever else is running.
    const exportPages = await service.startExport(caller, filter);
    const owner = caller.ownerId;
    const order = queues.get(owner) ?? [];
    queues.set(owner, order);
    let wake = () => {};
    const turn: ExportTurn = { wake: () => wake() };
    order.push(turn);
    // Those behind move up whether this one ended or gave up waiting.
    const leave = () => {
      const index = order.indexOf(turn);
      if (index < 0) return;
      order.splice(index, 1);
      if (order.length === 0) queues.delete(owner);
      for (const other of order) other.wake();
    };
    const reauthenticate = context.get("reauthenticate");
    const startedAt = Date.now();
    const closed = new AbortController();
    let onClose: (() => void) | undefined;
    const closeWith = (reason: string) => {
      if (closed.signal.aborted) return;
      closed.abort(reason);
      onClose?.();
      wake();
    };

    let verifiedUntil = startedAt + checkMs;
    let inflight: Promise<boolean> | undefined;
    const verify = (): Promise<boolean> => {
      inflight ??= (async () => {
        const at = Date.now();
        let bound: ReturnType<typeof setTimeout> | undefined;
        try {
          const verdict = await Promise.race([
            reauthenticate(),
            new Promise<boolean>((resolve) => {
              bound = setTimeout(() => resolve(false), checkMs / 2);
            }),
          ]);
          if (verdict) verifiedUntil = at + checkMs;
          return verdict;
        } catch {
          return false;
        } finally {
          clearTimeout(bound);
          inflight = undefined;
        }
      })();
      return inflight;
    };
    // Runs whatever the export awaits: a slow page or a blocked write may
    // not stretch how long a signed-out admin keeps receiving rows.
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      watchdog = setTimeout(
        async () => {
          if (closed.signal.aborted || finished) return;
          const verdict = await verify();
          // The export may have ended while the check was out.
          if (closed.signal.aborted || finished) return;
          if (!verdict) return closeWith("credential_revoked");
          arm();
        },
        Math.max(0, verifiedUntil - Date.now() - checkMs / 2),
      );
    };
    let finished = false;
    const finish = () => {
      finished = true;
      clearTimeout(watchdog);
      leave();
    };

    // The first page is read before the response commits, so a bad cursor
    // or a storage outage is still an ordinary error.
    let first: AuditLogPage;
    try {
      first = await exportPages.page(after, pageRows);
    } catch (error) {
      closeWith("refused");
      finish();
      throw error;
    }
    arm();

    context.header("Content-Type", AUDIT_EXPORT_MEDIA_TYPE);
    context.header("X-Accel-Buffering", "no");
    return stream(context, async (out) => {
      onClose = () => out.abort();
      out.onAbort(() => closeWith("client_disconnected"));
      const write = async (line: unknown): Promise<boolean> => {
        if (closed.signal.aborted) return false;
        // Nothing goes out past the last good check.
        if (Date.now() > verifiedUntil && !(await verify())) {
          closeWith("credential_revoked");
          return false;
        }
        if (closed.signal.aborted) return false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const stalled = new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), checkMs);
        });
        try {
          const written = await Promise.race([
            out.write(`${JSON.stringify(line)}\n`).then(() => true),
            stalled,
          ]);
          if (!written) closeWith("write_stalled");
          return written && !closed.signal.aborted;
        } finally {
          clearTimeout(timer);
        }
      };
      // Says how many go first each time that changes, and again every
      // check while it does not, which is also when a lost credential shows.
      let waited = false;
      const waitTurn = async (): Promise<boolean> => {
        for (;;) {
          const ahead = order.indexOf(turn);
          if (ahead === 0) return true;
          waited = true;
          const waiting: AuditExportWaiting = { kind: "waiting", ahead };
          if (!(await write(waiting))) return false;
          let timer: ReturnType<typeof setTimeout> | undefined;
          await new Promise<void>((resolve) => {
            wake = resolve;
            timer = setTimeout(resolve, checkMs);
          });
          clearTimeout(timer);
          wake = () => {};
          if (closed.signal.aborted) return false;
        }
      };
      try {
        if (!(await waitTurn())) return;
        // The first page's allow is as old as the wait: ask again.
        let page = waited ? await exportPages.page(after, pageRows) : first;
        if (closed.signal.aborted) return;
        let rows = 0;
        for (;;) {
          for (const [index, item] of page.items.entries()) {
            const row: AuditExportRow = {
              ...item,
              cursor: page.cursors[index] ?? "",
            };
            if (!(await write(row))) return;
            rows += 1;
          }
          if (page.next_cursor === null) {
            const end: AuditExportEnd = { kind: "end", rows };
            await write(end);
            return;
          }
          // A refusal (demoted, removed) or a storage error ends the export
          // without its end line, which is how the reader knows.
          page = await exportPages.page(page.next_cursor, pageRows);
          if (closed.signal.aborted) return;
        }
      } catch {
        closeWith("read_failed");
      } finally {
        finish();
      }
    });
  });
}
