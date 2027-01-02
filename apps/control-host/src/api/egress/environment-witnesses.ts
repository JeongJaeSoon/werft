import type { ApiErrorCode } from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import type { EnvironmentFile, EnvironmentWitness } from "@werft-ai/platform";
import { z } from "zod";
import { listenerProblem } from "../listener-problem.ts";
import { readAtMost } from "./http.ts";
import { type ProxyToken, proxyBearer } from "./proxy-bearer.ts";

/**
 * Where an egress proxy says what it saw and refused while a repository was
 * prepared, asked for with the answer to its address report, and where it asks
 * what a session is to start from, to download it again. On the authorizer's
 * listener behind the proxy's bearer, which no worker's port has: what was
 * made is kept, and started from, on this word and not on a worker's.
 */
export const ENVIRONMENT_PROXY_PATHS = {
  witnesses: "/environment-witnesses",
  /** What it saw, in as many reports as it takes, before its witness. */
  files: "/environment-files",
  comparisons: "/environment-comparisons",
} as const;

const MAX_BODY_BYTES = 4 * 1024 * 1024;

const witnessSchema = z.strictObject({
  id: z.uuid(),
  // The reporting process's own, as its address reports carry it.
  instance: z.uuid(),
  complete: z.boolean(),
  hosts: z.array(z.string().min(1).max(253)).max(100),
  refused: z.boolean(),
});

const address = z.url({ protocol: /^https?$/ }).max(32 * 1024);
const header = z
  .string()
  .max(32 * 1024)
  .nullable();
const fileSchema = z.strictObject({
  verdict: z.enum(["listed", "compared", "unverified", "blocked"]),
  reason: z.enum(["withdrawn", "differs"]).nullable(),
  method: z.string().min(1).max(64),
  url: address,
  userAgent: header,
  accept: header,
  status: z.int().nullable(),
  location: address.nullable(),
  told: header,
  sha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
}) satisfies z.ZodType<EnvironmentFile>;
const filesSchema = z.strictObject({
  id: z.uuid(),
  instance: z.uuid(),
  files: z.array(fileSchema).max(500),
});
const comparisonSchema = z.strictObject({
  id: z.uuid(),
  /** The egress trace ID of the session that is to start from it. */
  token: z.string().min(1).max(512),
  client: z.string().min(1).max(64),
  /** What came again was something else. */
  differs: z.literal(true).optional(),
});

export type EnvironmentComparison = {
  /** Null for what the token's session does not start from. */
  comparison(
    of: Omit<z.output<typeof comparisonSchema>, "differs">,
  ): Promise<{ files: EnvironmentFile[]; withinMs: number } | null>;
  differs(
    of: Omit<z.output<typeof comparisonSchema>, "differs">,
  ): Promise<boolean>;
};

export function routeEnvironmentWitnesses(
  deps: EnvironmentComparison & {
    witnessed(proxy: string, witness: EnvironmentWitness): Promise<void>;
    sawFiles(
      proxy: string,
      id: string,
      files: readonly EnvironmentFile[],
    ): Promise<boolean>;
    logger: StructuredLogger;
    token: ProxyToken;
  },
  rest: (request: Request) => Promise<Response>,
): (request: Request) => Promise<Response> {
  const fromProxy = proxyBearer(deps.token);
  const problem = (status: number, code: ApiErrorCode, message: string) =>
    listenerProblem(deps.logger, status, code, message);
  const taken = () => new Response(null, { status: 204 });
  const gone = () => problem(404, "NOT_FOUND", "No such preparation");
  const routes: Record<string, (body: unknown) => Promise<Response>> = {
    async [ENVIRONMENT_PROXY_PATHS.witnesses](body) {
      const { instance, ...witness } = witnessSchema.parse(body);
      await deps.witnessed(instance, witness);
      return taken();
    },
    async [ENVIRONMENT_PROXY_PATHS.files](body) {
      const { instance, id, files } = filesSchema.parse(body);
      return (await deps.sawFiles(instance, id, files)) ? taken() : gone();
    },
    async [ENVIRONMENT_PROXY_PATHS.comparisons](body) {
      const { differs, ...of } = comparisonSchema.parse(body);
      if (differs) return (await deps.differs(of)) ? taken() : gone();
      const found = await deps.comparison(of);
      return found === null
        ? gone()
        : Response.json({ files: found.files, within_ms: found.withinMs });
    },
  };
  return async (request) => {
    const answer = routes[new URL(request.url).pathname];
    if (answer === undefined) return rest(request);
    if (request.method !== "POST") {
      return problem(405, "BAD_REQUEST", "POST only");
    }
    if (!fromProxy(request)) {
      return problem(401, "UNAUTHORIZED", "Egress authorizer token required");
    }
    const bytes = await readAtMost(request, MAX_BODY_BYTES);
    if (bytes === null) {
      return problem(413, "PAYLOAD_TOO_LARGE", "Request body is too large");
    }
    try {
      return await answer(JSON.parse(new TextDecoder().decode(bytes)));
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof z.ZodError) {
        return problem(400, "BAD_REQUEST", "Not a witness of a preparation");
      }
      deps.logger.warn("Environment witness not recorded", {
        // The name only: a driver's message can carry a statement's values.
        error: error instanceof Error ? error.name : "unknown",
      });
      return problem(503, "BACKEND_UNAVAILABLE", "Witness not recorded");
    }
  };
}
