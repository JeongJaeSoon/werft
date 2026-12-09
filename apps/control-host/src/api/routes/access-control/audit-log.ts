import {
  AUDIT_EXPORT_MEDIA_TYPE,
  type AuditExportEnd,
  type AuditExportError,
  type AuditExportRow,
  type AuditExportWaiting,
  countAuditEventsQuerySchema,
  countAuditEventsResponseSchema,
  listAuditEventsQuerySchema,
  listAuditEventsResponseSchema,
} from "@werft-ai/contracts";
import type { AuditLogPage, AuditLogService } from "@werft-ai/platform";
import { stream } from "hono/streaming";
import {
  ApiHttpError,
  type ApiRouter,
  apiRoute,
  isStorageUnavailable,
  jsonWithSchema,
  storageUnavailableError,
} from "../../app.ts";
import { mapped, requireQuery } from "../errors.ts";

const EXPORT_PAGE_ROWS = 500;
// As the session event stream: a credential check is good for this long,
// the next starts halfway through, and a write blocked longer is a dead peer.
// A waiting export says so again at this pace, which keeps proxies from
// closing a quiet stream.
const EXPORT_CHECK_MS = 15_000;

export interface AuditLogRouteOptions {
  pageRows?: number;
  checkMs?: number;
}

function wantsExport(accept: string | undefined): boolean {
  return (accept ?? "")
    .split(",")
    .some((part) => part.split(";")[0]?.trim() === AUDIT_EXPORT_MEDIA_TYPE);
}

interface Place {
  /** Exports of the workspace before this one; 0 is this one's turn. */
  ahead(): number;
  /** Settles when an export before this one leaves. */
  moved(): Promise<void>;
  leave(): void;
}

/** Each workspace's exports in this process, first come first served. */
function exportTurns() {
  const lines = new Map<string, Array<() => void>>();
  return {
    join(workspace: string): Place {
      const line = lines.get(workspace) ?? [];
      lines.set(workspace, line);
      let wake = () => {};
      const turn = () => wake();
      line.push(turn);
      return {
        ahead: () => line.indexOf(turn),
        moved: () =>
          new Promise<void>((resolve) => {
            wake = resolve;
          }),
        leave() {
          const index = line.indexOf(turn);
          if (index < 0) return;
          line.splice(index, 1);
          if (line.length === 0) lines.delete(workspace);
          for (const behind of line.slice(index)) behind();
        },
      };
    },
  };
}

async function errorLine(error: unknown): Promise<AuditExportError> {
  const http = await mapped(() => Promise.reject(error)).catch(
    (mappedError: unknown) => mappedError,
  );
  const known =
    http instanceof ApiHttpError
      ? http
      : isStorageUnavailable(error)
        ? storageUnavailableError()
        : null;
  return known
    ? { kind: "error", code: known.code, message: known.message }
    : { kind: "error", code: "INTERNAL_ERROR", message: "The export failed" };
}

export function registerAuditLogRoutes(
  router: ApiRouter,
  service: AuditLogService,
  options: AuditLogRouteOptions = {},
) {
  const pageRows = options.pageRows ?? EXPORT_PAGE_ROWS;
  const checkMs = options.checkMs ?? EXPORT_CHECK_MS;
  // One export per workspace runs in this process; the rest wait in line.
  const turns = exportTurns();

  apiRoute(router, "countAuditEvents", async (context) => {
    const query = requireQuery(context, countAuditEventsQuerySchema);
    const counts = await mapped(() =>
      service.count(context.get("caller"), query),
    );
    return jsonWithSchema(context, countAuditEventsResponseSchema, counts);
  });

  apiRoute(router, "listAuditEvents", async (context) => {
    const query = requireQuery(context, listAuditEventsQuerySchema);
    const caller = context.get("caller");
    if (!wantsExport(context.req.header("Accept"))) {
      const page = await mapped(() => service.list(caller, query));
      return jsonWithSchema(context, listAuditEventsResponseSchema, page);
    }

    const { cursor: after, limit: _limit, ...filter } = query;
    const exportPages = await mapped(() => service.startExport(caller, filter));
    // The first page is read before the response commits, so a bad cursor
    // or a storage outage is still an ordinary error, waiting or not.
    const first: AuditLogPage = await mapped(() =>
      exportPages.page(after, pageRows),
    );

    const place = turns.join(caller.ownerId);
    const reauthenticate = context.get("reauthenticate");
    const closed = new AbortController();
    const closedOnce = new Promise<void>((resolve) =>
      closed.signal.addEventListener("abort", () => resolve(), { once: true }),
    );
    let onClose: (() => void) | undefined;
    const closeWith = (reason: string) => {
      if (closed.signal.aborted) return;
      closed.abort(reason);
      onClose?.();
    };

    let verifiedUntil = Date.now() + checkMs;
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
    // Runs whatever the export awaits: a slow page, a blocked write or the
    // wait for its turn may not stretch how long a signed-out admin keeps
    // their place or receives rows.
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    let finished = false;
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
    const finish = () => {
      finished = true;
      clearTimeout(watchdog);
      place.leave();
    };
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
      try {
        for (;;) {
          // Taken before the write, so a move during it is not missed.
          const moved = place.moved();
          const ahead = place.ahead();
          if (ahead === 0) break;
          const waiting: AuditExportWaiting = { kind: "waiting", ahead };
          if (!(await write(waiting))) return;
          let pause: ReturnType<typeof setTimeout> | undefined;
          await Promise.race([
            moved,
            closedOnce,
            new Promise<void>((resolve) => {
              pause = setTimeout(resolve, checkMs);
            }),
          ]);
          clearTimeout(pause);
          if (closed.signal.aborted) return;
        }
        let page = first;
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
            const end: AuditExportEnd = {
              kind: "end",
              rows,
              truncated: false,
              next_cursor: null,
            };
            await write(end);
            return;
          }
          try {
            // A refusal (demoted, removed) or a storage error.
            page = await exportPages.page(page.next_cursor, pageRows);
          } catch (error) {
            await write(await errorLine(error));
            closeWith("read_failed");
            return;
          }
          if (closed.signal.aborted) return;
        }
      } finally {
        finish();
      }
    });
  });
}
