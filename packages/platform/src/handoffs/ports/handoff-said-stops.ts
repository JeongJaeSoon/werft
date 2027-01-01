import type { HandoffId, HandoffState } from "@werft-ai/contracts";
import type { HandingFrom } from "./handoff-calls.ts";

/** Work handed on, as a person's word to stop it is judged by. */
export type StoppableHandoff = {
  id: HandoffId;
  state: HandoffState;
  giverAgentId: string;
  /** The person whose request it carries out. */
  askedByUserId: string;
  /** Null until its session is opened. */
  receiverSessionId: string | null;
};

export interface HandoffSaidStops {
  /** Null for none handed on from there. */
  handedFrom(from: HandingFrom, id: string): Promise<StoppableHandoff | null>;
  /** All that was handed on from there and has not ended, the newest first. */
  goingFrom(from: HandingFrom): Promise<{ id: HandoffId; startedAt: Date }[]>;
  /**
   * Ends it as work a person stopped, which its giver is told; false when it
   * is in none of `states` any more.
   */
  end(id: HandoffId, states: readonly HandoffState[]): Promise<boolean>;
}
