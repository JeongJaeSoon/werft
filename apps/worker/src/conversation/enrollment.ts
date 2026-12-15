import { readFile, stat } from "node:fs/promises";
import { hostname } from "node:os";
import {
  CONVERSATION_RUNTIME_ENROLL_ROUTE,
  CONVERSATION_RUNTIME_ENROLL_SOCKET,
  CONVERSATION_RUNTIME_ENROLL_TOKEN_PATH,
  CONVERSATION_RUNTIME_ENROLLMENT_REFUSED,
  CONVERSATION_RUNTIME_ROUTE_PREFIX,
  CONVERSATION_RUNTIME_ROUTES,
  type ConversationRuntimeId,
} from "@werft-ai/contracts";
import { WorkerGatewayRequestError } from "@werft-ai/runtime-core";
import type { WorkerLogger } from "../console-logger.ts";
import { isTransientStatus } from "../gateway-client.ts";
import { messageOf } from "../message-of.ts";
import { PERMANENT_POLL_EXIT_DELAY_MS } from "./conversation-host.ts";

/**
 * What lets the runtime enroll, mounted by the installation and nothing a
 * person copies: Compose shares a volume with the API alone, on which the API
 * listens; the chart projects a service account token bound to the runtime's
 * audience, which the kubelet issues and rotates.
 */
export type EnrollmentPaths = {
  socket: string;
  serviceAccountToken: string;
};

export const ENROLLMENT_PATHS: EnrollmentPaths = {
  socket: CONVERSATION_RUNTIME_ENROLL_SOCKET,
  serviceAccountToken: CONVERSATION_RUNTIME_ENROLL_TOKEN_PATH,
};

export type RuntimeBearer = {
  /** Held in this process's memory alone: never written anywhere. */
  token: string;
  via: "socket" | "kubernetes" | "env";
  tokenId?: string;
};

type Way =
  | { via: "socket"; path: string }
  | { via: "kubernetes"; path: string };

const INTERNAL = `/internal${CONVERSATION_RUNTIME_ROUTE_PREFIX}`;

async function exists(
  path: string,
  kind: "isSocket" | "isFile",
): Promise<boolean> {
  try {
    return (await stat(path))[kind]();
  } catch {
    return false;
  }
}

async function wayOf(paths: EnrollmentPaths): Promise<Way | undefined> {
  if (await exists(paths.socket, "isSocket")) {
    return { via: "socket", path: paths.socket };
  }
  if (await exists(paths.serviceAccountToken, "isFile")) {
    return { via: "kubernetes", path: paths.serviceAccountToken };
  }
  return undefined;
}

/**
 * Whether the API judged this enrollment and refused it. Read from the body
 * loosely: the top-level code is UNAUTHORIZED, as an API from before
 * enrollment answers the path too, so only the reason tells the two apart.
 */
async function judgedRefusal(response: Response): Promise<boolean> {
  const body = (await response.json().catch(() => null)) as {
    error?: { details?: { reason_code?: unknown } | null };
  } | null;
  return (
    body?.error?.details?.reason_code ===
    CONVERSATION_RUNTIME_ENROLLMENT_REFUSED
  );
}

export type EnrollInput = {
  paths: EnrollmentPaths;
  gatewayUrl: string;
  runtimeId: ConversationRuntimeId;
  /** The bearer of the release before, kept for an API without enrollment. */
  envToken: string | undefined;
  requestTimeoutMs: number;
  logger: WorkerLogger;
  retryMs?: number;
  exitDelayMs?: number;
};

async function post(way: Way, input: EnrollInput): Promise<Response> {
  const body = JSON.stringify(
    CONVERSATION_RUNTIME_ENROLL_ROUTE.request.parse({
      runtime_id: input.runtimeId,
      // The container's id under Compose. Under Kubernetes the API takes the
      // Pod the token names instead.
      seat: hostname(),
    }),
  );
  const path = `${INTERNAL}${CONVERSATION_RUNTIME_ENROLL_ROUTE.path}`;
  const signal = AbortSignal.timeout(input.requestTimeoutMs);
  if (way.via === "socket") {
    return fetch(`http://localhost${path}`, {
      method: "POST",
      unix: way.path,
      headers: { "content-type": "application/json" },
      body,
      signal,
    } as RequestInit);
  }
  // Read at each try: the kubelet replaces it before it expires.
  const credential = (await readFile(way.path, "utf8")).trim();
  return fetch(`${input.gatewayUrl.replace(/\/$/, "")}${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${credential}`,
      "content-type": "application/json",
    },
    body,
    signal,
  });
}

