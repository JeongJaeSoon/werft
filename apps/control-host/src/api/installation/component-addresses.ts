import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import type { ApiErrorCode } from "@werft-ai/contracts";
import { MAX_REPORTED_ADDRESSES } from "@werft-ai/db/component-addresses";
import type { StructuredLogger } from "@werft-ai/observability";
import { type EnvironmentQuestion, hashToken } from "@werft-ai/platform";
import { z } from "zod";
import { listenerProblem } from "../listener-problem.ts";

/**
 * Where an egress proxy says what its own interface addresses are: every
 * one, on whatever network it is attached to. On the authorizer's listener,
 * behind the same bearer. What it sends is held off every upstream
 * registered as on the internal network and is read for nothing else: no
 * address is allowed, dialled or listed because a report named it. The
 * instance id a report comes under is written to its row and nowhere else:
 * no answer and no log line carries one. A proxy on its way out sends one
 * last report with `stopped`: its addresses stay held off, and its row no
 * longer stands for whatever answers at them next.
 */
export const COMPONENT_ADDRESSES_PATH = "/component-addresses";

const MAX_BODY_BYTES = 64 * 1024;

const reportSchema = z
  .object({
    // The reporting process's own, made at its start.
    instance: z.string().uuid(),
    addresses: z
      .array(z.string().refine((address) => isIP(address) !== 0))
      .max(MAX_REPORTED_ADDRESSES),
    // Never false: a proxy that is running leaves it out.
    stopped: z.literal(true).optional(),
  })
  .strict();

/** The authorizer's listener, with the report path taken off the front. */
export function routeComponentAddresses(
  addresses: (request: Request) => Promise<Response>,
  rest: (request: Request) => Promise<Response>,
): (request: Request) => Promise<Response> {
  return (request) =>
    new URL(request.url).pathname === COMPONENT_ADDRESSES_PATH
      ? addresses(request)
      : rest(request);
}

export function createComponentAddressHandler(deps: {
  /**
   * False when the instance id is another component's, or when a stop
   * found no row of the proxy's under it.
   */
  record: (report: {
    instanceId: string;
    addresses: readonly string[];
    stopped?: true;
  }) => Promise<boolean>;
  /** What the proxy has yet to say of a preparation, put in its answer. */
  asked?: (instanceId: string) => Promise<EnvironmentQuestion | null>;
  logger: StructuredLogger;
  token: string;
}): (request: Request) => Promise<Response> {
  const expected = hashToken(`Bearer ${deps.token}`);
  const problem = (status: number, code: ApiErrorCode, message: string) =>
    listenerProblem(deps.logger, status, code, message);
  return async (request) => {
    if (request.method !== "POST") {
      return problem(405, "BAD_REQUEST", "Reports are POSTed");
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
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (!Number.isFinite(declared) || declared > MAX_BODY_BYTES) {
      return problem(413, "PAYLOAD_TOO_LARGE", "Request body is too large");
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
    const parsed = reportSchema.safeParse(body);
    if (!parsed.success) {
      return problem(400, "BAD_REQUEST", "Not an address report");
    }
    const { instance, addresses, stopped } = parsed.data;
    let taken: boolean;
    try {
      taken = await deps.record({
        instanceId: instance,
        addresses,
        ...(stopped === true ? { stopped } : {}),
      });
    } catch (error) {
      // The name alone: a failed query's message spells out what it was
      // given, the instance id among it.
      deps.logger.warn("Component addresses not recorded", {
        error: error instanceof Error ? error.name : "error",
      });
      return problem(503, "BACKEND_UNAVAILABLE", "Report not recorded");
    }
    if (!taken) {
      // The id stays out of the log, as out of every answer: it is what
      // confines a row to the process that wrote it.
      deps.logger.warn(
        stopped === true
          ? "Component stop for an instance id with no row of the proxy's"
          : "Component address report under another component's instance id",
        {},
      );
      return problem(409, "ALREADY_EXISTS", "The instance id is not a proxy's");
    }
    // The report stands whatever comes of this: it is asked at the next one.
    const question =
      stopped === true
        ? null
        : await deps.asked?.(instance).catch((error: unknown) => {
            deps.logger.warn("Environment question not read", {
              error: error instanceof Error ? error.name : "error",
            });
            return null;
          });
    return question == null
      ? new Response(null, { status: 204 })
      : Response.json({
          environment: {
            id: question.id,
            client: question.client,
            for_ms: question.forMs,
            ended_ms: question.endedMs,
          },
        });
  };
}
