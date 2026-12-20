import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import type { ApiErrorCode } from "@werft-ai/contracts";
import {
  EGRESS_ACCESS_ROUTES,
  type EgressAccessBatch,
  type EgressAccessBatchOutcome,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import { hashToken } from "@werft-ai/platform";
import { z } from "zod";
import { listenerProblem } from "../listener-problem.ts";
import { DNS_NAME } from "./egress-denials.ts";
import { readAtMost } from "./http.ts";

/**
 * Where the egress proxy sends what it counted since its last batch: per
 * token, route and address, the connections and bytes. On the authorizer's
 * listener, behind the proxy's bearer; no worker's port has it, so a worker
 * cannot add to, or invent, an access log row.
 */
export const EGRESS_ACCESSES_PATH = "/egress-accesses";

// The proxy cuts a batch into requests that fit; a longer body is not one.
const MAX_BODY_BYTES = 64 * 1024;
// A slow database answers 503 and the proxy sends the batch again. One that
// was added after all is answered 204 then, so the late write is harmless.
const ANSWER_DEADLINE_MS = 4_000;

const tallySchema = z
  .object({
    /** sha256 of the token the proxy read off the request, hex. */
    token_hash: z.hex().length(64),
    route: z.enum(EGRESS_ACCESS_ROUTES),
    // The repository's catalog id or the registry's name; a forward tally and
    // a repository tally of the session's own repository carry none.
    route_ref: z.string().min(1).max(128).nullable(),
    // A name or an address literal, as the proxy normalized it: no path,
    // query or userinfo can ride in it.
    host: z.string().refine((host) => isIP(host) !== 0 || DNS_NAME.test(host)),
    port: z.number().int().min(1).max(65_535),
    network: z.enum(["public", "private"]),
    connections: z.number().int().nonnegative(),
    bytes_sent: z.number().int().nonnegative(),
    bytes_received: z.number().int().nonnegative(),
  })
  .strict();

const batchSchema = z
  .object({
    instance_id: z.uuid(),
    sequence: z.number().int().nonnegative(),
    tallies: z.array(tallySchema),
  })
  .strict();

export function createEgressAccessHandler(deps: {
  add: (batch: EgressAccessBatch) => Promise<EgressAccessBatchOutcome>;
  logger: StructuredLogger;
  token: string;
  deadlineMs?: number;
}): (request: Request) => Promise<Response> {
  const expected = hashToken(`Bearer ${deps.token}`);
  const deadlineMs = deps.deadlineMs ?? ANSWER_DEADLINE_MS;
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
      return problem(400, "BAD_REQUEST", "Not an egress access batch");
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("the answer took too long")),
        deadlineMs,
      );
    });
    try {
      const outcome = await Promise.race([
        deps.add({
          instanceId: batch.instance_id,
          sequence: batch.sequence,
          tallies: batch.tallies.map((tally) => ({
            tokenHash: Buffer.from(tally.token_hash, "hex"),
            route: tally.route,
            routeRef: tally.route_ref,
            host: tally.host,
            port: tally.port,
            network: tally.network,
            connections: tally.connections,
            bytesSent: tally.bytes_sent,
            bytesReceived: tally.bytes_received,
          })),
        }),
        late,
      ]);
      // Never a token, a host or a count: how many tallies went unplaced is
      // what an operator looks for when a proxy reports tokens nobody holds.
      deps.logger.info("Egress access batch answered", {
        instance_id: batch.instance_id,
        sequence: batch.sequence,
        ...outcome,
      });
    } catch (error) {
      deps.logger.warn("Egress access batch not added", {
        instance_id: batch.instance_id,
        sequence: batch.sequence,
        error: String(error),
      });
      return problem(
        503,
        "BACKEND_UNAVAILABLE",
        "The batch could not be added",
        { "retry-after": "1" },
      );
    } finally {
      clearTimeout(timer);
    }
    return new Response(null, { status: 204 });
  };
}
