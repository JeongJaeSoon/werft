import { readFile, stat } from "node:fs/promises";
import {
  CONVERSATION_RUNTIME_ENROLL_ROUTE,
  CONVERSATION_RUNTIME_ENROLL_SOCKET,
  CONVERSATION_RUNTIME_ENROLL_TOKEN_PATH,
  CONVERSATION_RUNTIME_ENROLLMENT_REFUSED,
  CONVERSATION_RUNTIME_ROUTE_PREFIX,
  type ConversationRuntimeId,
  conversationRuntimeEnrollResponseSchema,
} from "@werft-ai/contracts";
import { isRetryable, WorkerGatewayRequestError } from "@werft-ai/runtime-core";
import type { WorkerLogger } from "../console-logger.ts";
import { messageOf } from "../message-of.ts";
import { PERMANENT_POLL_EXIT_DELAY_MS } from "./conversation-host.ts";
import { type FetchLike, refusal } from "./turn-source.ts";

/** The bearer every other route takes, and whether this process holds it by enrolling. */
export type RuntimeBearer = { token: string; enrolled: boolean };

const ENROLL_PATH = `/internal${CONVERSATION_RUNTIME_ROUTE_PREFIX}${CONVERSATION_RUNTIME_ENROLL_ROUTE.path}`;

/** Whether the control host judged this enrolment and refused it. */
function judgedAndRefused(error: WorkerGatewayRequestError): boolean {
  const { details } = error;
  return (
    typeof details === "object" &&
    details !== null &&
    "reason_code" in details &&
    details.reason_code === CONVERSATION_RUNTIME_ENROLLMENT_REFUSED
  );
}

/**
 * Gives an enrolled bearer back as the process ends. One from the
 * environment is the operator's, not this process's to give up. A leave that
 * failed is logged: the control host takes the bearer back on its own.
 */
export async function leaveRuntimeBearer(
  bearer: RuntimeBearer,
  source: { leave(): Promise<void> },
  logger: WorkerLogger,
): Promise<void> {
  if (!bearer.enrolled) return;
  await source.leave().catch((error) =>
    logger.warn("conversation_runtime.leave_failed", {
      error: messageOf(error),
    }),
  );
}

/**
 * The bearer this process runs on, asked for from the control host at start
 * and kept in memory alone. The door is what the platform mounted: a Pod's
 * service account token for the audience of enrolment (Kubernetes), else the
 * enrolment socket (Compose). A control host that judged the enrolment and
 * refused it ends the process after the permanent-error delay, whatever
 * `envToken` holds: a seat that was taken back must not run on. A control
 * host from before enrolment answers the path some other way, and only
 * then `envToken`, when there is one, is the bearer.
 */
export async function obtainRuntimeBearer(options: {
  gatewayUrl: string;
  runtimeId: ConversationRuntimeId;
  /** Where this process runs: its Pod's or container's name. */
  seat: string;
  envToken: string | undefined;
  requestTimeoutMs: number;
  logger: WorkerLogger;
  tokenFile?: string;
  socketPath?: string;
  retryMs?: number;
  refusedExitDelayMs?: number;
  fetch?: FetchLike;
}): Promise<RuntimeBearer> {
  const { logger } = options;
  const tokenFile = options.tokenFile ?? CONVERSATION_RUNTIME_ENROLL_TOKEN_PATH;
  const socketPath = options.socketPath ?? CONVERSATION_RUNTIME_ENROLL_SOCKET;
  const call: FetchLike =
    options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const fromEnv = (): RuntimeBearer => {
    if (options.envToken === undefined || options.envToken === "") {
      throw new Error(
        "No way to enrol is mounted and CONVERSATION_RUNTIME_TOKEN is not set",
      );
    }
    return { token: options.envToken, enrolled: false };
  };
  for (;;) {
    // The kubelet replaces the token before it runs out: read at each try.
    const serviceAccountToken = await readFile(tokenFile, "utf8").then(
      (text) => text.trim(),
      () => undefined,
    );
    const socket =
      serviceAccountToken === undefined &&
      (await stat(socketPath).then(
        () => true,
        () => false,
      ));
    if (serviceAccountToken === undefined && !socket) return fromEnv();
    let failure: WorkerGatewayRequestError | undefined;
    try {
      const response = await call(
        `${socket ? "http://api" : options.gatewayUrl.replace(/\/$/, "")}${ENROLL_PATH}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(serviceAccountToken === undefined
              ? {}
              : { authorization: `Bearer ${serviceAccountToken}` }),
          },
          body: JSON.stringify({
            runtime_id: options.runtimeId,
            seat: options.seat,
          }),
          signal: AbortSignal.timeout(options.requestTimeoutMs),
          ...(socket ? { unix: socketPath } : {}),
        } as RequestInit,
      );
      if (response.ok) {
        const enrolled = conversationRuntimeEnrollResponseSchema.parse(
          await response.json(),
        );
        logger.info("conversation_runtime.enrolled", {
          door: socket ? "socket" : "kubernetes",
          seat: enrolled.seat,
        });
        return { token: enrolled.token, enrolled: true };
      }
      failure = await refusal(response);
    } catch (error) {
      failure = new WorkerGatewayRequestError(
        0,
        null,
        `Enrolment did not reach the control host: ${messageOf(error)}`,
        true,
      );
    }
    if (judgedAndRefused(failure)) {
      logger.error("conversation_runtime.enrollment_refused", {
        status: failure.status,
        action: "permanent error, exiting",
      });
      await Bun.sleep(
        options.refusedExitDelayMs ?? PERMANENT_POLL_EXIT_DELAY_MS,
      );
      throw failure;
    }
    // With no bearer in the environment there is nothing to fall back to: keep
    // asking, so the runtime joins as soon as the control host can enrol it.
    if (!isRetryable(failure) && options.envToken) {
      logger.warn("conversation_runtime.enrollment_not_offered", {
        status: failure.status,
        action: "the bearer from the environment is used",
      });
      return fromEnv();
    }
    logger.warn("conversation_runtime.enrollment_failed", {
      error: failure.message,
    });
    await Bun.sleep(options.retryMs ?? 2_000);
  }
}
