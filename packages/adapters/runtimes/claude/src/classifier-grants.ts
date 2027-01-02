import type {
  ClassifierLimit,
  PermissionClassifier,
} from "@werft-ai/contracts";
import { approvalInputHash, type CarriedAnswers } from "@werft-ai/runtime-core";

/** The approval a let-through call ran by, for the audit. */
export type GrantApproval = { localId: string; inputHash: string };

type Grant = {
  key: string;
  /** Where the allowed call was made, for a call that depends on it. */
  folder?: string | null | undefined;
  /** Absent on one carried from a parked turn: the host holds its allow. */
  approval?: GrantApproval;
  /** The call PreToolUse handed this grant to; it is spent there or nowhere. */
  reservedFor?: string;
};

/**
 * What ends a refusal: an input that brings none (`input`), the end of
 * whatever the engine answers (`turn`), or, for a carried allow that no
 * longer counts, an input after the one that brought it (`carried`).
 */
type Refusal = {
  until: "input" | "turn" | "carried";
  message: string;
  /** Its input came while the engine answered on its own: that answer's end. */
  endsWithAnswer?: true;
};

const UNTIL_NEW_MESSAGE =
  "It was not run, and the same call stays refused until a person sends a new message. Do not make it again: if you still need it, tell them why and ask.";

const NOT_ALLOWED =
  "Auto mode refused this call earlier in this turn and it was not allowed after that, so it was not run again. Do not retry it in this turn.";

const ANSWERED = {
  denied: "A person was asked about this same call before, and denied it.",
  expired:
    "A person was asked about this same call before, and nobody answered in time.",
  withdrawn:
    "The person who allowed this same call before may no longer approve here.",
  unsaid:
    "A person was asked about this same call before, and denied it or did not answer in time.",
};

/** The engine's refusal speaks of its own settings, which a user cannot see. */
export const TELL_PLAINLY =
  "If you tell the user about it, say in everyday words what you could not do and why, in the language you answer in. If it is clear what they can do next, say that too; if it is not, do not make something up. Do not suggest that asking a person would get it allowed. Do not mention auto mode, a classifier, permission rules or settings, and do not use a tool's internal name.";

/** A refusal by people as the model reads it, after what they said. */
export function refusedByPeople(said: string): string {
  return `${said} ${UNTIL_NEW_MESSAGE} ${TELL_PLAINLY}`;
}

/** A carried grant's call: the host answers it, with the allow it holds. */
export const CARRIED = "carried";

/** A call people allowed before, in another folder: a person is asked anew. */
export const ELSEWHERE = "elsewhere";

/**
 * Calls a person let through after auto mode refused them. Each allow is
 * good for one later call of the same tool with the same arguments from the
 * same agent, in the same turn; the call it went to is fixed in PreToolUse
 * and checked again in canUseTool. One carried from a parked turn is good for
 * the same call of any agent. What a turn did not spend ends with it.
 * Where the call depends on its folder the allow is for that folder: the same
 * call made in another is a person's to allow again.
 *
 * A call a person denied, or left unanswered, is refused by its tool and
 * arguments, without asking the engine's check again until an input says
 * otherwise (`carry`): what the engine begins on its own after the turn is
 * nobody's new word. One refused for the platform's own reasons is refused
 * to its agent for the rest of the turn.
 */
export class ClassifierGrants {
  private grants: Grant[] = [];
  /** Calls made in a folder none of their allows is for. */
  private readonly elsewhere = new Set<string>();
  private readonly refused = new Map<string, Refusal>();

  /** Null for arguments that are not JSON: nothing is granted for them. */
  keyOf(tool: string, input: unknown, agentId: string | undefined) {
    try {
      return keyOfHash(approvalInputHash(tool, input), agentId);
    } catch {
      return null;
    }
  }

  /** `folder`: only of a call that depends on it. */
  allow(
    key: string,
    approval: GrantApproval,
    folder?: string | null | undefined,
  ): void {
    this.refused.delete(key);
    this.hold({ key, folder, approval });
  }

