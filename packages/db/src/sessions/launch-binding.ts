import type { WorkerBinding } from "@werft-ai/platform";
import type { workerLaunches } from "../schema.ts";

type ImageRuntime = NonNullable<WorkerBinding["launchRuntime"]>;
type Launch = typeof workerLaunches.$inferSelect;

export function launchRuntimeOf(launch: Launch): ImageRuntime | undefined {
  if (
    launch.runtimeEngine === null ||
    launch.runtimeSdkVersion === null ||
    launch.runtimeCliVersion === null ||
    launch.runtimeProfileScheme === null
  ) {
    return undefined;
  }
  return {
    engine: launch.runtimeEngine,
    sdkVersion: launch.runtimeSdkVersion,
    cliVersion: launch.runtimeCliVersion,
    profileDigestScheme: launch.runtimeProfileScheme,
  };
}

export function withLaunchRuntime(
  binding: WorkerBinding,
  launch: Launch,
): WorkerBinding {
  const launchRuntime = launchRuntimeOf(launch);
  return { ...binding, launchedAt: launch.createdAt, launchRuntime };
}
