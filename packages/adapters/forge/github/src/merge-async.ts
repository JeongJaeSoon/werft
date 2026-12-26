import type { PullRequestMergeMethod } from "@werft-ai/contracts";

type MergeAsync =
  | { status: "merged"; sha: string | null }
  | { status: "enqueued" | "failed" }
  | {
      status: "pending";
      uuid: string;
      /** Whether the pending request is the one this call would have made. */
      ours: (sha: string, method: PullRequestMergeMethod) => boolean;
    };

/** A merge-async answer, or null when it is not one of the four shapes. */
export function mergeAsyncOf(data: unknown): MergeAsync | null {
  const body = data as {
    status?: unknown;
    details?: Record<string, unknown> | null;
  } | null;
  const details = body?.details ?? {};
  switch (body?.status) {
    case "merged":
      return {
        status: "merged",
        sha: typeof details.sha === "string" ? details.sha : null,
      };
    case "enqueued":
    case "failed":
      return { status: body.status };
    case "pending":
      return typeof details.uuid === "string"
        ? {
            status: "pending",
            uuid: details.uuid,
            ours: (sha, method) =>
              details.merge_method === method &&
              details.merge_action === "direct_merge" &&
              details.expected_head_sha === sha &&
              details.bypass_rules !== true,
          }
        : null;
    default:
      return null;
  }
}

/** A direct merge that did not merge (failed, or queued) is not a merge. */
export function mergedOf(result: Exclude<MergeAsync, { status: "pending" }>) {
  return result.status === "merged"
    ? { merged: true, sha: result.sha }
    : {
        merged: false,
        sha: null,
        ...(result.status === "enqueued" && { queued: true }),
      };
}
