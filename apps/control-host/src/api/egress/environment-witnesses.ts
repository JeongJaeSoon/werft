import { timingSafeEqual } from "node:crypto";
import type { ApiErrorCode } from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import { type EnvironmentWitness, hashToken } from "@werft-ai/platform";
import { z } from "zod";
import { listenerProblem } from "../listener-problem.ts";
import { readAtMost } from "./http.ts";

/**
 * Where an egress proxy says what it refused while a repository was prepared,
 * asked for with the answer to its address report. On the authorizer's
 * listener behind the proxy's bearer, which no worker's port has: what was
 * made is kept on this word and not on its worker's.
 */
export const ENVIRONMENT_WITNESSES_PATH = "/environment-witnesses";

const MAX_BODY_BYTES = 64 * 1024;

const witnessSchema = z.strictObject({
  id: z.uuid(),
  // The reporting process's own, as its address reports carry it.
  instance: z.uuid(),
  complete: z.boolean(),
  hosts: z.array(z.string().min(1).max(253)).max(100),
  refused: z.boolean(),
});

export function routeEnvironmentWitnesses(
  deps: {
    witnessed(proxy: string, witness: EnvironmentWitness): Promise<void>;
    logger: StructuredLogger;
    token: string;
  },
  rest: (request: Request) => Promise<Response>,
): (request: Request) => Promise<Response> {
  const expected = hashToken(`Bearer ${deps.token}`);
  const problem = (status: number, code: ApiErrorCode, message: string) =>
    listenerProblem(deps.logger, status, code, message);
  return async (request) => {
    if (new URL(request.url).pathname !== ENVIRONMENT_WITNESSES_PATH) {
      return rest(request);
    }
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
    let read: z.output<typeof witnessSchema>;
    try {
      read = witnessSchema.parse(JSON.parse(new TextDecoder().decode(bytes)));
    } catch {
      return problem(400, "BAD_REQUEST", "Not a witness of a preparation");
    }
    const { instance, ...witness } = read;
    try {
      await deps.witnessed(instance, witness);
    } catch (error) {
      deps.logger.warn("Environment witness not recorded", {
        // The name only: a driver's message can carry a statement's values.
        error: error instanceof Error ? error.name : "unknown",
      });
      return problem(503, "BACKEND_UNAVAILABLE", "Witness not recorded");
    }
    return new Response(null, { status: 204 });
  };
}
