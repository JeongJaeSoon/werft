import type { ReleaseRequest, ReleaseResponse } from "@werft-ai/contracts";
import {
  type WorkerGatewayClient,
  WorkerGatewayRequestError,
} from "@werft-ai/runtime-core";
import { releasedDropped } from "./memory-folder.ts";

/**
 * A release that carries what the attempt's read-write turns changed and no
 * turn of it was told, for the session's next attempt, and the turn it went
 * without a checkpoint of (`unsaved`). A gateway older than either field
 * refuses the request for it: sent again without the paths first, which then
 * go untold, and without `unsaved` only when that is refused too, since the
 * session then waits for a person.
 */
export async function releaseWithDropped(
  gateway: Pick<WorkerGatewayClient, "release">,
  request: ReleaseRequest,
  paths: readonly string[],
  unnamed: number | undefined,
): Promise<ReleaseResponse> {
  const dropped = releasedDropped([...new Set(paths)], unnamed);
  const { unsaved, ...known } = request;
  const carrying = dropped === undefined ? {} : { memory_dropped: dropped };
  const tries: ReleaseRequest[] = [
    ...(dropped === undefined ? [] : [{ ...request, ...carrying }]),
    ...(unsaved === undefined ? [] : [request]),
    ...(unsaved === undefined || dropped === undefined
      ? []
      : [{ ...known, ...carrying }]),
  ];
  for (const attempt of tries) {
    try {
      return await gateway.release(attempt);
    } catch (error) {
      const older =
        error instanceof WorkerGatewayRequestError &&
        error.code === "BAD_REQUEST";
      if (!older) throw error;
    }
  }
  return gateway.release(known);
}
