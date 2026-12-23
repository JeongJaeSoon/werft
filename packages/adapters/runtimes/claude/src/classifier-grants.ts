import { canonicalJson, type PermissionClassifier } from "@werft-ai/contracts";
import { approvalInputHash, type CarriedAnswers } from "@werft-ai/runtime-core";

/** The approval a let-through call ran by, for the audit. */
export type GrantApproval = { localId: string; inputHash: string };

type Grant = {
  /** Absent on one carried from a parked turn: the host holds its allow. */
  approval?: GrantApproval;
  /** The call PreToolUse handed this grant to; it is spent there or nowhere. */
  reservedFor?: string;
};

/** A carried grant's call: the host answers it, with the allow it holds. */
export const CARRIED = "carried";

/**
 * Calls a person let through after auto mode refused them. Each allow is
 * good for one later call of the same tool with the same arguments from the
 * same agent, in the same turn; the call it went to is fixed in PreToolUse
 * and checked again in canUseTool. What a turn did not spend ends with it,
 * and a call a person did not allow, or whose carried allow the host no
 * longer honours, is refused for the rest of the turn without asking the
 * engine's check again.
 */
export class ClassifierGrants {
  private readonly grants = new Map<string, Grant>();
  /** Refused calls; `carried` ones came with an input, for its turn. */
  private readonly refused = new Map<string, "turn" | "carried">();

  /** Null for arguments that are not JSON: nothing is granted for them. */
  keyOf(tool: string, input: unknown, agentId: string | undefined) {
    try {
      return keyOfHash(approvalInputHash(tool, input), agentId);
    } catch {
      return null;
    }
  }

  allow(key: string, approval: GrantApproval): void {
    this.refused.delete(key);
    this.grants.set(key, { approval });
  }

  /**
   * What people answered after the turn was parked, for the main thread's
   * calls in the turn of the input that brings it.
   */
  carry({ refusedCallAllows = [], refusedCalls = [] }: CarriedAnswers): void {
    for (const inputHash of refusedCallAllows) {
      this.grants.set(keyOfHash(inputHash, undefined), {});
    }
    for (const inputHash of refusedCalls) {
      this.refuse(keyOfHash(inputHash, undefined), "carried");
    }
  }

  refuse(key: string, source: "turn" | "carried" = "turn"): void {
    this.grants.delete(key);
    this.refused.set(key, source);
  }

  wasRefused(key: string): boolean {
    return this.refused.has(key);
  }

  /**
   * Hands the grant for `key` to one call; false when there is none to hand.
   * A carried one may no longer count: from here the call stays refused
   * until the host says it does (`confirmed`), whatever ends the ask.
   */
  reserve(key: string, toolUseId: string): boolean {
    const grant = this.grants.get(key);
    if (grant === undefined || grant.reservedFor !== undefined) return false;
    grant.reservedFor = toolUseId;
    if (grant.approval === undefined) this.refused.set(key, "carried");
    return true;
  }

  /** The host let the carried grant's call run: later ones are judged anew. */
  confirmed(key: string): void {
    this.refused.delete(key);
  }

  /**
   * Spends the grant handed to `toolUseId`, if it still names this call's
   * tool, arguments and agent; a grant that does not is dropped.
   */
  take(
    toolUseId: string,
    key: string | null,
  ): GrantApproval | typeof CARRIED | undefined {
    for (const [held, grant] of this.grants) {
      if (grant.reservedFor !== toolUseId) continue;
      this.grants.delete(held);
      return held === key ? (grant.approval ?? CARRIED) : undefined;
    }
    return undefined;
  }

  /** The call a grant went to was refused anyway: the grant is spent. */
  dropReserved(toolUseId: string): boolean {
    for (const [held, grant] of this.grants) {
      if (grant.reservedFor !== toolUseId) continue;
      this.grants.delete(held);
      return true;
    }
    return false;
  }

  /**
   * `unprompted`: what ended is an answer the engine began on its own. An
   * input sent while it ran has its turn still to come, and what that input
   * carried stays for it.
   */
  turnEnded({ unprompted }: { unprompted: boolean }): void {
    for (const [key, grant] of this.grants) {
      if (!unprompted || grant.approval !== undefined) this.grants.delete(key);
    }
    for (const [key, source] of this.refused) {
      if (!unprompted || source === "turn") this.refused.delete(key);
    }
  }
}

function keyOfHash(inputHash: string, agentId: string | undefined): string {
  return canonicalJson({ agent: agentId ?? null, input: inputHash });
}

// The engine's reason when its check gave no verdict, and the prefix the
// documentation gives for one it could not evaluate.
const NO_VERDICT = /^(Classifier unavailable|Auto mode could not evaluate)/;

const REASON_MAX = 1000;

/** What the model is told of the calls a person allowed in one batch. */
export function allowedNote(
  calls: readonly { tool_name: string; tool_use_id: string }[],
): string {
  const named = calls
    .map((call) => `${call.tool_name} (${call.tool_use_id})`)
    .join(", ");
  return `A person was asked about ${named} after auto mode refused it, and allowed it. Make the same call again now, with the same input: this allow lets it run once.`;
}

/** The PermissionDenied hook's reason as a card shows it. */
export function classifierOf(reason: string): PermissionClassifier {
  const trimmed = reason.trim();
  return {
    verdict: NO_VERDICT.test(trimmed) ? "unavailable" : "blocked",
    reason:
      trimmed === ""
        ? "Auto mode refused this call"
        : trimmed.length > REASON_MAX
          ? `${trimmed.slice(0, REASON_MAX - 1)}…`
          : trimmed,
  };
}

// Why the engine asks, as its control request names it: auto mode handing
// a call to a person (its denial limit) and safety checks, alone or inside
// a compound command. The pinned SDK passes these to canUseTool without
// declaring them.
const PERSON_ONLY_REASONS = new Set([
  "classifier",
  "safetyCheck",
  "subcommandResults",
]);

/**
 * Auto mode refused this call too, and at its denial limit the engine hands
 * the call to a person instead of the PermissionDenied hook.
 */
export function refusedAtLimit(options: {
  decisionReason?: string;
}): PermissionClassifier | undefined {
  return (options as { decisionReasonType?: unknown }).decisionReasonType ===
    "classifier"
    ? classifierOf(options.decisionReason ?? "")
    : undefined;
}

/**
 * The engine wants a person's own answer, which nothing a host holds may
 * give for them: an ask rule forced the prompt, it must not be approved by a
 * stray press, the engine says so, or the reason is one of the above.
 */
export function heldAsk(options: {
  defaultToNo?: boolean;
  matchedAskRule?: unknown;
}): boolean {
  const engine = options as {
    decisionReasonType?: unknown;
    requiresUserInteraction?: unknown;
  };
  return (
    options.matchedAskRule !== undefined ||
    options.defaultToNo === true ||
    engine.requiresUserInteraction === true ||
    (typeof engine.decisionReasonType === "string" &&
      PERSON_ONLY_REASONS.has(engine.decisionReasonType))
  );
}
