import { timingSafeEqual } from "node:crypto";
import type { ApiErrorCode } from "@werft-ai/contracts";
import type { EgressRequestEnd } from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import { hashToken } from "@werft-ai/platform";
import { z } from "zod";
import { listenerProblem } from "../listener-problem.ts";
import { readAtMost } from "./http.ts";

/**
 * Where the egress proxy tells how API connection requests ended, so their
 * rows are filled in. On the authorizer's listener behind the proxy's bearer,
 * which no worker's port has. A row is filled once, so a batch sent again
 * changes nothing.
 */
export const EGRESS_REQUEST_ENDS_PATH = "/egress-request-ends";

const MAX_BODY_BYTES = 64 * 1024;
const ANSWER_DEADLINE_MS = 4_000;

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

const batchSchema = z.strictObject({
  ends: z
    .array(
      z.strictObject({
        request_id: z.uuid(),
        status: z.number().int().min(100).max(599).nullable(),
        bytes_sent: count,
        bytes_received: count,
        end_reason: z.enum([
          "done",
          "echo_cut",
          "upstream_failed",
          "client_closed",
        ]),
        age_ms: count,
      }),
    )
    .max(1_000),
});

export function createEgressRequestEndsHandler(deps: {
  end: (ends: EgressRequestEnd[]) => Promise<void>;
  logger: StructuredLogger;
  token: string;
  deadlineMs?: number;
}): (request: Request) => Promise<Response> {
  const expected = hashToken(`Bearer ${deps.token}`);
  const problem = (
    status: number,
    code: ApiErrorCode,
    message: string,
    headers?: Record<string, string>,
  ) => listenerProblem(deps.logger, status, code, message, headers);

  return async (request) => {
    if (request.method !== "POST") {
      return problem(405, "BAD_REQUEST", "POST only");
    }
    // Compared as digests, as the authorizer does.
    if (
      !timingSafeEqual(
        hashToken(request.headers.get("authorization") ?? ""),
        expected,
      )
    ) {
      return problem(401, "UNAUTHORIZED", "Egress authorizer token required");
    }
    const bytes = await readAtMost(request, MAX_BODY_BYTES);
    if (bytes === null) {
      return problem(413, "PAYLOAD_TOO_LARGE", "Request body is too large");
    }
    let batch: z.output<typeof batchSchema>;
    try {
      batch = batchSchema.parse(JSON.parse(new TextDecoder().decode(bytes)));
    } catch {
      return problem(400, "BAD_REQUEST", "Not a batch of request ends");
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("the answer took too long")),
        deps.deadlineMs ?? ANSWER_DEADLINE_MS,
      );
    });
    try {
      await Promise.race([
        deps.end(
          batch.ends.map((end) => ({
            id: end.request_id,
            status: end.status,
            bytesSent: end.bytes_sent,
            bytesReceived: end.bytes_received,
            endReason: end.end_reason,
            ageMs: end.age_ms,
          })),
        ),
        late,
      ]);
    } catch (error) {
      deps.logger.warn("Egress request ends not written", {
        // The name only: a driver's message can carry a statement's values.
        error: error instanceof Error ? error.name : "unknown",
      });
      return problem(
        503,
        "BACKEND_UNAVAILABLE",
        "The ends could not be written",
        { "retry-after": "1" },
      );
    } finally {
      clearTimeout(timer);
    }
    return new Response(null, { status: 204 });
  };
}
