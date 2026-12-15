import type {
  RestorableRuntime,
  RuntimeFingerprint,
} from "@werft-ai/runtime-core";
import type { CheckpointPointer } from "../checkpoints/ports/checkpoint-store.ts";

type Build = Pick<RuntimeFingerprint, "engine" | "sdkVersion" | "cliVersion">;
type WireBuild = { engine: string; sdk_version: string; cli_version: string };

/**
 * The earlier builds of its engine the configured images of a build name as
 * ones they resume (`restorableRuntimesFor`).
 */
export type RestorableRuntimesOf = (
  build: Build,
) => readonly RestorableRuntime[];

const buildOf = (wire: WireBuild): Build => ({
  engine: wire.engine,
  sdkVersion: wire.sdk_version,
  cliVersion: wire.cli_version,
});

/**
 * The claim's `restorable_runtimes`, for the build the worker's image says
 * it is, or else the one its launch was reserved under. Sent only when there
 * are some, so a worker of an image that names none never sees the field.
 */
export function restorableOnWire(
  restorableRuntimes: RestorableRuntimesOf | undefined,
  request: { image_runtime?: WireBuild | undefined },
  binding: { launchRuntime?: Build | null | undefined },
): { restorable_runtimes?: { sdk_version: string; cli_version: string }[] } {
  const build =
    request.image_runtime === undefined
      ? binding.launchRuntime
      : buildOf(request.image_runtime);
  const found = build ? (restorableRuntimes?.(build) ?? []) : [];
  return found.length === 0
    ? {}
    : {
        restorable_runtimes: found.map(({ sdkVersion, cliVersion }) => ({
          sdk_version: sdkVersion,
          cli_version: cliVersion,
        })),
      };
}

/** A restore plan's `restorableRuntimes` for the asking worker's build, only when there are some. */
export function restorablePlan(
  restorableRuntimes: RestorableRuntimesOf | undefined,
  runtime: WireBuild,
): { restorableRuntimes?: readonly RestorableRuntime[] } {
  const found = restorableRuntimes?.(buildOf(runtime)) ?? [];
  return found.length === 0 ? {} : { restorableRuntimes: found };
}

/** What `CheckpointProtocol.getRestorePlan` is asked with. */
export type RestorePlanInput = ReturnType<typeof restorablePlan> & {
  runtime: {
    cliVersion: string;
    engine: string;
    profileSha256: string;
    sdkVersion: string;
  };
  alternateProfileSha256s?: readonly string[];
  sessionId: string;
  pointer: CheckpointPointer | null;
  workspaceOnly?: true;
};
