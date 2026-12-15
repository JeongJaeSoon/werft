import { readFileSync } from "node:fs";
import { messageOf } from "@werft-ai/platform";
import type { SchedulerExecution } from "./config.ts";

export const PTRACE_SCOPE_PATH = "/proc/sys/kernel/yama/ptrace_scope";

const EXPOSED =
  "a command an agent runs can read the memory of the engine that started it, model token included";

/**
 * The startup warning for a kernel that lets a worker's tool commands attach
 * to the engine above them, or undefined when it does not. Only a Linux
 * scheduler on the Docker backend can tell: its kernel is the workers'.
 * Elsewhere the workers run on another kernel (a Docker Desktop VM, another
 * Kubernetes node) that this process does not see.
 */
export function ptraceScopeWarningFor(
  execution: Pick<SchedulerExecution, "backend">,
  platform: NodeJS.Platform = process.platform,
  read: () => string | null = readPtraceScope,
): string | undefined {
  if (execution.backend !== "local_docker" || platform !== "linux") {
    return undefined;
  }
  let text: string | null;
  try {
    text = read();
  } catch (error) {
    return `Could not read ${PTRACE_SCOPE_PATH} (${messageOf(error)}): if ptrace is unrestricted on this host, ${EXPOSED}`;
  }
  if (text === null) {
    return `Yama is not active on this host (no ${PTRACE_SCOPE_PATH}): ${EXPOSED}. Enable Yama with ptrace_scope 1 or higher`;
  }
  const value = text.trim();
  if (!/^\d+$/.test(value)) {
    return `${PTRACE_SCOPE_PATH} reads ${JSON.stringify(value.slice(0, 20))}, not a number: if ptrace is unrestricted on this host, ${EXPOSED}`;
  }
  if (Number(value) >= 1) return undefined;
  return `kernel.yama.ptrace_scope is ${value} on this host: ${EXPOSED}. Set it to 1 or higher (sysctl kernel.yama.ptrace_scope=1)`;
}

/** The file's text, or null when the kernel has no Yama. */
export function readPtraceScope(path = PTRACE_SCOPE_PATH): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}
