import { createHash } from "node:crypto";
import type { EgressUpstream } from "../../catalog/index.ts";
import type {
  McpCallRefusalReason,
  McpCallRefusalRecord,
  McpEgressStore,
  RefusalRecord,
} from "../ports/mcp-egress.ts";

export type McpEgressRequest = {
  /** The `<name>` of the proxy's `/mcp/<name>` route. */
  server: string;
  /** The JSON-RPC request, as the proxy read it; null fields for a GET or DELETE. */
  rpc: { method: string | null; tool: string | null };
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
};

export type McpEgressDecision =
  | { kind: "granted"; upstream: EgressUpstream }
  | {
      kind: "refused";
      status: 403;
      code: "CREDENTIAL_UNBOUND" | "FORBIDDEN";
      message: string;
      receiptId?: string;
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
  store: { recordRefusal(record: RefusalRecord<Result>): Promise<void> },
  record: RefusalRecord<Result>,
  deps: { onReceiptError?: (error: unknown) => void },
): Promise<McpEgressDecision> {
  const { id, code, message } = record;
  let recorded = true;
  try {
    await store.recordRefusal(record);
  } catch (error) {
    recorded = false;
    deps.onReceiptError?.(error);
  }
  return {
    kind: "refused",
    status: 403,
    code,
    message,
    ...(recorded ? { receiptId: id } : {}),
  };
}

export function forbidden(message: string): McpEgressDecision {
  return { kind: "refused", status: 403, code: "FORBIDDEN", message };
}

/** Who and what a session's MCP refusal names in its receipt. */
export type McpRefusalSubject = {
  ownerId: string;
  agentId: string;
  releaseId: string;
  turnId: string | null;
  actor: RefusalRecord<unknown>["actor"];
};

/**
 * A refusal by the server's own rule or setting: FORBIDDEN with its message,
 * as without a receipt, and a receipt naming the server, the reason and the
 * called tool, never its arguments. The same refusal in the same turn,
 * asked again, names one receipt.
 */
export function refuseMcpCall(
  store: {
    recordRefusal(record: McpCallRefusalRecord): Promise<void>;
  },
  subject: McpRefusalSubject,
  fenced: { sessionId: string; attemptId: string },
  request: McpEgressRequest,
  refusal: { reason: McpCallRefusalReason; message: string },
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
  return recordAndRefuse(
    store,
    {
      id,
      code: "FORBIDDEN",
      ownerId: subject.ownerId,
      sessionId: fenced.sessionId,
      turnId: subject.turnId,
      status,
      actor: subject.actor,
      result: {
        attempt_id: fenced.attemptId,
        agent_id: subject.agentId,
        release_id: subject.releaseId,
        server_id: request.server,
        reason: refusal.reason,
        ...(tool === null ? {} : { tool }),
      },
      message: refusal.message,
    },
    deps,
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
    if (state === null || state.server === null) {
      return forbidden("The session's release names no MCP server");
    }
    if (request.server !== state.server) {
      return forbidden("The egress token is for another MCP server");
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
      deps,
    );
  };
}
