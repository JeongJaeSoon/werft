import { ADDRESS_DM_TO } from "../access-control/ports/address-dm-to.ts";

/**
 * One direct message to a person per change of the agent's managing team that
 * cancelled what they asked for.
 */
export const addressRequestsCancelledDmKey = (
  agentId: string,
  userId: string,
  changeId: string,
): string =>
  `${ADDRESS_DM_TO["addresses.cancelled"].key}${agentId}:${userId}:${changeId}`;

/** One to a person per answer of an owner's, told as the one above. */
export const addressRequestsDecidedDmKey = (
  agentId: string,
  userId: string,
  requestId: string,
): string =>
  `${ADDRESS_DM_TO["addresses.decided"].key}${agentId}:${userId}:${requestId}`;
