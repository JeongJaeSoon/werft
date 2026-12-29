import {
  SESSION_EXTENSIONS_BYTES,
  sessionExtensionBytes,
  type WorkspaceMcpLeftOut,
  type WorkspaceMcpLeftOutReason,
  type WorkspaceMcpStart,
} from "@werft-ai/contracts";
import type { WorkspaceMcpToolsIncomplete } from "../ports/workspace-mcp-store.ts";

type Entry = WorkspaceMcpStart["servers"][number];

export type SessionExtensionCandidate = {
  /** As the snapshot would carry it: the tools the agent may call. */
  entry: Entry;
  /** An agent manager put it on for this agent (`agent_workspace_mcp_servers`). */
  agentLevel: boolean;
  /** The agent's last call to it, from the MCP egress receipts; null for none read. */
  lastCalledAt: Date | null;
  createdAt: Date;
  /** Why its last list read stopped before the end (`tools_incomplete`). */
  toolsIncomplete: WorkspaceMcpToolsIncomplete | null;
};

/** What one entry costs of the snapshot: itself and the comma after it. */
function costOf(entry: Entry): number {
  return sessionExtensionBytes(entry) + 1;
}

/** Why no session can carry the server, whatever else it holds; null when one can. */
export function whyNoSessionCarries(server: {
  entry: Entry;
  toolsIncomplete: WorkspaceMcpToolsIncomplete | null;
}): "server_too_large" | "tools_unfinished" | null {
  if (server.toolsIncomplete === "unfinished") return "tools_unfinished";
  return server.toolsIncomplete === "too_large" ||
    costOf(server.entry) > SESSION_EXTENSIONS_BYTES
    ? "server_too_large"
    : null;
}

function ahead(
  a: SessionExtensionCandidate,
  b: SessionExtensionCandidate,
): number {
  if (a.agentLevel !== b.agentLevel) return a.agentLevel ? -1 : 1;
  const called =
    (b.lastCalledAt?.getTime() ?? -Infinity) -
    (a.lastCalledAt?.getTime() ?? -Infinity);
  if (called !== 0 && !Number.isNaN(called)) return called;
  const created = a.createdAt.getTime() - b.createdAt.getTime();
  if (created !== 0) return created;
  return a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0;
}

/**
 * The servers a session carries, whole, and the ones it leaves out, with
 * why. In order (the agent's own, then the ones it called last, then the
 * oldest registered), servers ride until the next would pass
 * SESSION_EXTENSIONS_BYTES; it and every one after it are left out. A server
 * no session could carry is left out wherever it stands and takes nothing.
 * No server ever rides with some of its tools. `carried` keeps the order the
 * candidates came in; `leftOut` is in the ride order.
 */
export function orderSessionExtensions(
  candidates: readonly SessionExtensionCandidate[],
): { carried: Entry[]; leftOut: WorkspaceMcpLeftOut } {
  const reasons = new Map<string, WorkspaceMcpLeftOutReason>();
  let used = 0;
  let full = false;
  const ordered = [...candidates].sort(ahead);
  for (const candidate of ordered) {
    const alone = whyNoSessionCarries(candidate);
    if (alone !== null) {
      reasons.set(candidate.entry.id, alone);
      continue;
    }
    const cost = costOf(candidate.entry);
    if (full || used + cost > SESSION_EXTENSIONS_BYTES) {
      full = true;
      reasons.set(candidate.entry.id, "session_full");
      continue;
    }
    used += cost;
  }
  return {
    carried: candidates
      .filter((candidate) => !reasons.has(candidate.entry.id))
      .map((candidate) => candidate.entry),
    leftOut: ordered.flatMap((candidate) => {
      const reason = reasons.get(candidate.entry.id);
      return reason === undefined
        ? []
        : [
            {
              id: candidate.entry.id,
              name: candidate.entry.name,
              tools: candidate.entry.tools.length,
              reason,
            },
          ];
    }),
  };
}