  /** One allow at a time for a call made in a folder. */
  private hold(grant: Grant): void {
    this.grants = this.grants.filter(
      (held) => held.key !== grant.key || held.folder !== grant.folder,
    );
    this.grants.push(grant);
  }

  /**
   * What people answered before this input.
   * An input that brings no refusal ends those that stand; `midAnswer`, only
   * once the answer the engine gives on its own is over. One that people
   * give after the input is not of those, for the same call either.
   */
  carry(
    { refusedCallAllows = [], refusedCalls = [] }: CarriedAnswers,
    { midAnswer }: { midAnswer: boolean },
  ): void {
    if (refusedCalls.length === 0) {
      for (const [key, refusal] of this.refused) {
        if (refusal.until !== "input") continue;
        if (midAnswer) refusal.endsWithAnswer = true;
        else this.refused.delete(key);
      }
    }
    for (const { inputHash, folder } of refusedCallAllows) {
      const key = keyOfHash(inputHash, undefined);
      for (const refused of this.refused.keys()) {
        if (sameCall(refused, key)) this.refused.delete(refused);
      }
      this.hold({ key, folder });
    }
    for (const { inputHash, outcome } of refusedCalls) {
      this.refuseByPeople(
        keyOfHash(inputHash, undefined),
        ANSWERED[outcome ?? "unsaid"],
      );
    }
  }

  refuse(key: string): void {
    this.grants = this.grants.filter((grant) => grant.key !== key);
    this.refused.set(key, { until: "turn", message: NOT_ALLOWED });
  }

  /**
   * `said`: how people refused it, for the model. It ends what they allowed
   * of the same call and was not spent.
   */
  refuseByPeople(key: string, said: string): void {
    this.grants = this.grants.filter((grant) => !sameCall(grant.key, key));
    this.refused.set(key, { until: "input", message: refusedByPeople(said) });
  }

  /**
   * What the model is told of a call that stays refused. People's refusal is
   * of the call; an allow they gave since counts over it, once.
   */
  refusalOf(key: string): string | undefined {
    const own = this.refused.get(key);
    if (own !== undefined) return own.message;
    if (this.unreserved(key).length > 0) return;
    for (const [other, refusal] of this.refused) {
      if (refusal.until !== "turn" && sameCall(other, key)) {
        return refusal.message;
      }
    }
    return undefined;
  }

  private unreserved(key: string): Grant[] {
    return this.grants.filter(
      (grant) => isFor(grant, key) && grant.reservedFor === undefined,
    );
  }

  /**
   * Hands the grant for `key` to one call; false when there is none to hand.
   * A carried one may no longer count: from here the call stays refused
   * until the host says it does (`confirmed`), whatever ends the ask.
   * `covers`: whether an allow given in that folder is for this call. Where
   * none is, `take` says ELSEWHERE, and the allows stay for their own folder.
   */
  reserve(
    key: string,
    toolUseId: string,
    covers: (folder: string | null | undefined) => boolean,
  ): boolean {
    const held = this.unreserved(key);
    if (held.length === 0) return false;
    const grant = held.find(({ folder }) => covers(folder));
    if (grant === undefined) {
      this.elsewhere.add(toolUseId);
      return true;
    }
    grant.reservedFor = toolUseId;
    if (grant.approval === undefined) {
      this.refused.set(key, { until: "carried", message: NOT_ALLOWED });
    }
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
  ): GrantApproval | typeof CARRIED | typeof ELSEWHERE | undefined {
    if (this.elsewhere.delete(toolUseId)) return ELSEWHERE;
    const grant = this.grants.find((held) => held.reservedFor === toolUseId);
    this.dropReserved(toolUseId);
    return grant !== undefined && key !== null && isFor(grant, key)
      ? (grant.approval ?? CARRIED)
      : undefined;
  }

