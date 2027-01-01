import { timingSafeEqual } from "node:crypto";
import {
  type ApiErrorCode,
  TOLD_ERRORS_MAX,
  toldErrorSchema,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import { hashToken, type ToldErrorStore } from "@werft-ai/platform";
import { z } from "zod";
import { listenerProblem } from "../listener-problem.ts";
import { readAtMost } from "./http.ts";

/**
 * Where the egress proxy keeps what it told an agent of the requests it
 * stopped, with the egress token they came with: nothing in the body names a
 * session. On the authorizer's listener, behind the proxy's own bearer.
 */
export const EGRESS_TOLD_ERRORS_PATH = "/told-errors";

const MAX_BODY_BYTES = 128 * 1024;

const reportSchema = z
  .strictObject({
    token: z.string().min(1).max(512),
    told: z.array(toldErrorSchema).max(TOLD_ERRORS_MAX),
    /** Hosts connected to after all. */
    reached: z.array(z.string().min(1).max(512)).max(4).optional(),
  })
  .refine(({ told, reached = [] }) => told.length + reached.length > 0);

export function createToldErrorsHandler(deps: {
  keep: ToldErrorStore["keepByToken"];
  logger: StructuredLogger;
  token: string;
}): (request: Request) => Promise<Response> {
  const expected = hashToken(`Bearer ${deps.token}`);
  const problem = (status: number, code: ApiErrorCode, message: string) =>
    listenerProblem(deps.logger, status, code, message);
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
    let report: z.output<typeof reportSchema>;
    try {
      report = reportSchema.parse(JSON.parse(new TextDecoder().decode(bytes)));
    } catch {
      return problem(400, "BAD_REQUEST", "Not a report of told errors");
    }
    try {
      await deps.keep(
        hashToken(report.token),
        report.told,
        report.reached ?? [],
      );
    } catch (error) {
      deps.logger.warn("Told errors not kept", {
        // The name only: a driver's message can carry a statement's values.
        error: error instanceof Error ? error.name : "unknown",
      });
      return problem(503, "BACKEND_UNAVAILABLE", "The errors were not kept");
    }
    // Whether the token stood for an attempt: the proxy has no use for it.
    return new Response(null, { status: 204 });
  };
}
