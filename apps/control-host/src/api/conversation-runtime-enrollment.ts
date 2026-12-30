import { rmSync } from "node:fs";
import {
  CONVERSATION_RUNTIME_ENROLL_SOCKET,
  REQUEST_BODY_MAX_BYTES,
} from "@werft-ai/contracts";
import {
  answeringAgents,
  createPostgresConversationRuntimeTokenStore,
  type createPostgresConversationTurnQueue,
  type Database,
} from "@werft-ai/db";
import type {
  StructuredLogger,
  TelemetryPolicy,
} from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  type ConversationHandoffTools,
  type ConversationReadTools,
  type ConversationRuntimeEnrollmentService,
  type ConversationRuntimeTurns,
  type ConversationWaitTool,
  createConversationRuntimeEnrollment,
  type FollowUpTool,
  liveRuntimes,
  type ScheduledWorkTool,
} from "@werft-ai/platform";
import type { AmbiguousPathGuard } from "./ambiguous-path.ts";
import { type ApiRouter, createInternalApiApp } from "./app.ts";
import {
  conversationRuntimeRoutes,
  enrollmentSocketMounted,
} from "./conversation-runtime.ts";
import { createConversationRuntimeTokensAdmin } from "./conversation-runtime-tokens-admin.ts";
import {
  kubernetesEnrollmentFromServiceAccount,
  type RuntimeTokenCheck,
} from "./kubernetes-enrollment.ts";
import { registerConversationRuntimeSocketEnrollment } from "./routes/workers/conversation-runtime.ts";

/** What the runtime routes enrol and leave through, named here so they need no import of the platform's. */
export type RuntimeEnrollmentService = ConversationRuntimeEnrollmentService;

/**
 * The enrolment socket's app: the internal app's envelope and errors around
 * one route, enrolment. No runtime route is mounted on it, so nothing else
 * can be asked through the socket.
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
  if (!enrollmentSocketMounted(socketPath)) return undefined;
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
  db: Database;
  /** Ends the turns a token taken back holds, and counts each token's. */
  queue: Pick<
    ReturnType<typeof createPostgresConversationTurnQueue>,
    "endHeldByTokenIn" | "heldByToken" | "runtimeReport"
  >;
  /** Whether the runtime is on (`runtimeCanEnroll`): no door opens while it is off. */
  open: boolean;
  authorization: AuthorizationPolicy;
  guard: AmbiguousPathGuard;
  consoleOrigin: string | null;
  /** The listeners' logger, and what else the internal app is built with. */
  listener: Parameters<typeof conversationRuntimeEnrollmentSocketApp>[1] & {
    logger: StructuredLogger;
  };
}) {
  const { open } = deps;
  const { logger } = deps.listener;
  const tokens = createPostgresConversationRuntimeTokenStore(
    deps.db,
    deps.queue,
  );
  const held = deps.queue.heldByToken;
  const service = createConversationRuntimeEnrollment({ tokens, logger });
  const doors: {
    service: ConversationRuntimeEnrollmentService;
    kubernetes: RuntimeTokenCheck | null;
  } = {
    service,
    kubernetes: open ? kubernetesEnrollmentFromServiceAccount() : null,
  };
  const socket = open
    ? serveConversationRuntimeEnrollment({
        app: conversationRuntimeEnrollmentSocketApp(service, deps.listener),
        guard: deps.guard,
      })
    : undefined;
  if (open) {
    logger.info("conversation_runtime.enrollment_doors", {
      kubernetes: doors.kubernetes !== null,
      socket: socket !== undefined,
    });
  }
  return {
    doors,
    /** The runtimes that are there now, whichever API process each asks. */
    live: () =>
      liveRuntimes({ rows: tokens, queue: deps.queue, now: new Date() }),
    admin: createConversationRuntimeTokensAdmin({
      authorization: deps.authorization,
      tokens,
      held,
      live: () =>
        liveRuntimes({ rows: tokens, queue: deps.queue, now: new Date() }),
      lastReport: deps.queue.runtimeReport,
      answeringAgents: (workspaceId) => answeringAgents(deps.db, workspaceId),
      enrollment: service,
    }),
    /**
     * The internal listener's runtime routes, none while the runtime is off.
     * An older API's env tokens are taken back first, which waits on the
     * database: called once the API listens.
     */
    routes: (
      turns: ConversationRuntimeTurns,
      reads: {
        readTools: Pick<ConversationReadTools, "call" | "decide">;
        followUpTool: Pick<FollowUpTool, "call">;
        waitTool: Pick<ConversationWaitTool, "call">;
        scheduledWorkTool: Pick<ScheduledWorkTool, "call">;
        handoffTools: Pick<ConversationHandoffTools, "call">;
      },
      telemetry: Pick<TelemetryPolicy, "claim">,
    ) =>
      conversationRuntimeRoutes(tokens, open, logger, {
        turns,
        telemetry,
        readTools: reads.readTools,
        followUpTool: reads.followUpTool,
        waitTool: reads.waitTool,
        scheduledWorkTool: reads.scheduledWorkTool,
        handoffTools: reads.handoffTools,
        consoleOrigin: deps.consoleOrigin,
        enrollment: doors,
      }),
    /** What the API closes as it stops: the enrolment socket. */
    closer: { name: "runtime-enrollment", close: async () => socket?.stop() },
  };
}
