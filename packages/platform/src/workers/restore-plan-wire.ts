import type { RestorePlanResponse } from "@werft-ai/contracts";
import type {
  RestoreFallback,
  RestorePlan,
  RestorePlanResult,
} from "../checkpoints/index.ts";

function versionOnWire(object: { version?: string }): { version?: string } {
  return object.version === undefined ? {} : { version: object.version };
}

/** The service's restore plan as the worker protocol answers it. */
export function restorePlanOnWire(
  result: RestorePlanResult,
): RestorePlanResponse {
  switch (result.status) {
    case "none":
      return { status: "none" };
    case "unavailable":
      return {
        status: "unavailable",
        code: result.code,
        reason: result.reason,
        ...(result.damaged === undefined ? {} : { damaged: true }),
      };
    case "incompatible":
      return {
        status: "incompatible",
        code: result.code,
        mismatches: result.mismatches.map((mismatch) => ({ ...mismatch })),
        ...(result.fallback === undefined
          ? {}
          : {
              fallback: {
                ...fallbackOnWire(result.fallback),
                revision: result.fallback.revision,
              },
            }),
      };
    default:
      return planOnWire(result.plan);
  }
}

function planOnWire(plan: RestorePlan): RestorePlanResponse {
  return {
    status: "ready",
    plan: {
      revision: plan.revision,
      manifest_ref: plan.manifestRef,
      manifest_sha256: plan.manifestSha256,
      ...(plan.manifestVersion === undefined
        ? {}
        : { manifest_version: plan.manifestVersion }),
      engine: plan.engine,
      resume: plan.resume,
      cwd: plan.cwd,
      git_commit: plan.gitCommit,
      artifacts: plan.artifacts.map((artifact) =>
        artifact.kind === "workspace_untracked"
          ? {
              kind: artifact.kind,
              label: artifact.label,
              objects: artifact.objects.map((object) => ({
                key: object.key,
                bytes: object.bytes,
                sha256: object.sha256,
                ...versionOnWire(object),
                path: object.path,
                ...(object.offset === undefined
                  ? {}
                  : { offset: object.offset }),
                ...(object.executable === true ? { executable: true } : {}),
              })),
            }
          : {
              kind: artifact.kind,
              label: artifact.label,
              objects: artifact.objects.map((object) => ({
                key: object.key,
                bytes: object.bytes,
                sha256: object.sha256,
                ...versionOnWire(object),
              })),
            },
      ),
      object_keys: [...plan.objectKeys],
      ...(plan.fallback === undefined
        ? {}
        : { fallback: fallbackOnWire(plan.fallback) }),
    },
  };
}

function fallbackOnWire(fallback: RestoreFallback) {
  return {
    pointer_revision: fallback.pointerRevision,
    skipped: fallback.skipped.map((skip) => ({
      revision: skip.revision,
      reason: skip.reason,
    })),
  };
}
