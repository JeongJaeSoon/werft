import { readFile } from "node:fs/promises";
import { hostname } from "node:os";
import {
  CONVERSATION_NEXT_TURN_MAX_WAIT_MS,
  CONVERSATION_RUNTIME_STALE_MS,
  conversationRuntimeIdSchema,
} from "@werft-ai/contracts";
import { removedTimerSettingsWarning } from "@werft-ai/contracts/settings";
import { imageVersion, startProcess } from "@werft-ai/observability";
import { WorkerGatewayRequestError } from "@werft-ai/runtime-core";
import { imageRuntime } from "../composition.ts";
import {
  CONVERSATION_RUNTIME_SERVICE,
  createConsoleLogger,
  type WorkerLogger,
} from "../console-logger.ts";
import { inOwnWords, lastError } from "../message-of.ts";
import { denySameUserInspection } from "../process-hardening.ts";
import { createConversationTelemetry } from "../telemetry/conversation-turn.ts";
import { EngineTelemetryRelay } from "../telemetry/engine-relay.ts";
import { createWorkerLogLines } from "../telemetry/log-lines.ts";
import { TELEMETRY_SHUTDOWN_MS } from "../worker-host-types.ts";
import {
  type ConversationRuntimeEnvironment,
  conversationRuntimeConfigFromEnv,
  DEFAULT_CONVERSATION_STATUS_FILE,
} from "./config.ts";
import { ConversationHost } from "./conversation-host.ts";
import { ConversationTools } from "./conversation-tools.ts";
import { leaveRuntimeBearer, obtainRuntimeBearer } from "./enrollment.ts";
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
/**
 * The conversation runtime: the worker image started on this entry point
 * instead of the session worker's. One process serves the conversation turns
 * of every agent and topic of the installation; it claims no session, mounts
 * no workspace volume and checks out no repository. `door` is where a test
 * mounts its way to enrol.
 */
export async function main(
  environment: NodeJS.ProcessEnv & ConversationRuntimeEnvironment = process.env,
  door: { tokenFile?: string } = {},
): Promise<void> {
  const config = inOwnWords(() =>
    conversationRuntimeConfigFromEnv(environment),
  );
  const logLines = createWorkerLogLines();
  const logger = createConsoleLogger({
    level: environment.LOG_LEVEL,
    service: CONVERSATION_RUNTIME_SERVICE,
    version: imageVersion(environment),
    forward: logLines.forward,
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
    { warn: logger.warn },
  );
  const engineTelemetry = new EngineTelemetryRelay({ warn: logger.warn });
  const sessions = new TopicSessions(
    new TopicDirectories(config.topicsDir),
    relay,
    { room: room.turns, engineTelemetry },
  );
  const runtimeId = conversationRuntimeIdSchema.parse(crypto.randomUUID());
  // The bearer lives in this process's memory alone, for as long as it runs.
  const bearer = await obtainRuntimeBearer({
    gatewayUrl: config.gatewayUrl,
    runtimeId,
    seat: hostname(),
    requestTimeoutMs: config.requestTimeoutMs,
    logger,
    ...door,
  });
  const source = new HttpConversationTurnSource({
    baseUrl: config.gatewayUrl,
    token: bearer,
    runtimeId,
    waitMs: CONVERSATION_NEXT_TURN_MAX_WAIT_MS,
    requestTimeoutMs: config.requestTimeoutMs,
    turnsAtOnce: room.turns,
  });
  const runtime = inOwnWords(imageRuntime);
  const telemetry = createConversationTelemetry({
    bearer: bearer,
    runtimeId,
    requestTimeoutMs: config.requestTimeoutMs,
    logLines: logLines.lines,
    ...(runtime.eventCodec === undefined ? {} : { codec: runtime.eventCodec }),
  });
  const host = new ConversationHost({
    source,
    runner: createConversationTurnRunner({
      runtime,
      sessions,
      relay,
      tools: new ConversationTools(source),
      telemetry,
      engineTelemetry,
    }),
    sessions,
    logger,
    statusFile: config.statusFile,
  });
  const handlers = STOP_SIGNALS.map((signal) => {
    const handler = () => host.stop(`received ${signal}`);
    process.on(signal, handler);
    return { signal, handler } as const;
  });
  try {
    await host.run();
    // Before the bearer goes: the last turns' spans are sent under it.
    await telemetry.settle(TELEMETRY_SHUTDOWN_MS);
    // Only a run that ended on a stop reaches here, every turn reported; one
    // refused for good threw, its bearer already taken back.
    await leaveRuntimeBearer(source, logger);
  } finally {
    for (const { signal, handler } of handlers) process.off(signal, handler);
    relay.stop();
    engineTelemetry.stop();
  }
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
      now - Date.parse(polled_at) <= CONVERSATION_RUNTIME_STALE_MS
    );
  } catch {
    return false;
  }
}

/**
 * The process's exit code. A run that ends with an error leaves one log line,
 * not the runtime's multi-line dump.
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
      ...(refused ? { status: error.status } : {}),
      ...lastError(error),
    });
    return 1;
  }
}

/** Writes the last line of a runtime that ends on an error nothing caught. */
export const uncaughtLog =
  (
    environment: NodeJS.ProcessEnv,
  ): NonNullable<Parameters<typeof startProcess>[1]> =>
  (message, { event, error }) =>
    createConsoleLogger({
      level: environment.LOG_LEVEL,
      service: CONVERSATION_RUNTIME_SERVICE,
      version: imageVersion(environment),
      write: (line) => console.error(line),
    }).error(event, { message, ...lastError(error) });

if (import.meta.main) {
  if (process.argv[2] === "--health") {
    process.exit((await healthy()) ? 0 : 1);
  }
  // First: before the launch environment is read and long before the engine,
  // which shares this uid, is started.
  denySameUserInspection();
  startProcess(
    { service: CONVERSATION_RUNTIME_SERVICE },
    uncaughtLog(process.env),
  );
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