  /** The call a grant went to was refused anyway: the grant is spent. */
  dropReserved(toolUseId: string): boolean {
    const held = this.grants.length;
    this.grants = this.grants.filter(
      (grant) => grant.reservedFor !== toolUseId,
    );
    return this.grants.length < held;
  }

  /**
   * `unprompted`: what ended is an answer the engine began on its own. An
   * input sent while it ran has its turn still to come, and what that input
   * carried stays for it.
   */
  turnEnded({ unprompted }: { unprompted: boolean }): void {
    this.grants = this.grants.filter(
      (grant) => unprompted && grant.approval === undefined,
    );
    this.elsewhere.clear();
    for (const [key, refusal] of this.refused) {
      if (refusal.until === "turn" || refusal.endsWithAnswer) {
        this.refused.delete(key);
      } else refusal.until = "input";
    }
  }
}

/** The hash, which has no space in it, then the agent. */
function keyOfHash(inputHash: string, agentId: string | undefined): string {
  return `${inputHash} ${agentId ?? ""}`;
}

/** The same tool and arguments. */
function sameCall(a: string, b: string): boolean {
  return a.slice(0, a.indexOf(" ")) === b.slice(0, b.indexOf(" "));
}

/**
 * A carried allow is for the call, whichever agent makes it: the turn it was
 * given in is over, and its subagent may not be the one that goes on.
 */
function isFor(grant: Grant, key: string): boolean {
  return grant.approval === undefined
    ? sameCall(grant.key, key)
    : grant.key === key;
}

/** What the card says of a call people allowed before, in another folder. */
export const ALLOWED_ELSEWHERE: PermissionClassifier = {
  verdict: "blocked",
  reason:
    "Auto mode refused this call before. The allow a person gave it then was not for this folder.",
};

// The engine's reasons when its check gave no verdict, the second for a
// conversation too long for it, and the prefix the documentation gives for
// one it could not evaluate.
const NO_VERDICT =
  /^(Classifier unavailable|Auto mode classifier transcript exceeded|Auto mode could not evaluate)/;

const REASON_MAX = 1000;

/** What the model is told of the calls a person allowed in one batch. */
export function allowedNote(
  calls: readonly { tool_name: string; tool_use_id: string }[],
): string {
  const named = calls
    .map((call) => `${call.tool_name} (${call.tool_use_id})`)
    .join(", ");
  return `A person was asked about ${named} after auto mode refused it, and allowed it. Make the same call again now, with the same input and in the same folder: this allow lets it run once.`;
}

/** What the model is told of the calls auto mode refused with nobody's answer. */
export function blockedNote(
  calls: readonly { tool_name: string; tool_use_id: string }[],
): string {
  const named = calls
    .map((call) => `${call.tool_name} (${call.tool_use_id})`)
    .join(", ");
  return `Auto mode refused ${named}. None of that ran. Look for another safe way to do what the user asked, and do not work around the refusal. ${TELL_PLAINLY}`;
}

/** What the model is told of a call people refused, beside auto mode's words. */
export function refusedNote(
  call: { tool_name: string; tool_use_id: string },
  said: string,
): string {
  return `A person was asked about ${call.tool_name} (${call.tool_use_id}) after auto mode refused it. ${refusedByPeople(said)}`;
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

// What the engine puts before its reason at its denial limits: three refusals
// in a row, or twenty in all.
const LIMIT_NOTICE =
  /^(\d+) (consecutive actions were blocked|actions were blocked this session)\. Please review the transcript before continuing\.\s+Latest blocked action: (\S[\s\S]*)$/;

/** The engine's notice at a denial limit; undefined for words it does not know. */
export function classifierLimitOf(reason: string): ClassifierLimit | undefined {
  const [, count, what, why] = LIMIT_NOTICE.exec(reason) ?? [];
  if (count === undefined || why === undefined) return;
  return {
    kind: what?.startsWith("consecutive") ? "in_a_row" : "in_all",
    count: Number(count),
    reason: why,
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
