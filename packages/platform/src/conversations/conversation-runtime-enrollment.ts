import { randomBytes } from "node:crypto";
import { hashToken } from "../token-hash.ts";
import type {
  ConversationRuntimeBearer,
  ConversationRuntimeRevocation,
  ConversationRuntimeRevokeAudit,
  ConversationRuntimeToken,
  ConversationRuntimeTokenRecord,
  ConversationRuntimeTokenStore,
} from "./ports/runtime-token-store.ts";

/** What a bearer given to an enrolled runtime starts with. */
export const CONVERSATION_RUNTIME_TOKEN_PREFIX = "wrt_";

/**
 * How a runtime showed it may enrol. A Pod's service account token, checked,
 * names the seat itself; through the socket the runtime says its own.
 */
export type ConversationRuntimeEnrollmentProof =
  | {
      readonly kind: "kubernetes";
      readonly seat: string;
      readonly podUid: string;
    }
  | { readonly kind: "socket" };

/**
 * Why an enrolment was refused, for the log alone: the answer is the same
 * for all of them.
 */
export type ConversationRuntimeEnrollmentRefusal =
  /** No credential, one that is no service account token, or one this door does not take. */
  | "credential"
  | "signature"
  | "issuer"
  | "audience"
  | "expired"
  | "account"
  /** A token that names no Pod. */
  | "pod"
  /** The Pod, or the hostname, is one an operator revoked. */
  | "revoked_seat";

type Logger = {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
};

const lastUsedOf = (token: ConversationRuntimeTokenRecord) =>
  token.reportedAt?.toISOString() ?? null;

/**
 * Enrolling, leaving and revoking the conversation runtimes' tokens. Each
 * leaves one log line, by ids and seats: never a token's text or hash, nor
 * the credential a runtime enrolled with.
 */
export function createConversationRuntimeEnrollment(deps: {
  tokens: ConversationRuntimeTokenStore;
  logger: Logger;
  now?: () => Date;
}) {
  const now = deps.now ?? (() => new Date());

  /** Notes an enrolment refused before or after its proof was read. */
  function refused(
    reason: ConversationRuntimeEnrollmentRefusal,
    seat: string | null,
  ): void {
    deps.logger.warn("conversation_runtime.enrollment_refused", {
      reason,
      seat,
    });
  }

  return {
    refused,

    /**
     * Gives the runtime that showed `proof` a token of its own, taking back
     * the one its seat had. The token's text is in this answer and nowhere
     * else. Null: the seat is one an operator revoked.
     */
    async enroll(input: {
      proof: ConversationRuntimeEnrollmentProof;
      runtimeId: string;
      /** The seat the runtime says, read only through the socket. */
      seat: string;
    }): Promise<{ token: string; tokenId: string; seat: string } | null> {
      const seat =
        input.proof.kind === "kubernetes" ? input.proof.seat : input.seat;
      const text =
        CONVERSATION_RUNTIME_TOKEN_PREFIX +
        randomBytes(32).toString("base64url");
      const enrolled = await deps.tokens.enroll({
        tokenHash: hashToken(text),
        seat,
        runtimeId: input.runtimeId,
        via:
          input.proof.kind === "kubernetes"
            ? { kind: "kubernetes", podUid: input.proof.podUid }
            : { kind: "socket" },
        now: now(),
      });
      if (enrolled.outcome === "seat_revoked") {
        refused("revoked_seat", seat);
        return null;
      }
      const { token, replaced } = enrolled;
      deps.logger.info("conversation_runtime.enrolled", {
        runtime_token_id: token.id,
        seat: token.seat,
        enrolled_via: token.enrolledVia,
        pod_uid: token.podUid,
        runtime_id: token.runtimeId,
        replaced_ids: replaced.map((gone) => gone.token.id),
        ended_turn_ids: replaced.flatMap((gone) => gone.endedTurnIds),
        // Just now means the seat is enrolling over and over.
        replaced_last_used_at:
          replaced.map((gone) => lastUsedOf(gone.token)).find(Boolean) ?? null,
      });
      return { token: text, tokenId: token.id, seat: token.seat };
    },

    /** The runtime gives its own token up, and no other of its seat. */
    async leave(token: ConversationRuntimeBearer): Promise<void> {
      const left = await deps.tokens.revoke({
        id: token.id,
        reason: "left",
        now: now(),
      });
      if (left === null) return;
      deps.logger.info("conversation_runtime.left", {
        runtime_token_id: token.id,
        seat: token.seat,
        ended_turn_ids: left.endedTurnIds,
      });
    },

    /**
     * Whether `runtimeId` is the process the token was given to. Another
     * process using it holds a copy: the token is taken back at once, and the
     * runtime it was given to enrols again by itself. An env token is any
     * process's that holds its text.
     */
    async usedByOwn(
      token: ConversationRuntimeToken & { readonly runtimeId?: string | null },
      runtimeId: string,
    ): Promise<boolean> {
      if (token.runtimeId == null || token.runtimeId === runtimeId) {
        return true;
      }
      const revoked = await deps.tokens.revoke({
        id: token.id,
        reason: "misuse",
        now: now(),
      });
      if (revoked !== null) {
        deps.logger.warn("conversation_runtime.revoked_misuse", {
          runtime_token_id: token.id,
          seat: token.seat,
          bound_runtime_id: token.runtimeId,
          used_runtime_id: runtimeId,
          ended_turn_ids: revoked.endedTurnIds,
        });
      }
      return false;
    },

    /** Notes that the token's runtime asked just now. */
    used(
      token: ConversationRuntimeBearer,
      turnsAtOnce?: number,
    ): Promise<void> {
      return deps.tokens.used({
        id: token.id,
        now: now(),
        ...(turnsAtOnce === undefined ? {} : { turnsAtOnce }),
      });
    },

    /** An admin in the console takes a token back: its receipt is the record. */
    revokeByAdmin(input: {
      id: string;
      audit: ConversationRuntimeRevokeAudit;
    }): Promise<ConversationRuntimeRevocation | null> {
      return deps.tokens.revoke({
        id: input.id,
        reason: "operator",
        now: now(),
        audit: input.audit,
      });
    },

    /**
     * An operator inside the API's container takes a token back. No one is
     * signed in there, so the record is this log line and names who ran it.
     */
    async revokeByOperator(input: {
      id: string;
      operator: { user: string; host: string };
    }): Promise<ConversationRuntimeRevocation | null> {
      const revoked = await deps.tokens.revoke({
        id: input.id,
        reason: "operator",
        now: now(),
      });
      if (revoked !== null) {
        deps.logger.warn("conversation_runtime.revoked_by_operator", {
          runtime_token_id: revoked.token.id,
          seat: revoked.token.seat,
          operator_user: input.operator.user,
          operator_host: input.operator.host,
          ended_turn_ids: revoked.endedTurnIds,
        });
      }
      return revoked;
    },
  };
}

export type ConversationRuntimeEnrollmentService = ReturnType<
  typeof createConversationRuntimeEnrollment
>;
