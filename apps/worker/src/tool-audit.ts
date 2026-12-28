import { createHash } from "node:crypto";
import {
  auditIdOf,
  canonicalJsonOfJson,
  INVALID_TOOL_NAME,
  type RuntimeConfig,
  type ToolDecisionReport,
} from "@werft-ai/contracts";
import { sanitizeText } from "@werft-ai/observability";
import type {
  ObservedToolDecision,
  ToolDecisionObserver,
} from "@werft-ai/runtime-core";

import { type BoundRequest, rememberRuleOnWire } from "./pending-requests.ts";
import type { SecretScrubber } from "./secret-scrubber.ts";

// An id or name that either masking would change held a secret, or looks like
// one; the allowed alphabet alone lets a token through.
function unmasked(scrubber: SecretScrubber, text: string): boolean {
  return scrubber.forLog(text) === text && sanitizeText(text) === text;
}

export type ToolAuditCollectorOptions = {
  scrubber: () => SecretScrubber;
  turnId: () => string | null;
  requestOf: (localId: string) => BoundRequest | undefined;
  /** `digest` is given where it is still being worked out. */
  enqueue: (
    report: ToolDecisionReport,
    turnId: string,
    digest?: Promise<InputDigest>,
  ) => void;
};

/** Of the redacted arguments: both, or neither where there is none to tell. */
export type InputDigest = Pick<
  ToolDecisionReport,
  "input_sha256" | "input_bytes"
>;

function digestOf(
  scrubber: SecretScrubber,
  input: Record<string, unknown> | undefined,
): InputDigest {
  if (input === undefined) return {};
  try {
    const canonical = canonicalJsonOfJson(scrubber.scrub(input));
    return {
      input_sha256: createHash("sha256").update(canonical).digest("hex"),
      input_bytes: Buffer.byteLength(canonical),
    };
  } catch {
    return {};
  }
}

export class ToolAuditCollector implements ToolDecisionObserver {
  private ordinalTurn: string | null = null;
  private ordinal = 0;

  constructor(
    /** The claim's: what its server takes on a report. */
    private readonly config: Pick<RuntimeConfig, "classifier_blocked">,
    private readonly options: ToolAuditCollectorOptions,
  ) {}

  observe(decision: ObservedToolDecision): void {
    try {
      const turnId = this.options.turnId();
      if (turnId === null) return;
      const { input } = decision;
      const scrubber = this.options.scrubber();
      if (input instanceof Promise) {
        this.options.enqueue(
          this.report(scrubber, decision, turnId, {}),
          turnId,
          input.then((checked) => digestOf(scrubber, checked)),
        );
        return;
      }
      const digest = digestOf(scrubber, input);
      this.options.enqueue(
        this.report(scrubber, decision, turnId, digest),
        turnId,
      );
    } catch {
      // The audit is not a gate: a report that cannot be built is not sent.
    }
  }

  private report(
    scrubber: SecretScrubber,
    decision: ObservedToolDecision,
    turnId: string,
    digest: InputDigest,
  ): ToolDecisionReport {
    const toolUseId = this.usableId(scrubber, decision.toolUseId);
    const parentToolUseId = this.usableId(scrubber, decision.parentToolUseId);
    const toolName = unmasked(scrubber, decision.tool)
      ? decision.tool
      : INVALID_TOOL_NAME;
    const { requestId, rules } =
      (decision.approval &&
        this.options.requestOf(decision.approval.localId)) ??
      {};
    return {
      call_key:
        toolUseId === undefined ? this.nextKey(turnId) : `t:${toolUseId}`,
      tool_name: toolName.length === 0 ? INVALID_TOOL_NAME : toolName,
      ...(toolUseId === undefined ? {} : { tool_use_id: toolUseId }),
      ...(parentToolUseId === undefined
        ? {}
        : { parent_tool_use_id: parentToolUseId }),
      ...digest,
      decision: decision.decision,
      basis: decision.basis,
      ...(requestId === undefined ? {} : { pending_request_id: requestId }),
      ...(decision.approval === undefined
        ? {}
        : { approval_input_hash: decision.approval.inputHash }),
      ...(rules === undefined
        ? {}
        : { approval_rules: rules.map(rememberRuleOnWire) }),
      ...(decision.classifierBlocked === true &&
      this.config.classifier_blocked === true
        ? { classifier_blocked: true }
        : {}),
    };
  }

  private usableId(
    scrubber: SecretScrubber,
    id: string | undefined,
  ): string | undefined {
    if (id === undefined || auditIdOf(id) === null) return undefined;
    return unmasked(scrubber, id) ? id : undefined;
  }

  private nextKey(turnId: string): string {
    if (this.ordinalTurn !== turnId) {
      this.ordinalTurn = turnId;
      this.ordinal = 0;
    }
    this.ordinal += 1;
    return `n:${this.ordinal}`;
  }
}
