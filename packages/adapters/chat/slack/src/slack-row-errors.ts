import type { SurfaceOutboxEntry } from "@werft-ai/platform";

// What an error of one post's own does, queued or still to be: how long it is
// tried again, which posts wait behind it, and what of it is logged.

/**
 * How long a row whose work throws each time is tried again before it is given
 * up on: time enough to put back a release that broke it.
 */
export const SLACK_ROW_ERROR_MAX_MS = 60 * 60_000;

/** The wait before the next try: 30 s, twice that each time, 5 min at most. */
export const rowErrorWaitMs = (threwForMs: number) =>
  Math.min(5 * 60_000, 30_000 + threwForMs);

// The thread a row keeps its place in. A post at a channel's top and a
// reaction stand alone.
export const orderedThread = (
  row: Pick<
    SurfaceOutboxEntry,
    "threadTs" | "kind" | "installationId" | "channelId"
  >,
): string | null =>
  row.threadTs === "" || row.kind === "reaction"
    ? null
    : `${row.installationId}/${row.channelId}/${row.threadTs}`;

// What of an error may be logged. Not its message: a failed statement's
// carries its parameters, a row's words among them.
export const faultOf = (error: unknown) => {
  const fault: Record<string, string> = {};
  for (
    let depth = 0, at = error;
    depth < 5 && at instanceof Error;
    depth += 1, at = at.cause
  ) {
    fault.error_name = at.name;
    const { code, constraint } = at as { code?: unknown; constraint?: unknown };
    if (typeof code === "string") fault.error = code;
    if (typeof constraint === "string") fault.constraint = constraint;
  }
  return fault;
};
