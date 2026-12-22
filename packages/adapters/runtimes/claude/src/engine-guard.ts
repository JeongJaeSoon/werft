import { stat } from "node:fs/promises";

export function engineGuardPath(): string | undefined {
  const path =
    process.platform === "linux" ? process.env.WERFT_ENGINE_GUARD : undefined;
  if (path) return path;
  if (process.env.WERFT_DEV_ALLOW_UNGUARDED_ENGINE === "1") return undefined;
  throw new Error(
    "Claude engine protection requires WERFT_ENGINE_GUARD on Linux",
  );
}

export async function waitForEngineGuard(
  pid: number,
  readOwner: (path: string) => Promise<{ uid: number }> = stat,
): Promise<void> {
  if (process.getuid?.() === 0) {
    throw new Error("The protected engine must run as an unprivileged user");
  }
  const deadline = performance.now() + 1000;
  const status = `/proc/${pid}/status`;
  let wasRootOwned = false;
  do {
    // Procfs can briefly report root ownership for a dumpable child during exec.
    const rootOwned = await readOwner(status).then(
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
