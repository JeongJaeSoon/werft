import {
  ENVIRONMENT_BUILD_ROUTES,
  REQUEST_BODY_MAX_BYTES,
} from "@werft-ai/contracts";
import {
  type EgressTrustSource,
  type EnvironmentRunStore,
  environmentObjectKey,
  hashToken,
  type SessionCatalog,
  SessionServiceError,
  trustOnWire,
} from "@werft-ai/platform";
import { sanitizeText, storable } from "@werft-ai/system";
import type { Context } from "hono";
import { type ApiRouter, jsonWithSchema, parseJsonBody } from "../../app.ts";
import { bearerToken, WORKER_ROUTE_PREFIX } from "./worker.ts";

const ended = () =>
  new SessionServiceError("UNAUTHORIZED", "The preparation has ended");

/**
 * The calls of a worker that prepares a repository. A session's token opens
 * none of them, and the token they give opens no call of a session's.
 */
export function registerEnvironmentBuildRoutes(
  router: ApiRouter,
  {
    runs,
    catalog,
    trusted,
  }: {
    runs: Pick<EnvironmentRunStore, "claim" | "fetched" | "finish">;
    catalog: Pick<SessionCatalog, "repositories">;
    /** The authorities the egress proxy reads an https download under. */
    trusted: EgressTrustSource["trusted"];
  },
) {
  const claim = ENVIRONMENT_BUILD_ROUTES["/environment-build/claim"];
  const fetched = ENVIRONMENT_BUILD_ROUTES["/environment-build/fetched"];
  const finish = ENVIRONMENT_BUILD_ROUTES["/environment-build/finish"];
  const hashOf = (context: Context) => {
    const token = bearerToken(context.req.header("Authorization"));
    if (token === null) throw ended();
    return hashToken(token);
  };

  router.post(
    `${WORKER_ROUTE_PREFIX}/environment-build/claim`,
    async (context) => {
      // Before the claim, which is given once.
      const trust = await trusted();
      const run = await runs.claim(hashOf(context));
      const entry = run && catalog.repositories[run.repositoryId];
      if (!run || !entry) throw ended();
      return jsonWithSchema(context, claim.response, {
        token: run.token,
        egress_trace_id: run.traceId,
        object_key: environmentObjectKey(run.id),
        repository: {
          id: run.repositoryId,
          url: entry.url,
          branch: entry.branch,
          commit: run.commitSha,
        },
        commands: [...run.plan.commands],
        env: { ...run.plan.env },
        // A worker of an earlier release knows no such field.
        ...(run.ruled && trust.length > 0
          ? { egress_trust: trustOnWire(trust) }
          : {}),
      });
    },
  );

  router.post(
    `${WORKER_ROUTE_PREFIX}/environment-build/fetched`,
    async (context) => {
      if (!(await runs.fetched(hashOf(context)))) throw ended();
      return jsonWithSchema(context, fetched.response, {});
    },
  );

  router.post(
    `${WORKER_ROUTE_PREFIX}/environment-build/finish`,
    async (context) => {
      const token = hashOf(context);
      const { log, arch, made, at, exit_code } = await parseJsonBody(
        context,
        finish.request,
        REQUEST_BODY_MAX_BYTES,
        storable,
      );
      const taken = await runs.finish(token, {
        // What a command printed is anyone's text, and managers read it.
        log: sanitizeText(log),
        arch,
        ...(made === undefined
          ? { kind: "failed", at, exitCode: exit_code }
          : { kind: "made", ...made }),
      });
      if (!taken) throw ended();
      return jsonWithSchema(context, finish.response, {});
    },
  );
}
