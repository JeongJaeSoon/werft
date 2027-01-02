import {
  REQUEST_BODY_MAX_BYTES,
  WORKER_PROTOCOL_ROUTES,
  type WorkerProtocolRoute,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type WorkerGateway,
  WorkerGatewayError,
  type WorkerPrincipal,
} from "@werft-ai/platform";
import { storable } from "@werft-ai/system";
import type { Context } from "hono";
import type { z } from "zod";
import {
  ApiHttpError,
  type ApiRouter,
  callerLeftFields,
  jsonWithSchema,
  parseJsonBody,
  type StoragePressure,
} from "../../app.ts";
import { workerCallsOf } from "../../rate-limit.ts";
import { RequestTracing } from "../../request-tracing.ts";
import { rateLimited } from "../errors.ts";

export const WORKER_ROUTE_PREFIX = "/worker";
type Routes = typeof WORKER_PROTOCOL_ROUTES;

export function bearerToken(value: string | undefined): string | null {
  const match = value ? /^Bearer ([^\s]+)$/.exec(value) : null;
  return match?.[1] ?? null;
}

async function mapped<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof WorkerGatewayError) {
      const answer = new ApiHttpError(
        error.status,
        error.code,
        error.message,
        error.retryAfterSeconds,
        error.reasonCode === undefined
          ? null
          : { reason_code: error.reasonCode },
        error.retryCase,
      );
      // Left out of the answer; the app's error hook logs it.
      answer.cause = error.cause;
      throw answer;
    }
    throw error;
  }
}

/** Who may make a call: only the claim also takes a worker's own Pod. */
type CallerOf<P extends WorkerProtocolRoute> = P extends "/bootstrap-claim"
  ? Parameters<WorkerGateway["bootstrapClaim"]>[0]
  : WorkerPrincipal;

