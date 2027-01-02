import type { ApiErrorCode } from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type DefaultBranchVersion,
  EARLY_PACKAGE_WAYS,
  hashToken,
  type PackageAllowance,
  type PackageHoldReport,
  type PackageInstall,
  type PackedAdvisoryList,
} from "@werft-ai/platform";
import { z } from "zod";
import { type ProxyToken, proxyBearer } from "../../egress/proxy-bearer.ts";
import { listenerProblem } from "../../listener-problem.ts";

/**
 * What the egress proxy's packages route asks of the server and tells it, on
 * the authorizer's listener behind the proxy's own bearer. A report carries
 * the packages token of the request it is about.
 */
export const PACKAGE_SECURITY_PATHS = {
  /** A download it refused, for its release's age or as malicious. */
  holds: "/package-holds",
  installs: "/package-installs",
  /** The list of known-malicious packages it judges by. */
  advisories: "/package-advisories",
  /** The list of the tool versions it hands out files of. */
  toolVersions: "/tool-versions",
  /** The list of the files it knows beside the packages. */
  fetchedFiles: "/fetched-files",
  /** The versions the session's default branches already hold. */
  defaultBranch: "/default-branch-versions",
  /** The refused versions an owner of the session's workspace let in. */
  allowances: "/package-allowances",
} as const;

/** The most versions one report names; the proxy splits a longer one. */
const INSTALLS_PER_REPORT = 500;

const token = z.string().min(1).max(512);
const version = {
  registry: z.enum(["npm", "rubygems", "go", "pypi", "crates", "maven"]),
  // npm's own limit on a name; a Go module path is shorter in practice.
  package: z.string().min(1).max(512),
  version: z.string().min(1).max(256),
};
const holdSchema = z.union([
  z
    .object({
      token,
      ...version,
      published_at: z.iso.datetime().nullable(),
      min_release_age_days: z.number().int().min(1).max(3650),
    })
    .strict(),
  z
    .object({
      token,
      ...version,
      reason: z.literal("known_malware"),
      advisory_id: z.string().min(1).max(128),
    })
    .strict(),
]);
const installsSchema = z
  .object({
    token,
    packages: z
      .array(
        z
          .object({ ...version, early: z.enum(EARLY_PACKAGE_WAYS).optional() })
          .strict(),
      )
      .min(1)
      .max(INSTALLS_PER_REPORT),
  })
  .strict();
const tokenSchema = z.object({ token }).strict();

type PublishedListReader = (
  held: string | null,
) => Promise<PackedAdvisoryList | "unchanged" | null>;

export type PackageSecurityDeps = {
  recordHold(report: PackageHoldReport): Promise<{ outcome: string }>;
  recordInstalls(report: {
    tokenHash: Uint8Array;
    packages: PackageInstall[];
  }): Promise<{ outcome: string }>;
  /** `held` is the sha256 of the list the proxy has. */
  advisories: PublishedListReader;
  toolVersions: PublishedListReader;
  fetchedFiles: PublishedListReader;
  /** Null when they cannot be told: the proxy then asks again. */
  defaultBranchVersions(
    tokenHash: Uint8Array,
  ): Promise<readonly DefaultBranchVersion[] | null>;
  allowances(tokenHash: Uint8Array): Promise<readonly PackageAllowance[]>;
  /** Told of each download of a known-malicious version kept as refused. */
  blocked(): void;
  logger: StructuredLogger;
  token: ProxyToken;
};

