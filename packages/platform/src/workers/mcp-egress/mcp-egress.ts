import { createHash } from "node:crypto";
import type { EgressUpstream } from "../../catalog/index.ts";
import type { McpEgressStore, RefusalRecord } from "../ports/mcp-egress.ts";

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

// The JSON-RPC methods a tool call takes. Resources, prompts, completions
// and the rest would reach the service account's data past the tool pins.
const ALLOWED_MCP_METHODS: ReadonlySet<string> = new Set([
  "initialize",
  "ping",
  "tools/list",
  "tools/call",
]);

/** Whether the egress routes a JSON-RPC method at all; a notification always passes. */
export function mcpMethodRouted(method: string): boolean {
  return ALLOWED_MCP_METHODS.has(method) || method.startsWith("notifications/");
}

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
  const { id, message } = record;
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
    code: "CREDENTIAL_UNBOUND",
    message,
    ...(recorded ? { receiptId: id } : {}),
  };
}

export function forbidden(message: string): McpEgressDecision {
  return { kind: "refused", status: 403, code: "FORBIDDEN", message };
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
