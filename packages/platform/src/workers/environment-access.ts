import { API_ERROR_DEFINITIONS } from "@werft-ai/contracts/errors";
import { isWireValue } from "@werft-ai/system";
import { repositoryUpstreamOf, type SessionCatalog } from "../catalog/index.ts";
import {
  type EnvironmentRunStore,
  environmentOfKey,
  environmentScope,
  type PreparationRun,
} from "../environments/index.ts";
import { isGitHubNpmTarball } from "../github/index.ts";
import type { GitHubEnvironmentReadGate } from "../github/ports/github-gate.ts";
import { hashToken } from "../token-hash.ts";
import { forgeFailed, forgeUnavailable, moved } from "./catalog-refusals.ts";
import { PUBLIC_ROUTE_ORIGINS, publicOriginOf } from "./package-registries.ts";
import {
  createUpstreamMarking,
  proxyReads,
  publicRegistry,
  type UpstreamMarkingDeps,
} from "./private-upstream.ts";
import type { WorkerGateway } from "./worker-gateway.ts";
import type { EgressGrant } from "./worker-gateway-egress-record.ts";
import {
  WorkerGatewayError,
  type WorkerGatewayStatus,
} from "./worker-gateway-heartbeat.ts";

type Gateway = Pick<
  WorkerGateway,
  "authorizeEgress" | "authorizeObjectAccess" | "authorizePackagesEgress"
>;
type Asked<Call extends keyof Gateway> = Parameters<Gateway[Call]>[0];

const refused = (
  message: string,
  code: "FORBIDDEN" | "UNAUTHORIZED" = "FORBIDDEN",
) =>
  new WorkerGatewayError(
    API_ERROR_DEFINITIONS[code].status as WorkerGatewayStatus,
    code,
    message,
  );

/** The preparation an S3 request line, `/<bucket>/<key>?<query>`, is about. */
const environmentOfTarget = (target: string) =>
  environmentOfKey(target.replace(/^\/[^/]*\//, ""));

/**
 * The gateway's grants, with those of a repository's preparation beside them.
 * A preparation has no session and no person: its one token reaches the
 * public package registries, its own repository until that is fetched, and
 * the one place its file goes. Nothing else the gateway grants knows it.
 * A session reads a preparation's file only while it may start from it, and
 * writes none.
 */
export function environmentGrants(
  gateway: Gateway,
  deps: UpstreamMarkingDeps & {
    runs: Pick<EnvironmentRunStore, "run">;
    /** Whether the attempt may start from this preparation now. */
    mayRead(of: {
      sessionId: string;
      attemptId: string;
      environmentId: string;
    }): Promise<boolean>;
    catalog: SessionCatalog;
    github: GitHubEnvironmentReadGate;
    minReleaseAgeDays(): Promise<number>;
  },
) {
  const { marked, heldPublic } = createUpstreamMarking(deps);

  /** Null for a token of anything else. */
  async function runOf(token: string): Promise<PreparationRun | null> {
    if (!isWireValue("environmentToken", token)) return null;
    const run = await deps.runs.run(hashToken(token));
    if (run === null) {
      throw refused("The preparation has ended", "UNAUTHORIZED");
    }
    return run;
  }
  const asIts = ({ id }: PreparationRun) => ({
    session_id: id,
    attempt_id: id,
  });

  async function repositoryOf(
    run: PreparationRun,
    request: Asked<"authorizeEgress">,
  ): Promise<EgressGrant> {
    if (
      request.purpose !== "repository" ||
      request.push === true ||
      (request.repository_id ?? run.repositoryId) !== run.repositoryId
    ) {
      throw refused("A preparation reaches its own repository, to read it");
    }
    if (run.fetched) {
      throw refused("The preparation has fetched its repository already");
    }
    const { workspaceId, repositoryId } = run;
    const credential = await deps.github
      .environmentRead({ workspaceId, repositoryId })
      .catch(forgeFailed);
    if (credential === null) forgeUnavailable();
    const entry = Object.hasOwn(deps.catalog.repositories, repositoryId)
      ? deps.catalog.repositories[repositoryId]
      : undefined;
    if (entry === undefined) moved("preparation's repository");
    const upstream = repositoryUpstreamOf(entry, credential);
    const proxy = proxyReads(request);
    return {
      ...asIts(run),
      upstream: proxy.routes
        ? await marked(upstream, entry.network, proxy)
        : upstream,
    };
  }

  async function packagesOf(
    run: PreparationRun,
    request: Asked<"authorizePackagesEgress">,
  ): Promise<EgressGrant> {
    if (
      !Object.hasOwn(PUBLIC_ROUTE_ORIGINS, request.registry) ||
      (request.registry === "npm" &&
        request.path !== undefined &&
        isGitHubNpmTarball(request.path))
    ) {
      throw refused("A preparation reaches public packages only");
    }
    const upstream = await publicRegistry(
      publicOriginOf(request),
      proxyReads(request),
      deps.privateUpstream,
    );
    if (typeof upstream !== "object") return heldPublic(upstream, undefined);
    const days = await deps.minReleaseAgeDays();
    return {
      ...asIts(run),
      upstream,
      ...(days > 0 ? { min_release_age_days: days } : {}),
    };
  }

  return {
    async authorizeEgress(
      request: Asked<"authorizeEgress">,
    ): Promise<EgressGrant> {
      const run = await runOf(request.token);
      return run === null
        ? gateway.authorizeEgress(request)
        : repositoryOf(run, request);
    },
    async authorizePackagesEgress(
      request: Asked<"authorizePackagesEgress">,
    ): Promise<EgressGrant> {
      const run = await runOf(request.token);
      return run === null
        ? gateway.authorizePackagesEgress(request)
        : packagesOf(run, request);
    },
    async authorizeObjectAccess({
      token,
      request,
    }: Asked<"authorizeObjectAccess"> & {
      request: { method: string; target: string };
    }): ReturnType<Gateway["authorizeObjectAccess"]> {
      const run = await runOf(token);
      if (run !== null)
        return { ...asIts(run), scope: environmentScope(run.id) };
      const access = await gateway.authorizeObjectAccess({ token });
      const environmentId = environmentOfTarget(request.target);
      if (environmentId === null) return access;
      if (
        !["GET", "HEAD"].includes(request.method) ||
        !(await deps.mayRead({
          sessionId: access.session_id,
          attemptId: access.attempt_id,
          environmentId,
        }))
      ) {
        throw refused("The session does not start from that preparation");
      }
      return { ...access, scope: environmentScope(environmentId) };
    },
  };
}
