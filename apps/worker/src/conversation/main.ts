import { readFile } from "node:fs/promises";
import {
  CONVERSATION_NEXT_TURN_MAX_WAIT_MS,
  CONVERSATION_TURN_LEASE_MS,
  conversationRuntimeIdSchema,
} from "@werft-ai/contracts";
import { removedTimerSettingsWarning } from "@werft-ai/contracts/settings";
import { imageVersion } from "@werft-ai/observability";
import { WorkerGatewayRequestError } from "@werft-ai/runtime-core";
import { imageRuntime } from "../composition.ts";
import {
  CONVERSATION_RUNTIME_SERVICE,
  createConsoleLogger,
  type WorkerLogger,
} from "../console-logger.ts";
import { messageOf } from "../message-of.ts";
import { denySameUserInspection } from "../process-hardening.ts";
import {
  type ConversationRuntimeEnvironment,
  conversationRuntimeConfigFromEnv,
  DEFAULT_CONVERSATION_STATUS_FILE,
} from "./config.ts";
import { ConversationHost } from "./conversation-host.ts";
import { ConversationTools } from "./conversation-tools.ts";
import {
  ENROLLMENT_PATHS,
  type EnrollmentPaths,
  leave,
  runtimeBearer,
} from "./enrollment.ts";
import {
  cgroupMemoryBytes,
  memoryRoom,
  TURNS_WHEN_MEMORY_UNKNOWN,
} from "./memory-room.ts";
import { PermitRelay } from "./permit-relay.ts";
import { TopicDirectories } from "./topic-directories.ts";
import { TopicSessions } from "./topic-sessions.ts";
import { createConversationTurnRunner } from "./turn-runner.ts";
import { HttpConversationTurnSource } from "./turn-source.ts";

const STOP_SIGNALS = ["SIGTERM", "SIGINT"] as const;
const ROOM_REASONS = {
  memory_unknown: `메모리 한도를 읽지 못해 ${TURNS_WHEN_MEMORY_UNKNOWN}`,
  memory_small: "메모리가 작아 1",
} as const;
// No poll is made while as many turns run as the runtime runs at once, each
// of which its lease bounds, and the poll after one ends is held for up to
// the wait and its request timeout. Staler than all of that is a loop that
// no longer reaches the control host.
export const HEALTH_STALE_MS =
  CONVERSATION_TURN_LEASE_MS + CONVERSATION_NEXT_TURN_MAX_WAIT_MS + 30_000;

/**
 * The conversation runtime: the worker image started on this entry point
 * instead of the session worker's. One process serves the conversation turns
 * of every agent and topic of the installation; it claims no session, mounts
 * no workspace volume and checks out no repository.
 */
export async function main(
  environment: NodeJS.ProcessEnv & ConversationRuntimeEnvironment = process.env,
  options: { paths?: EnrollmentPaths; exitDelayMs?: number } = {},
): Promise<void> {
  const config = conversationRuntimeConfigFromEnv(environment);
  const logger = createConsoleLogger({
    level: environment.LOG_LEVEL,
    service: CONVERSATION_RUNTIME_SERVICE,
    version: imageVersion(environment),
  });
  const ignored = removedTimerSettingsWarning(environment);
  if (ignored !== undefined) logger.warn(ignored);
  const room = memoryRoom(await cgroupMemoryBytes());
  logger[room.reason === undefined ? "info" : "warn"](
    "conversation_runtime.turns_at_once",
    {
      turns_at_once: room.turns,
      memory_bytes: room.memoryBytes,
      ...(room.reason === undefined
        ? {}
        : { reason: ROOM_REASONS[room.reason] }),
    },
  );
  const relay = new PermitRelay(
    `${config.egressCredentialUrl.replace(/\/$/, "")}/provider`,
  );
  const sessions = new TopicSessions(
    new TopicDirectories(config.topicsDir),
    relay,
    { room: room.turns },
  );
  const runtimeId = conversationRuntimeIdSchema.parse(crypto.randomUUID());
  const enrollment = {
    gatewayUrl: config.gatewayUrl,
    runtimeId,
    requestTimeoutMs: config.requestTimeoutMs,
    logger,
  };
  const bearer = await runtimeBearer({
    ...enrollment,
    paths: options.paths ?? ENROLLMENT_PATHS,
    envToken: config.gatewayToken,
    ...(options.exitDelayMs === undefined
      ? {}
      : { exitDelayMs: options.exitDelayMs }),
  });
  const source = new HttpConversationTurnSource({
    baseUrl: config.gatewayUrl,
    token: bearer.token,
    runtimeId,
    waitMs: CONVERSATION_NEXT_TURN_MAX_WAIT_MS,
    requestTimeoutMs: config.requestTimeoutMs,
    turnsAtOnce: room.turns,
  });
  const host = new ConversationHost({
    source,
    runner: createConversationTurnRunner({
      runtime: imageRuntime(),
      sessions,
      relay,
      tools: new ConversationTools(source),
    }),
    sessions,
    logger,
    statusFile: config.statusFile,
    ...(options.exitDelayMs === undefined
      ? {}
      : { exitDelayMs: options.exitDelayMs }),
  });
  const handlers = STOP_SIGNALS.map((signal) => {
    const handler = () => host.stop(`received ${signal}`);
    process.on(signal, handler);
    return { signal, handler } as const;
  });
  try {
    await host.run();
  } finally {
    for (const { signal, handler } of handlers) process.off(signal, handler);
    relay.stop();
  }
  // Reached only by a stop: a run the control host refused threw above.
  await leave(bearer, enrollment);
}

/** Whether the loop reached the control host lately, by the file it writes. */
export async function healthy(
  environment: NodeJS.ProcessEnv & ConversationRuntimeEnvironment = process.env,
  now = Date.now(),
): Promise<boolean> {
  const file =
    environment.CONVERSATION_STATUS_FILE || DEFAULT_CONVERSATION_STATUS_FILE;
  try {
    const { polled_at } = JSON.parse(await readFile(file, "utf8")) as {
      polled_at?: unknown;
    };
    return (
      typeof polled_at === "string" &&
      now - Date.parse(polled_at) <= HEALTH_STALE_MS
    );
  } catch {
    return false;
  }
}

/**
 * The process's exit code. A run that ends with an error leaves one JSON line
 * with the stack as a field, not the runtime's multi-line dump.
 */
export async function exitCodeOf(
  run: () => Promise<void>,
  logger: WorkerLogger,
): Promise<number> {
  try {
    await run();
    return 0;
  } catch (error) {
    const refused = error instanceof WorkerGatewayRequestError;
    logger.error("conversation_runtime.exited", {
      reason: refused ? "영구 오류라 종료" : "오류로 종료",
      ...(refused ? { status: error.status, code: error.code } : {}),
      error: messageOf(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
    return 1;
  }
}

if (import.meta.main) {
  if (process.argv[2] === "--health") {
    process.exit((await healthy()) ? 0 : 1);
  }
  // First: before the launch environment is read and long before the engine,
  // which shares this uid, is started.
  denySameUserInspection();
  process.exit(
    await exitCodeOf(
      () => main(),
      createConsoleLogger({
        level: process.env.LOG_LEVEL,
        service: CONVERSATION_RUNTIME_SERVICE,
        version: imageVersion(process.env),
      }),
    ),
  );
}
