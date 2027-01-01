import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import type { ApiErrorCode } from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type createApiConnectionRequestService,
  egressClientAddressOf,
  hashToken,
} from "@werft-ai/platform";
import { z } from "zod";
import { listenerProblem } from "../listener-problem.ts";
import { DNS_NAME } from "./egress-denials.ts";
import { exchangeIdOf } from "./headers.ts";

/**
 * Where the egress proxy asks about one request to an API connection's
 * address before it sends it on. An allow carries the values of the key
 * headers, so no line here holds a body, a path or a header.
 */
export const EGRESS_CONNECTION_REQUEST_PATH = "/connection-request";

const MAX_BODY_BYTES = 64 * 1024;
// Inside the proxy's five seconds, so a slow answer is a 503 it can read.
const ANSWER_DEADLINE_MS = 4_000;

const questionSchema = z
  .object({
    token: z.string().min(1).max(512),
    client: z.string().max(64),
    host: z.string().refine((host) => isIP(host) !== 0 || DNS_NAME.test(host)),
    port: z.number().int().min(1).max(65_535),
    methods: z.array(z.string().max(64)).min(1).max(8),
    path: z.string(),
    raw_path: z.string(),
    recorded_path: z.string(),
    headers: z.record(z.string(), z.string()),
    /** No allow among the address's rules takes it, as the proxy judged. */
    beyond_rules: z.literal(true).optional(),
  })
  .strict();

export function createEgressConnectionRequestHandler(deps: {
  answer: ReturnType<typeof createApiConnectionRequestService>;
  logger: StructuredLogger;
  token: string;
  deadlineMs?: number;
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
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) {
      return problem(413, "PAYLOAD_TOO_LARGE", "Request body is too large");
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return problem(400, "BAD_REQUEST", "Body is not JSON");
    }
    const parsed = questionSchema.safeParse(body);
    const client = parsed.success
      ? egressClientAddressOf(parsed.data.client)
      : null;
    if (!parsed.success || client === null) {
      return problem(400, "BAD_REQUEST", "Not a connection request");
    }
    const { token, host, port, methods, path, headers } = parsed.data;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("the answer took too long")),
        deps.deadlineMs ?? ANSWER_DEADLINE_MS,
      );
    });
    try {
      const answer = await Promise.race([
        deps.answer({
          tokenHash: hashToken(token),
          client,
          exchangeId: exchangeIdOf(request),
          host,
          port,
          methods,
          path,
          rawPath: parsed.data.raw_path,
          recordedPath: parsed.data.recorded_path,
          headers,
          beyondRules: parsed.data.beyond_rules === true,
        }),
        late,
      ]);
      deps.logger.info("Connection request answered", {
        host,
        port,
        decision: answer.decision,
        ...(answer.decision === "deny" ? { reason: answer.reason } : {}),
      });
      return Response.json(answer);
    } catch (error) {
      deps.logger.warn("Connection request not answered", {
        host,
        port,
        // The name only: a driver's message can carry a statement's values.
        error: error instanceof Error ? error.name : "unknown",
      });
      return listenerProblem(
        deps.logger,
        503,
        "BACKEND_UNAVAILABLE",
        "The request could not be recorded or its key read",
        { "retry-after": "1" },
      );
    } finally {
      clearTimeout(timer);
    }
  };
}
