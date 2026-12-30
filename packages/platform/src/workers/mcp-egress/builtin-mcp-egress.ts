import type { AgentError } from "@werft-ai/contracts/agent-error";
import { signBuiltinMcpGrant } from "../../action/index.ts";
import { decideMcpCall, type McpCallRule } from "../../extensions/index.ts";
import type {
  McpCallRefusalReason,
  McpEgressStore,
  McpSessionState,
} from "../ports/mcp-egress.ts";
import {
  forbidden,
  type McpEgressDecision,
  type McpEgressRequest,
  methodNotRouted,
  refuseMcpCall,
} from "./mcp-egress.ts";

/** What a built-in server lets the session send now, read on each exchange. */
export type BuiltinMcpJudgment =
  | {
      kind: "refused";
      message: string;
      agent: AgentError;
      /** Absent: refused with no receipt (the session pins no release). */
      reason?: Extract<McpCallRefusalReason, "server_off" | "no_actor">;
    }
  | {
      kind: "rule";
      rule: McpCallRule;
      /** What a `tools/call` the rule does not list is refused with. */
      toolRefused: { message: string; agent: AgentError };
    };

/** A built-in server's route: its rule, and the grant its calls carry. */
export type BuiltinMcpEgress = {
  /**
   * Where the proxy sends the exchanges: a path, which it resolves against
   * the authorizer it asked, a listener no worker reaches.
   */
  upstreamPath: string;
  judge(fenced: {
    sessionId: string;
    attemptId: string;
  }): Promise<BuiltinMcpJudgment>;
  /** The key the authorizer signs this server's grants with. */
  grantKey: () => Promise<Uint8Array>;
  now?: () => number;
};

/** Where a built-in server's refusals leave their receipt. */
export type BuiltinMcpAudit = {
  /** Read only for a refusal; absent, a refusal leaves no receipt. */
  refusals?: Pick<McpEgressStore, "sessionState" | "recordRefusal">;
  onReceiptError?: (error: unknown) => void;
};

/**
 * A built-in server's decision, after the token's attempt was fenced to its
 * session: the server's judgment, then the one MCP call decision on its
 * rule, then a grant for the fenced session. A refusal is FORBIDDEN with the
 * server's message, and leaves a receipt where the session has a release.
 */
export function createBuiltinMcpEgress(
  egress: BuiltinMcpEgress,
  audit: BuiltinMcpAudit = {},
) {
  const now = egress.now ?? Date.now;
  return async function decide(
    fenced: { sessionId: string; attemptId: string },
    request: McpEgressRequest,
  ): Promise<McpEgressDecision> {
    const refuse = async (
      reason: McpCallRefusalReason | undefined,
      { message, agent }: { message: string; agent: AgentError },
    ): Promise<McpEgressDecision> => {
      const { refusals } = audit;
      if (reason === undefined || refusals === undefined) {
        return forbidden(message, agent);
      }
      // Read for the receipt alone: a read that fails still refuses.
      let subject: McpSessionState | null;
      try {
        subject = await refusals.sessionState(fenced);
      } catch (error) {
        audit.onReceiptError?.(error);
        return forbidden(message, agent);
      }
      if (subject === null) return forbidden(message, agent);
      return refuseMcpCall(
        refusals,
        subject,
        fenced,
        request,
        { reason, message, agent },
        audit,
      );
    };
    const judged = await egress.judge(fenced);
    if (judged.kind === "refused") return refuse(judged.reason, judged);
    const verdict = decideMcpCall({
      server: request.server,
      rpc: request.rpc,
      rule: judged.rule,
    });
    if (verdict !== "allowed") {
      return refuse(
        verdict,
        verdict === "method_not_routed"
          ? methodNotRouted(request.rpc.method)
          : judged.toolRefused,
      );
    }
    const bearer = signBuiltinMcpGrant(await egress.grantKey(), fenced, now());
    return {
      kind: "granted",
      upstream: {
        url: egress.upstreamPath,
        headers: [["authorization", `Bearer ${bearer}`]],
      },
    };
  };
}
