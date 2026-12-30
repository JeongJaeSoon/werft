import { createHash } from "node:crypto";
import {
  type AgentError,
  agentError,
  agentErrorIdOf,
} from "@werft-ai/contracts/agent-error";
import type { McpConfirmReply } from "@werft-ai/system/mcp-confirm";
import type { GivenDigests } from "@werft-ai/system/web-addresses";
import type {
  EgressUpstream,
  WorkspaceMcpToolBlocker,
} from "../../catalog/index.ts";
import type {
  McpCallRefusalReason,
  McpCallRefusalRecord,
  McpEgressStore,
  McpRefusalCap,
  McpRoutine,
  RefusalReceiptId,
  RefusalRecord,
} from "../ports/mcp-egress.ts";

export type McpEgressRequest = {
  /** The `<name>` of the proxy's `/mcp/<name>` route. */
  server: string;
  /** Another server the registered one stands for (`mcpPartsOf`). */
  part?: string | undefined;
  /** The JSON-RPC request, as the proxy read it; null fields for a GET or DELETE. */
  rpc: { method: string | null; tool: string | null };
  /** The answer to the server's own question that a tool call carries. */
  confirm?: McpConfirmReply | undefined;
  /** An exchange already under way asking again. */
  regrant: boolean;
  /**
   * The proxy keeps to a grant's `allow` mark (it sent
   * `x-werft-egress-features: registered-upstream`); false for one from
   * before it.
   */
  registeredUpstream?: boolean;
  /**
   * The proxy keeps to the `private` mark and its deny list (it sent
   * `registered-private-upstream`).
   */
  registeredPrivateUpstream?: boolean;
  /**
   * The proxy reads a deny list on a grant under the public rules (it sent
   * `registered-public-deny`).
   */
  registeredPublicDeny?: boolean;
  /**
   * The account (`EgressUpstream.account`) the exchange's MCP session was
   * begun on; absent for one in no session, or from a proxy before the mark.
   */
  sessionAccount?: string;
  /**
   * What the call puts into the tool, by digest: asked for in an assistant's
   * session alone (`EGRESS_TOOL_INPUT_REQUIRED_REASON`).
   */
  given?: GivenDigests | undefined;
  /** With it, `approvalInputHash` of the call as it goes out. */
  inputHash?: string | undefined;
  /** The proxy says both when asked (it sent `tool-input`). */
  toolInput?: boolean;
  /** The proxy's id for the exchange asking, the same while it asks again. */
  exchangeId?: string | undefined;
};

export type McpEgressDecision =
  | {
      kind: "granted";
      upstream: EgressUpstream;
      /** The call is to a connected tool its server marked read-only. */
      reads?: true;
    }
  | {
      kind: "refused";
      status: 403;
      code: "CREDENTIAL_UNBOUND" | "FORBIDDEN";
      message: string;
      receiptId?: string;
      /** Told to the egress proxy: one from before `agent` words these itself. */
      reasonCode?: string;
      /**
       * What the agent is told. It may go into an answer others see, so it
       * never says that a person's own account is what ended.
       */
      agent?: AgentError;
    }
  /** Not decided this once (a private server's deny list); asked again. */
  | { kind: "unavailable"; reasonCode: string; message: string };

const CATALOG_MOVED_MESSAGE =
  "The MCP server changed in the catalog since this attempt was claimed";

// A fixed namespace for receipt ids, so the same refusal names one receipt.
const RECEIPT_NAMESPACE = Buffer.from(
  "6d3f1c52b0e74c0b9a4e2f7d81c05a39",
  "hex",
);

