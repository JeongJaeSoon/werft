import { readFile, stat } from "node:fs/promises";
import { hostname } from "node:os";
import {
  CONVERSATION_RUNTIME_ROUTE_PREFIX,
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
  socket: "/run/werft/conversation-enroll/enroll.sock",
  serviceAccountToken: "/var/run/secrets/werft/conversation-runtime/token",
};

/** The API's answer when it judged an enrollment and refused it. */
export const ENROLLMENT_REFUSED_CODE =
  "CONVERSATION_RUNTIME_ENROLLMENT_REFUSED";

export type RuntimeBearer = {
  /** Held in this process's memory alone: never written anywhere. */
  token: string;
  via: "socket" | "kubernetes" | "env";
  tokenId?: string;
};

type Way =
  | { via: "socket"; path: string }
  | { via: "kubernetes"; path: string };

const ENROLL_PATH = `/internal${CONVERSATION_RUNTIME_ROUTE_PREFIX}/enroll`;
const LEAVE_PATH = `/internal${CONVERSATION_RUNTIME_ROUTE_PREFIX}/leave`;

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

/** The error code of a refusal, whatever this image's contract knows of. */
async function codeOf(response: Response): Promise<string | null> {
  const body = (await response.json().catch(() => null)) as {
    error?: { code?: unknown };
  } | null;
  return typeof body?.error?.code === "string" ? body.error.code : null;
}

function enrolledOf(body: unknown): { token: string; token_id: string } {
  const { token, token_id } = (body ?? {}) as Record<string, unknown>;
  if (
    typeof token !== "string" ||
    token === "" ||
    typeof token_id !== "string" ||
    token_id === ""
  ) {
    throw new Error("The enrollment answer carried no bearer");
  }
  return { token, token_id };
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
  const body = JSON.stringify({
    runtime_id: input.runtimeId,
    // The Pod's name under Kubernetes, the container's id under Compose.
    seat: hostname(),
  });
  const signal = AbortSignal.timeout(input.requestTimeoutMs);
  if (way.via === "socket") {
    return fetch(`http://localhost${ENROLL_PATH}`, {
      method: "POST",
      unix: way.path,
      headers: { "content-type": "application/json" },
      body,
      signal,
    } as RequestInit);
  }
  // Read at each try: the kubelet replaces it before it expires.
  const credential = (await readFile(way.path, "utf8")).trim();
  return fetch(`${input.gatewayUrl.replace(/\/$/, "")}${ENROLL_PATH}`, {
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
 * enrolls anew. An API that answers without the refusal code it gives an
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
      const enrolled = enrolledOf(await response.json());
      logger.info("conversation_runtime.enrolled", {
        via: way.via,
        token_id: enrolled.token_id,
      });
      return {
        token: enrolled.token,
        via: way.via,
        tokenId: enrolled.token_id,
      };
    }
    const code = await codeOf(response);
    if (isTransientStatus(response.status)) {
      logger.warn("conversation_runtime.enroll_failed", {
        via: way.via,
        status: response.status,
        code,
      });
      await Bun.sleep(input.retryMs ?? 2_000);
      continue;
    }
    if (code !== ENROLLMENT_REFUSED_CODE && input.envToken !== undefined) {
      logger.warn("conversation_runtime.not_enrolled", {
        via: way.via,
        status: response.status,
        code,
        reason: "API에 등록이 없어 env 열쇠로 돈다",
      });
      return { token: input.envToken, via: "env" };
    }
    const exitDelayMs = input.exitDelayMs ?? PERMANENT_POLL_EXIT_DELAY_MS;
    logger.error("conversation_runtime.enroll_refused", {
      via: way.via,
      status: response.status,
      code,
      action: "permanent error, exiting",
      exit_delay_ms: exitDelayMs,
    });
    await Bun.sleep(exitDelayMs);
    throw new WorkerGatewayRequestError(
      response.status,
      null,
      `The control host refused the enrollment: ${response.status}${code === null ? "" : ` ${code}`}`,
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
      `${input.gatewayUrl.replace(/\/$/, "")}${LEAVE_PATH}`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${bearer.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ runtime_id: input.runtimeId }),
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
