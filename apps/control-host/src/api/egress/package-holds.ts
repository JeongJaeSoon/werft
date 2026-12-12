import { timingSafeEqual } from "node:crypto";
import type { StructuredLogger } from "@werft-ai/observability";
import { hashToken } from "@werft-ai/platform";
import { z } from "zod";

/**
 * Where the egress proxy reports a download its packages route refused for
 * its release's age, with the packages token the refused request carried.
 * On the authorizer's listener, behind the proxy's own bearer.
 */
export const PACKAGE_HOLDS_PATH = "/package-holds";

const MAX_BODY_BYTES = 4096;

const reportSchema = z
  .object({
    token: z.string().min(1).max(512),
    registry: z.enum(["npm", "rubygems", "go"]),
    // npm's own limit on a name; a Go module path is shorter in practice.
    package: z.string().min(1).max(512),
    version: z.string().min(1).max(256),
    published_at: z.iso.datetime(),
    min_release_age_days: z.number().int().min(1).max(3650),
  })
  .strict();

export type PackageHoldReport = {
  tokenHash: Uint8Array;
  registry: "npm" | "rubygems" | "go";
  package: string;
  version: string;
  publishedAt: Date;
  minReleaseAgeDays: number;
};

export type PackageHoldRecorder = (
  report: PackageHoldReport,
) => Promise<{ outcome: string }>;

/** The authorizer's listener, with the hold path taken off the front. */
export function routePackageHolds(
  holds: (request: Request) => Promise<Response>,
  rest: (request: Request) => Promise<Response>,
): (request: Request) => Promise<Response> {
  return (request) =>
    new URL(request.url).pathname === PACKAGE_HOLDS_PATH
      ? holds(request)
      : rest(request);
}

function problem(status: number, code: string, message: string): Response {
  return Response.json({ error: { code, message } }, { status });
}

export function createPackageHoldHandler(deps: {
  record: PackageHoldRecorder;
  logger: StructuredLogger;
  token: string;
}): (request: Request) => Promise<Response> {
  const expected = hashToken(`Bearer ${deps.token}`);
  return async (request) => {
    if (request.method !== "POST") {
      return problem(405, "METHOD_NOT_ALLOWED", "Only POST is served here");
    }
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
      return problem(400, "VALIDATION_ERROR", "Body is not JSON");
    }
    const parsed = reportSchema.safeParse(body);
    if (!parsed.success) {
      return problem(400, "VALIDATION_ERROR", "Not a package hold report");
    }
    const report = parsed.data;
    const what = {
      registry: report.registry,
      package: report.package,
      version: report.version,
    };
    try {
      const { outcome } = await deps.record({
        tokenHash: hashToken(report.token),
        registry: report.registry,
        package: report.package,
        version: report.version,
        publishedAt: new Date(report.published_at),
        minReleaseAgeDays: report.min_release_age_days,
      });
      deps.logger.info("Package hold reported", { ...what, outcome });
    } catch (error) {
      deps.logger.warn("Package hold not recorded", {
        ...what,
        error: error instanceof Error ? error.message : String(error),
      });
      return problem(503, "STORAGE_UNAVAILABLE", "Hold not recorded");
    }
    return new Response(null, { status: 204 });
  };
}