/** RFC 9562 version 5: SHA-1 of the namespace and the name. */
export function uuidV5(name: string): string {
  const bytes = createHash("sha1")
    .update(RECEIPT_NAMESPACE)
    .update(name, "utf8")
    .digest()
    .subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Writes the refusal's receipt, then refuses. A receipt that cannot be
 * written still refuses, only without naming it.
 */
export async function recordAndRefuse<Result>(
  store: {
    recordRefusal(
      record: RefusalRecord<Result>,
      cap?: McpRefusalCap,
    ): Promise<RefusalReceiptId>;
  },
  record: RefusalRecord<Result>,
  agent: AgentError,
  deps: { onReceiptError?: (error: unknown) => void },
  cap?: McpRefusalCap,
): Promise<McpEgressDecision> {
  const { code, message } = record;
  let receiptId: string | null = record.id;
  try {
    const named = await store.recordRefusal(record, cap);
    if (typeof named === "string") receiptId = named;
  } catch (error) {
    receiptId = null;
    deps.onReceiptError?.(error);
  }
  return {
    kind: "refused",
    status: 403,
    code,
    message,
    ...(receiptId === null
      ? { agent }
      : { receiptId, agent: { ...agent, id: agentErrorIdOf(receiptId) } }),
  };
}

/**
 * A turn's refusals by the servers' own rules that get a receipt each: an
 * agent calling name after name it does not have adds one summary past it,
 * not a row per name.
 */
export const MCP_REFUSALS_PER_TURN = 50;

export function forbidden(
  message: string,
  agent: AgentError,
): McpEgressDecision {
  return { kind: "refused", status: 403, code: "FORBIDDEN", message, agent };
}

export const methodNotRouted = (method: string | null) => ({
  message: `JSON-RPC method ${method} is not routed`,
  agent: agentError("BAD_REQUEST", {
    fill: { problem: "This method of the MCP server is not carried." },
  }),
});

/** Who and what a session's MCP refusal names in its receipt. */
export type McpRefusalSubject = {
  ownerId: string;
  agentId: string;
  releaseId: string;
  turnId: string | null;
  actor: RefusalRecord<unknown>["actor"];
  routine?: McpRoutine | null;
};

/**
 * A refusal by the server's own rule or setting: FORBIDDEN with its message,
 * as without a receipt, and a receipt naming the server, the reason and the
 * called tool, never its arguments. The same refusal in the same turn,
 * asked again, names one receipt, and past `MCP_REFUSALS_PER_TURN` the turn's
 * new ones share its summary receipt.
 */
export function refuseMcpCall(
  store: {
    recordRefusal(
      record: McpCallRefusalRecord,
      cap?: McpRefusalCap,
    ): Promise<RefusalReceiptId>;
  },
  subject: McpRefusalSubject,
  fenced: { sessionId: string; attemptId: string },
  request: McpEgressRequest,
  refusal: {
    reason: McpCallRefusalReason;
    message: string;
    agent: AgentError;
    blockedBy?: WorkspaceMcpToolBlocker | undefined;
  },
  deps: { onReceiptError?: (error: unknown) => void },
): Promise<McpEgressDecision> {
  const { tool } = request.rpc;
  const status = request.regrant ? "unknown" : "failed";
  const id = uuidV5(
    JSON.stringify([
      fenced.attemptId,
      request.server,
      refusal.reason,
      request.rpc.method,
      tool,
      subject.turnId,
      status,
    ]),
  );
  const base: Omit<McpCallRefusalRecord, "id" | "result" | "message"> = {
    code: "FORBIDDEN",
    ownerId: subject.ownerId,
    sessionId: fenced.sessionId,
    turnId: subject.turnId,
    status,
    actor: subject.actor,
  };
  const named = {
    attempt_id: fenced.attemptId,
    agent_id: subject.agentId,
    release_id: subject.releaseId,
    server_id: request.server,
    ...subject.routine,
  };
  return recordAndRefuse(
    store,
    {
      ...base,
      id,
      result: {
        ...named,
        reason: refusal.reason,
        ...(tool === null ? {} : { tool }),
        ...(refusal.blockedBy === undefined
          ? {}
          : { blocked_by: refusal.blockedBy }),
      },
      message: refusal.message,
    },
    refusal.agent,
    deps,
    {
      limit: MCP_REFUSALS_PER_TURN,
      summary: {
        ...base,
        id: uuidV5(
          JSON.stringify([
            fenced.attemptId,
            "more_refusals",
            subject.turnId,
            status,
          ]),
        ),
        // The server of the call that first went past the cap.
        result: { ...named, reason: "more_refusals" },
        message: `More MCP refusals in this turn than the ${MCP_REFUSALS_PER_TURN} recorded one by one`,
      },
    },
  );
}

/**
 * The route of a name neither built in nor one of the session's workspace
 * servers. The installation catalog MCP is retired, so nothing is granted:
 * the retired catalog server the session's release named is refused as
 * `catalog_moved` with a receipt where one can be written, as it was once
 * the catalog held no server, and any other name is FORBIDDEN. Neither is
 * asked again.
 */
export function createMcpEgress(deps: {
  store: McpEgressStore;
  /** Told when a refusal's receipt could not be written. */
  onReceiptError?: (error: unknown) => void;
}) {
  const { store } = deps;
  return async function decide(
    fenced: { sessionId: string; attemptId: string },
    request: McpEgressRequest,
  ): Promise<McpEgressDecision> {
    const state = await store.sessionState(fenced);
    const unavailable = agentError("MCP_SERVER_UNAVAILABLE");
    if (state === null || state.server === null) {
      return forbidden(
        "This session's settings name no MCP server",
        unavailable,
      );
    }
    if (request.server !== state.server) {
      return forbidden(
        "The egress token is for another MCP server",
        unavailable,
      );
    }
    const why = "catalog_moved";
    const status = request.regrant ? "unknown" : "failed";
    const receiptId = uuidV5(
      JSON.stringify([
        fenced.attemptId,
        state.server,
        why,
        state.turnId,
        status,
      ]),
    );
    return recordAndRefuse(
      store,
      {
        id: receiptId,
        code: "CREDENTIAL_UNBOUND",
        ownerId: state.ownerId,
        sessionId: fenced.sessionId,
        turnId: state.turnId,
        status,
        actor: state.actor,
        result: {
          attempt_id: fenced.attemptId,
          agent_id: state.agentId,
          release_id: state.releaseId,
          server_id: state.server,
          reason: why,
        },
        message: CATALOG_MOVED_MESSAGE,
      },
      unavailable,
      deps,
    );
  };
}
