import type {
  PlatformToolAuditBasis,
  ToolAuditBasis,
} from "@werft-ai/contracts";

/**
 * What a runtime tells its host about one judgment on one tool call, for the
 * audit record. The host decides what to do with it; the runtime only says what
 * it saw.
 */
export type ObservedToolDecision = {
  toolUseId: string | undefined;
  parentToolUseId: string | undefined;
  tool: string;
  /**
   * The arguments after the runtime's own redaction, the same copy it shows
   * in events. The host redacts what it alone knows before hashing, and
   * never stores or sends the text. A promise, which never rejects, where the
   * redaction goes on after the judgment; undefined where it could not be
   * done.
   */
  input:
    | Record<string, unknown>
    | undefined
    | Promise<Record<string, unknown> | undefined>;
  decision: "allow" | "deny" | "unknown";
  basis: Exclude<ToolAuditBasis, PlatformToolAuditBasis>;
  /**
   * Set when `basis` rests on a person's answer: the run's id for the
   * request, and the hash it computed over the arguments before redaction
   * (`approvalInputHash`). The host maps the id to the request it registered.
   */
  approval?: { localId: string; inputHash: string };
  /** Auto mode's check blocked the call, and no person was asked about it. */
  classifierBlocked?: true;
};

/**
 * A runtime's way to report tool judgments. Small on purpose: reporting a
 * judgment and asking a person (`onPermission`) are different abilities.
 * A host that records nothing passes none, so no runtime has to carry a
 * placeholder. `observe` must not throw into the engine's decision path;
 * a runtime calls it inside a guard.
 */
export interface ToolDecisionObserver {
  observe(decision: ObservedToolDecision): void;
}
