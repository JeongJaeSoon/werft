import { ADDRESS_ASK_EVENT_TOOL } from "@werft-ai/contracts";
import type { ToolCallItem } from "./session-tool-calls.tsx";

/** A refused address the agent offers to ask for, and the reason it wrote. */
export type AddressAsk = {
  readonly host: string;
  readonly port: number;
  readonly why: string;
  /** When it was offered: a request decided before then is not its answer. */
  readonly at: string;
};

/** The card one call shows; null for any other call, or one that showed none. */
export function addressAskOf(call: ToolCallItem): AddressAsk | null {
  if (call.name !== ADDRESS_ASK_EVENT_TOOL || call.result?.error !== false) {
    return null;
  }
  try {
    const { state, address, why } = JSON.parse(call.result.text);
    return state === "card_shown" &&
      typeof address.host === "string" &&
      typeof address.port === "number" &&
      typeof why === "string"
      ? { host: address.host, port: address.port, why, at: call.at }
      : null;
  } catch {
    return null;
  }
}
