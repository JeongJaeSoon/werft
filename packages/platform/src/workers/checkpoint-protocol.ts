import type { CheckpointRequest } from "@werft-ai/contracts";
import type {
  CheckpointRequestDecision,
  RestorePlanResult,
} from "../checkpoints/index.ts";
import type { CheckpointPointer } from "../checkpoints/ports/checkpoint-store.ts";
import type { RestorePlanInput } from "./restorable-runtimes.ts";

/**
 * The server side of the checkpoint protocol, which `CheckpointService`
 * satisfies. Separate from the verifier so a composition without an object
 * store can still bind the gateway: it then answers every checkpoint request
 * and restore plan with CHECKPOINT_UNAVAILABLE instead of guessing.
 */
export type CheckpointProtocol = {
  /**
   * The workspace commits of the session's recent confirmed checkpoints.
   * Optional so a protocol that cannot answer says so: the route then
   * answers CHECKPOINT_UNAVAILABLE, never an empty (nothing protected) list.
   */
  protectedCommits?(input: {
    sessionId: string;
    pointer: CheckpointPointer | null;
  }): Promise<string[]>;
  requestCheckpoint(input: {
    attemptId: string;
    preparation: CheckpointRequest["preparation"];
    sessionId: string;
    pointer: CheckpointPointer | null;
  }): Promise<CheckpointRequestDecision>;
  getRestorePlan(input: RestorePlanInput): Promise<RestorePlanResult>;
};
