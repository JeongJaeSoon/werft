import { rmSync, statSync } from "node:fs";
import { dirname } from "node:path";
import {
  CONVERSATION_RUNTIME_ENROLL_SOCKET,
  REQUEST_BODY_MAX_BYTES,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  type ConversationRuntimeEnrollmentService,
  type ConversationRuntimeTokenStore,
  createConversationRuntimeEnrollment,
} from "@werft-ai/platform";
import type { AmbiguousPathGuard } from "./ambiguous-path.ts";
import { type ApiRouter, createInternalApiApp } from "./app.ts";
import {
  type ConversationRuntimeTokensAdmin,
  createConversationRuntimeTokensAdmin,
  operatorRuntimeTokenRequests,
} from "./conversation-runtime-tokens-admin.ts";
import {
  kubernetesEnrollmentFromServiceAccount,
  type RuntimeTokenCheck,
} from "./kubernetes-enrollment.ts";
import { registerConversationRuntimeSocketEnrollment } from "./routes/workers/conversation-runtime.ts";

/**
 * The enrolment socket's app: the internal app's envelope and errors around
 * one route, enrolment. No runtime route and no operator's door is mounted
 * on it, so nothing else can be asked through the socket.
 */
export function conversationRuntimeEnrollmentSocketApp(
  service: ConversationRuntimeEnrollmentService,
  listener: Omit<
    Parameters<typeof createInternalApiApp>[0],
    "registerInternalRoutes"
  > = {},
): ApiRouter {
  return createInternalApiApp({
    ...listener,
    registerInternalRoutes: (router) =>
      registerConversationRuntimeSocketEnrollment(router, { service }),
  });
}

/**
 * Serves `app` on the enrolment socket when the directory it lives in is
 * there: a Compose installation mounts a volume there for the API and the
 * conversation runtime alone. Elsewhere nothing is opened. A socket a killed
 * API left is replaced, and the socket goes with the API. The socket is open
 * when this returns: an API that answers ready has it.
 */
export function serveConversationRuntimeEnrollment(deps: {
  app: ApiRouter;
  guard: AmbiguousPathGuard;
  socketPath?: string;
}): { stop(): Promise<void> } | undefined {
  const socketPath = deps.socketPath ?? CONVERSATION_RUNTIME_ENROLL_SOCKET;
  const mounted = statSync(dirname(socketPath), {
    throwIfNoEntry: false,
  })?.isDirectory();
  if (!mounted) return undefined;
  rmSync(socketPath, { force: true });
  const server = Bun.serve({
    unix: socketPath,
    maxRequestBodySize: REQUEST_BODY_MAX_BYTES * 2,
    fetch: deps.guard.front(
      "conversation-runtime-enrollment",
      (
        request: Request,
        bun: { timeout(r: Request, seconds: number): void },
      ): Response | Promise<Response> =>
        deps.app.fetch(request, {
          setIdleTimeout: (seconds: number) => bun.timeout(request, seconds),
        }),
    ),
  });
  return {
    async stop() {
      await server.stop(true);
      rmSync(socketPath, { force: true });
    },
  };
}

/**
 * Everything of the API's about the runtimes' tokens. `doors` is what the
 * runtime routes take: the service and the check of a Pod's service account
 * token (null outside Kubernetes). With `open`, the conversation runtime
 * being on, the enrolment socket is served too where its volume is mounted.
 * Which doors there are is read off what is mounted, never off a setting.
 * Nothing here is waited for, so the socket is open before the API listens.
 */
export function startConversationRuntimeEnrollment(deps: {
  tokens: ConversationRuntimeTokenStore;
  /** How many turns each token holds now. */
  held: () => Promise<Map<string, number>>;
  authorization: AuthorizationPolicy;
  guard: AmbiguousPathGuard;
  /** The listeners' logger, and what else the internal app is built with. */
  listener: Parameters<typeof conversationRuntimeEnrollmentSocketApp>[1] & {
    logger: StructuredLogger;
  };
  open: boolean;
}): {
  doors: {
    service: ConversationRuntimeEnrollmentService;
    kubernetes: RuntimeTokenCheck | null;
  };
  admin: ConversationRuntimeTokensAdmin;
  /** The operator socket's errand: listing and revoking. */
  operator: (request: Request, path: string) => Promise<Response>;
  stop(): Promise<void>;
} {
  const { logger } = deps.listener;
  const service = createConversationRuntimeEnrollment({
    tokens: deps.tokens,
    logger,
  });
  const kubernetes = deps.open
    ? kubernetesEnrollmentFromServiceAccount()
    : null;
  const socket = deps.open
    ? serveConversationRuntimeEnrollment({
        app: conversationRuntimeEnrollmentSocketApp(service, deps.listener),
        guard: deps.guard,
      })
    : undefined;
  if (deps.open) {
    logger.info("conversation_runtime.enrollment_doors", {
      kubernetes: kubernetes !== null,
      socket: socket !== undefined,
    });
  }
  return {
    doors: { service, kubernetes },
    admin: createConversationRuntimeTokensAdmin({
      ...deps,
      enrollment: service,
    }),
    operator: operatorRuntimeTokenRequests({ ...deps, enrollment: service }),
    stop: async () => socket?.stop(),
  };
}