// Internal worker protocol. It never shares the /v1 API-key middleware: the
// bearer token here is a launch nonce or a worker Pod's own account token
// (bootstrapClaim only), or the session token bootstrapClaim issued. A
// session token must name the binding the body acts for (the gateway checks);
// a launch nonce must be the one the body claims with.
export function registerWorkerRoutes(
  router: ApiRouter,
  gateway: WorkerGateway,
  tracing = new RequestTracing(),
  // Where a call its caller left is noted, with the pool's counts.
  noted?: {
    logger: Pick<StructuredLogger, "info">;
    pressure?: StoragePressure;
  },
  calls = workerCallsOf(),
) {
  // Before the token is read from storage, so calls past the pace cost none.
  // A beat is never held back: the lease rests on it.
  router.use(`${WORKER_ROUTE_PREFIX}/*`, async (context, next) => {
    const token = bearerToken(context.req.header("Authorization"));
    if (
      token !== null &&
      !context.req.path.endsWith(`${WORKER_ROUTE_PREFIX}/heartbeat`)
    ) {
      const admitted = calls(token);
      if (!admitted.ok) {
        throw rateLimited(
          admitted.retryAfter * 1_000,
          "This session's worker is calling too often",
        );
      }
    }
    await next();
  });

  // The pool refused a request nobody waits on any more: its caller hung up
  // while the call stood in line. Not a storage outage, so no 503 and no
  // 5xx; any other failure, or one with the caller still there, is one.
  function leftByCaller(
    error: unknown,
    gone: AbortSignal,
    context: Context,
    since: number,
  ): boolean {
    const fields = callerLeftFields(error, gone, noted?.pressure);
    if (fields === null) return false;
    noted?.logger.info("Worker call left by its caller", {
      path: context.req.path,
      waited_ms: Date.now() - since,
      ...fields,
    });
    return true;
  }

  function call<P extends WorkerProtocolRoute>(
    path: P,
    handle: (
      principal: CallerOf<P>,
      body: z.infer<Routes[P]["request"]>,
      token: string | null,
      gone: AbortSignal,
      asked: boolean,
    ) => Promise<z.input<Routes[P]["response"]>>,
    // An answer from one statement that judges the token itself, asked
    // before anything else reads storage; null leaves the call to `handle`,
    // told it was asked.
    quiet?: (
      token: string | null,
      body: z.infer<Routes[P]["request"]>,
    ) => Promise<z.input<Routes[P]["response"]> | null>,
  ) {
    const { request, response } = WORKER_PROTOCOL_ROUTES[path];
    router.post(`${WORKER_ROUTE_PREFIX}${path}`, async (context) => {
      const entered = Date.now();
      const gone = context.req.raw.signal;
      // Rethrows unless the caller left; undefined then answers nobody.
      const orLeft = (error: unknown): undefined => {
        if (leftByCaller(error, gone, context, entered)) return undefined;
        throw error;
      };
      const token = bearerToken(context.req.header("Authorization"));
      const authenticate = () =>
        mapped(
          () =>
            (path === "/bootstrap-claim"
              ? gateway.authenticateClaim(token)
              : gateway.authenticate(token)) as Promise<CallerOf<P>>,
        );
      const first = quiet === undefined ? await authenticate() : undefined;
      // TypeScript widens the generic lookup to the union of every route.
      const body = (await parseJsonBody(
        context,
        request,
        REQUEST_BODY_MAX_BYTES,
        storable,
      ).catch(async (error: unknown) => {
        // A body that will not parse is refused after the token.
        if (first === undefined) await authenticate();
        throw error;
      })) as z.infer<Routes[P]["request"]>;
      // Not every request carries a scope (bootstrap-claim has none).
      const claimed: Record<string, unknown> =
        typeof body === "object" && body !== null ? body : {};
      if (quiet !== undefined) {
        const started = Date.now();
        const answered = await mapped(() => quiet(token, body)).catch(
          (error: unknown) => {
            // Only a token known to act for the session answers a stale
            // fence this way, so the refusal is traced as the fenced read's.
            if (error instanceof ApiHttpError && error.status === 409) {
              tracing.gatewayCallAnswered(context, claimed, started, 409);
            }
            return orLeft(error);
          },
        );
        if (answered === undefined) return context.body(null);
        if (answered !== null) {
          // Only now is the token known to act for the session the body names.
          tracing.gatewayCallAnswered(context, claimed, started, 200);
          return jsonWithSchema(context, response, answered);
        }
      }
      const principal = first ?? (await authenticate().catch(orLeft));
      if (principal === undefined) return context.body(null);
      // Only a call the token's own session acts for may join that turn's
      // trace; the gateway rejects a body naming another session below.
      const scope =
        principal.kind === "session" &&
        principal.sessionId === claimed.session_id
          ? claimed
          : {};
      return tracing.traceGatewayCall(context, scope, async () => {
        const result = await mapped(() =>
          handle(principal, body, token, gone, quiet !== undefined),
        ).catch((error: unknown) => {
          if (gone.aborted && error === gone.reason) return undefined;
          return orLeft(error);
        });
        // Its caller left, and the call stopped for it: nobody reads this.
        if (result === undefined) return context.body(null);
        return jsonWithSchema(context, response, result);
      });
    });
  }

  call("/bootstrap-claim", (principal, body, token) => {
    if (
      principal.kind === "bootstrap" &&
      body.credential.kind === "launch_nonce" &&
      body.credential.nonce !== token
    ) {
      throw new WorkerGatewayError(
        401,
        "UNAUTHORIZED",
        "The bearer launch nonce is not the one the claim carries",
      );
    }
    return gateway.bootstrapClaim(principal, body);
  });
  call("/next-input", (principal, body, _token, gone) =>
    gateway.nextInput(principal, body, gone),
  );
  // The token is judged in the statement that writes the beat, on the
  // heartbeat's own connections, so nothing here reads storage first. A body
  // that will not parse is refused after the token, as on every route.
  router.post(`${WORKER_ROUTE_PREFIX}/heartbeat`, async (context) => {
    const token = bearerToken(context.req.header("Authorization"));
    const { request, response } = WORKER_PROTOCOL_ROUTES["/heartbeat"];
    const body = await parseJsonBody(
      context,
      request,
      REQUEST_BODY_MAX_BYTES,
      storable,
    ).catch(async (error: unknown) => {
      await mapped(() => gateway.authenticate(token));
      throw error;
    });
    const gone = context.req.raw.signal;
    const started = Date.now();
    const result = await mapped(() =>
      gateway.heartbeat(token, body, gone),
    ).catch((error: unknown) => {
      if (gone.aborted) return undefined;
      throw error;
    });
    // Its caller left before a batch took it: nobody reads this.
    if (result === undefined) return context.body(null);
    // Only now is the token known to act for the session the body names.
    tracing.gatewayCallAnswered(context, body, started, 200);
    return jsonWithSchema(context, response, result);
  });
  call("/append-events", (principal, body) =>
    gateway.appendEvents(principal, body),
  );
  call("/checkpoint-request", (principal, body) =>
    gateway.requestCheckpoint(principal, body),
  );
  call("/checkpoint-commit", (principal, body) =>
    gateway.commitCheckpoint(principal, body),
  );
  call("/protected-commits", (principal, body) =>
    gateway.protectedCommits(principal, body),
  );
  call("/repository-pins", (principal, body) =>
    gateway.repositoryPins(principal, body),
  );
  call("/attached-environment", (principal, body) =>
    gateway.attachedEnvironment(principal, body),
  );
  call("/prepared-environment", (principal, body) =>
    gateway.preparedEnvironment(principal, body),
  );
  call("/allow-rules", (principal, body) =>
    gateway.allowRules(principal, body),
  );
  call("/private-repositories", (principal, body) =>
    gateway.privateRepositories(principal, body),
  );
  call("/history-fetch", (principal, body) =>
    gateway.historyFetch(principal, body),
  );
  call("/image-packages", (principal, body) =>
    gateway.imagePackages(principal, body),
  );
  call("/startup", (principal, body) => gateway.startup(principal, body));
  call("/workspace-stamp", (principal, body) =>
    gateway.workspaceStamp(principal, body),
  );
  call("/memory-files", (principal, body) =>
    gateway.memoryFiles(principal, body),
  );
  call("/memory-harvest", (principal, body) =>
    gateway.memoryHarvest(principal, body),
  );
  call("/session-file", (principal, body) =>
    gateway.sessionFile(principal, body),
  );
  call("/sent-files", (principal, body) => gateway.sentFiles(principal, body));
  call("/told-errors", (principal, body) =>
    gateway.toldErrors(principal, body),
  );
  call("/restore-plan", (principal, body) =>
    gateway.restorePlan(principal, body),
  );
  call("/ready", (principal, body) => gateway.ready(principal, body));
  call("/register-pending", (principal, body) =>
    gateway.registerPending(principal, body),
  );
  // A turn polls every second; one with nothing to hand over is answered by
  // one statement that judges the token too.
  call(
    "/pending-control",
    (principal, body, _token, _gone, asked) =>
      gateway.pendingControl(principal, body, asked),
    (token, body) => gateway.quietPendingControl(token, body),
  );
  call("/park-declined", (principal, body) =>
    gateway.parkDeclined(principal, body),
  );
  call("/allow-check", (principal, body) =>
    gateway.allowCheck(principal, body),
  );
  call("/invalidate-approval-checkpoint", (principal, body) =>
    gateway.invalidateApprovalCheckpoint(principal, body),
  );
  call("/finalize", (principal, body) => gateway.finalize(principal, body));
  call("/release", (principal, body) => gateway.release(principal, body));

  router.get(
    `${WORKER_ROUTE_PREFIX}/attempts/:attempt_id/extensions/:digest`,
    async (context) => {
      const token = bearerToken(context.req.header("Authorization"));
      const principal = await mapped(() => gateway.authenticate(token));
      const served = await mapped(() =>
        gateway.extensionBundle(principal, {
          attemptId: context.req.param("attempt_id"),
          digest: context.req.param("digest"),
        }),
      );
      return new Response(new Uint8Array(served.tar), {
        headers: {
          "content-type": "application/x-tar",
          "content-length": String(served.tar.byteLength),
          "x-bundle-digest": served.digest,
          "cache-control": "no-store",
        },
      });
    },
  );
}
