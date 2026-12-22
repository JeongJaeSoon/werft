import { stat } from "node:fs/promises";

export function engineGuardPath(): string | undefined {
  if (process.platform !== "linux") return undefined;
  const path = process.env.WERFT_ENGINE_GUARD || undefined;
  if (path === undefined && process.env.NODE_ENV === "production") {
    throw new Error("Linux production requires WERFT_ENGINE_GUARD");
  }
  return path;
}

export async function waitForEngineGuard(pid: number): Promise<void> {
  if (process.getuid?.() === 0) {
    throw new Error("The protected engine must run as an unprivileged user");
  }
  const deadline = performance.now() + 1000;
  const status = `/proc/${pid}/status`;
  let wasRootOwned = false;
  do {
    // Procfs can briefly report root ownership for a dumpable child during exec.
    const rootOwned = await stat(status).then(
      ({ uid }) => uid === 0,
      () => {
        throw new Error("Could not inspect the engine's procfs status");
      },
    );
    if (rootOwned && wasRootOwned) return;
    wasRootOwned = rootOwned;
    await Bun.sleep(5);
  } while (performance.now() < deadline);
  throw new Error("The engine is still dumpable");
}
