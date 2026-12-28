import {
  allowedOneCallAtATime,
  type RegisterPendingRequest,
} from "@werft-ai/contracts";
import { registeredInputHash } from "./approval-input.ts";

/**
 * A worker's request as it is kept: with no offer to allow its tool for the
 * session when each call of that tool is allowed on its own, so that no
 * surface shows one and an answer that asks for it is refused.
 */
export function keptRequestOf(asked: RegisterPendingRequest) {
  const { turn_id: turnId, request_id: requestId, request, announce } = asked;
  const named = {
    turnId,
    requestId,
    inputHash: registeredInputHash(asked),
    ...(announce === undefined ? {} : { announce }),
  };
  if (request.kind !== "permission" || !allowedOneCallAtATime(request.tool)) {
    return { ...named, request };
  }
  const { remember_offer: _, ...kept } = request;
  return { ...named, request: kept };
}
