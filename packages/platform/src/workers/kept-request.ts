import {
  allowedOneCallAtATime,
  type RegisterPendingRequest,
} from "@werft-ai/contracts";

/**
 * A worker's request as it is kept: with no offer to allow its tool for the
 * session when each call of that tool is allowed on its own, so that no
 * surface shows one and an answer that asks for it is refused.
 */
export function keptRequestOf({
  turn_id: turnId,
  request_id: requestId,
  input_hash: inputHash,
  request,
  announce,
}: RegisterPendingRequest) {
  const named = {
    turnId,
    requestId,
    inputHash,
    ...(announce === undefined ? {} : { announce }),
  };
  if (request.kind !== "permission" || !allowedOneCallAtATime(request.tool)) {
    return { ...named, request };
  }
  const { remember_offer: _, ...kept } = request;
  return { ...named, request: kept };
}