/**
 * The bearer this process asks for turns with. Enrolls where the installation
 * mounted a way to, and keeps the answer in memory: a restarted process
 * enrolls anew. An API that refuses without the reason it gives an
 * enrollment it judged has no enrollment, and then the bearer of the release
 * before is used, when one is set. An enrollment refused is final: the
 * process ends after the same wait as a poll refused for good.
 */
export async function runtimeBearer(
  input: EnrollInput,
): Promise<RuntimeBearer> {
  const { logger } = input;
  const way = await wayOf(input.paths);
  if (way === undefined) {
    if (input.envToken !== undefined) {
      logger.warn("conversation_runtime.not_enrolled", {
        reason: "등록할 길이 붙어 있지 않아 env 열쇠로 돈다",
      });
      return { token: input.envToken, via: "env" };
    }
    throw new Error(
      "The conversation runtime has no way to enroll and CONVERSATION_RUNTIME_TOKEN is unset",
    );
  }
  for (;;) {
    let response: Response;
    try {
      response = await post(way, input);
    } catch (error) {
      logger.warn("conversation_runtime.enroll_failed", {
        via: way.via,
        error: messageOf(error),
      });
      await Bun.sleep(input.retryMs ?? 2_000);
      continue;
    }
    if (response.ok) {
      const enrolled = CONVERSATION_RUNTIME_ENROLL_ROUTE.response.parse(
        await response.json(),
      );
      logger.info("conversation_runtime.enrolled", {
        via: way.via,
        seat: enrolled.seat,
        token_id: enrolled.token_id,
      });
      return {
        token: enrolled.token,
        via: way.via,
        tokenId: enrolled.token_id,
      };
    }
    if (isTransientStatus(response.status)) {
      await response.body?.cancel();
      logger.warn("conversation_runtime.enroll_failed", {
        via: way.via,
        status: response.status,
      });
      await Bun.sleep(input.retryMs ?? 2_000);
      continue;
    }
    const judged = await judgedRefusal(response);
    if (!judged && input.envToken !== undefined) {
      logger.warn("conversation_runtime.not_enrolled", {
        via: way.via,
        status: response.status,
        reason: "API에 등록이 없어 env 열쇠로 돈다",
      });
      return { token: input.envToken, via: "env" };
    }
    const exitDelayMs = input.exitDelayMs ?? PERMANENT_POLL_EXIT_DELAY_MS;
    logger.error("conversation_runtime.enroll_refused", {
      via: way.via,
      status: response.status,
      judged,
      action: "permanent error, exiting",
      exit_delay_ms: exitDelayMs,
    });
    await Bun.sleep(exitDelayMs);
    throw new WorkerGatewayRequestError(
      response.status,
      null,
      `The control host refused the enrollment: ${response.status}`,
      false,
    );
  }
}

/**
 * Gives an enrolled bearer back once every turn is reported, so it ends with
 * the process. The bearer of the release before is shared and never given back.
 */
export async function leave(
  bearer: RuntimeBearer,
  input: Pick<
    EnrollInput,
    "gatewayUrl" | "runtimeId" | "requestTimeoutMs" | "logger"
  >,
): Promise<void> {
  if (bearer.via === "env") return;
  try {
    const response = await fetch(
      `${input.gatewayUrl.replace(/\/$/, "")}${INTERNAL}/leave`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${bearer.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(
          CONVERSATION_RUNTIME_ROUTES["/leave"].request.parse({
            runtime_id: input.runtimeId,
          }),
        ),
        signal: AbortSignal.timeout(input.requestTimeoutMs),
      },
    );
    await response.body?.cancel();
    input.logger[response.ok ? "info" : "warn"]("conversation_runtime.left", {
      token_id: bearer.tokenId,
      status: response.status,
    });
  } catch (error) {
    input.logger.warn("conversation_runtime.left", {
      token_id: bearer.tokenId,
      error: messageOf(error),
    });
  }
}