/** The authorizer's listener, with these paths taken off the front. */
export function routePackageSecurity(
  deps: PackageSecurityDeps,
  rest: (request: Request) => Promise<Response>,
): (request: Request) => Promise<Response> {
  const { logger } = deps;
  const fromProxy = proxyBearer(deps.token);
  const problem = (status: number, code: ApiErrorCode, message: string) =>
    listenerProblem(logger, status, code, message);

  async function bodyOf<T>(
    request: Request,
    schema: z.ZodType<T>,
    maxBytes: number,
  ): Promise<{ body: T } | { refusal: Response }> {
    const tooLarge = () => ({
      refusal: problem(413, "PAYLOAD_TOO_LARGE", "Request body is too large"),
    });
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (!Number.isFinite(declared) || declared > maxBytes) return tooLarge();
    const text = await request.text();
    if (text.length > maxBytes) return tooLarge();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return { refusal: problem(400, "BAD_REQUEST", "Body is not JSON") };
    }
    const parsed = schema.safeParse(json);
    return parsed.success
      ? { body: parsed.data }
      : {
          refusal: problem(400, "BAD_REQUEST", "Not a report this route takes"),
        };
  }

  async function holds(request: Request): Promise<Response> {
    const read = await bodyOf(request, holdSchema, 4096);
    if ("refusal" in read) return read.refusal;
    const { body } = read;
    const what = {
      registry: body.registry,
      package: body.package,
      version: body.version,
    };
    const { outcome } = await deps.recordHold({
      tokenHash: hashToken(body.token),
      ...what,
      ...("advisory_id" in body
        ? { advisoryId: body.advisory_id }
        : {
            publishedAt:
              body.published_at === null ? null : new Date(body.published_at),
            minReleaseAgeDays: body.min_release_age_days,
          }),
    });
    if ("advisory_id" in body && outcome === "recorded") deps.blocked();
    logger.info("Package hold reported", { ...what, outcome });
    return new Response(null, { status: 204 });
  }

  async function installs(request: Request): Promise<Response> {
    const read = await bodyOf(request, installsSchema, 1024 * 1024);
    if ("refusal" in read) return read.refusal;
    const { token, packages } = read.body;
    const { outcome } = await deps.recordInstalls({
      tokenHash: hashToken(token),
      packages: packages.map(({ early = null, ...taken }) => ({
        ...taken,
        early,
      })),
    });
    logger.info("Package installs reported", {
      packages: packages.length,
      outcome,
    });
    return new Response(null, { status: 204 });
  }

  const publishedList =
    (read: PublishedListReader) =>
    async (request: Request): Promise<Response> => {
      const held = request.headers.get("if-none-match")?.replaceAll('"', "");
      const list = await read(held ?? null);
      if (list === null) return new Response(null, { status: 204 });
      if (list === "unchanged") return new Response(null, { status: 304 });
      return new Response(new Uint8Array(list.content), {
        headers: {
          "content-type": "application/octet-stream",
          etag: `"${list.sha256}"`,
        },
      });
    };

  async function defaultBranch(request: Request): Promise<Response> {
    const read = await bodyOf(request, tokenSchema, 4096);
    if ("refusal" in read) return read.refusal;
    const versions = await deps.defaultBranchVersions(
      hashToken(read.body.token),
    );
    if (versions === null) {
      return problem(503, "BACKEND_UNAVAILABLE", "Lockfiles not read");
    }
    return Response.json({
      versions: versions.map(({ ecosystem, name, version, hashes }) => [
        ecosystem,
        name,
        version,
        hashes,
      ]),
    });
  }

  async function allowances(request: Request): Promise<Response> {
    const read = await bodyOf(request, tokenSchema, 4096);
    if ("refusal" in read) return read.refusal;
    return Response.json({
      allowances: await deps.allowances(hashToken(read.body.token)),
    });
  }

  const routes = new Map<
    string,
    { method: string; answer: (request: Request) => Promise<Response> }
  >([
    [PACKAGE_SECURITY_PATHS.holds, { method: "POST", answer: holds }],
    [PACKAGE_SECURITY_PATHS.installs, { method: "POST", answer: installs }],
    [
      PACKAGE_SECURITY_PATHS.advisories,
      { method: "GET", answer: publishedList(deps.advisories) },
    ],
    [
      PACKAGE_SECURITY_PATHS.toolVersions,
      { method: "GET", answer: publishedList(deps.toolVersions) },
    ],
    [
      PACKAGE_SECURITY_PATHS.fetchedFiles,
      { method: "GET", answer: publishedList(deps.fetchedFiles) },
    ],
    [
      PACKAGE_SECURITY_PATHS.defaultBranch,
      { method: "POST", answer: defaultBranch },
    ],
    [PACKAGE_SECURITY_PATHS.allowances, { method: "POST", answer: allowances }],
  ]);

  return async (request) => {
    const path = new URL(request.url).pathname;
    const route = routes.get(path);
    if (route === undefined) return rest(request);
    if (request.method !== route.method) {
      return problem(405, "BAD_REQUEST", `Only ${route.method} is served here`);
    }
    if (!fromProxy(request)) {
      return problem(401, "UNAUTHORIZED", "Egress authorizer token required");
    }
    try {
      return await route.answer(request);
    } catch (error) {
      logger.warn("Package report not answered", { path, error });
      return problem(503, "BACKEND_UNAVAILABLE", "Not answered; ask again");
    }
  };
}
