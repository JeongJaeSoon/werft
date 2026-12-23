import type { ReleaseRequest, ReleaseResponse } from "@werft-ai/contracts";
import {
  type WorkerGatewayClient,
  WorkerGatewayRequestError,
} from "@werft-ai/runtime-core";
import { releasedDropped } from "./memory-folder.ts";

/**
 * A release that carries what the attempt's read-write turns changed and no
 * turn of it was told, for the session's next attempt. A gateway older than
 * the field refuses the request for it: sent again without it once, the paths
 * go untold.
 */
export function releaseWithDropped(
  gateway: Pick<WorkerGatewayClient, "release">,
  request: ReleaseRequest,
  paths: readonly string[],
  unnamed: number | undefined,
): Promise<ReleaseResponse> {
  const dropped = releasedDropped([...new Set(paths)], unnamed);
  if (dropped === undefined) return gateway.release(request);
  return gateway
    .release({ ...request, memory_dropped: dropped })
    .catch((error: unknown) => {
      if (
        error instanceof WorkerGatewayRequestError &&
        error.code === "BAD_REQUEST"
      ) {
        return gateway.release(request);
      }
      throw error;
    });
}
