import { stat } from "node:fs/promises";

export function engineGuardPath(): string | undefined {
  return process.platform === "linux"
    ? process.env.WERFT_ENGINE_GUARD
    : undefined;
}

export async function waitForEngineGuard(pid: number): Promise<void> {
  if (process.getuid?.() === 0) {
    throw new Error("The protected engine must run as an unprivileged user");
  }
  const deadline = performance.now() + 1000;
  do {
    if ((await stat(`/proc/${pid}`)).uid === 0) return;
    await Bun.sleep(5);
  } while (performance.now() < deadline);
  throw new Error("The engine is still dumpable");
}
