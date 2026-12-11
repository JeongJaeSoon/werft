import { isIP } from "node:net";
import { egressHostOf } from "./egress-destinations-service.ts";
import type { EgressForwardRead } from "./ports/egress-forward.ts";

/**
 * The egress proxy's question about a destination off its lists: does the
 * workspace of the attempt that asks allow it. Asked for every connection,
 * so a row added opens the next one and a row taken away closes it. Judged
 * cheapest first: the token, the row, the credential routes' hosts as text,
 * then the installation's own hosts, which the answer carries for the proxy
 * to hold the addresses it dials off.
 */

export type EgressForwardAnswer =
  | {
      decision: "allow";
      network: "public" | "private";
      /** The installation's own hosts. */
      deny: string[];
      /** The workspace's credential route hosts at the asked port. */
      credential_hosts: string[];
      /** A private row is asked about again once its connection stands. */
      recheck?: true;
    }
  | { decision: "deny"; reason: "not_listed" | "credential_route" | "stale" };

export type EgressForwardOutcome =
  | { kind: "answer"; answer: EgressForwardAnswer }
  /** Not judged: the installation's own hosts are not told yet. */
  | { kind: "unavailable"; reasonCode: "installation_hosts_pending" };

export type EgressForwardServiceDeps = {
  read: EgressForwardRead;
  /** Whether a credential is carried to host:port for the workspace. */
  credentialRoute: (
    workspaceId: string,
    host: string,
    port: number,
  ) => Promise<boolean>;
  /** The hosts a credential is carried to for the workspace, at `port`. */
  credentialHosts: (workspaceId: string, port: number) => Promise<string[]>;
  /** The installation's own hosts; null while they are not all told. */
  installationHosts: () => Promise<readonly string[] | null>;
  /** Puts a refusal on the session's list, as the proxy's report would. */
  recordDenial: (report: {
    tokenHash: Uint8Array;
    host: string;
    port: number;
  }) => Promise<unknown>;
  /** A refusal that could not be recorded; the answer goes out all the same. */
  recordFailed: (error: unknown) => void;
};

/**
 * The host as the table keeps it, or null when no row can name it: a name
 * only as the table writes it, an address in the table's one spelling
 * (`2001:db8::0:1` finds the row for `2001:db8::1`).
 */
export function forwardHostOf(host: string): string | null {
  const kept = egressHostOf(host);
  if (kept === null) return null;
  return isIP(kept) !== 0 || kept === host ? kept : null;
}

export function createEgressForwardService(deps: EgressForwardServiceDeps) {
  async function refuse(
    tokenHash: Uint8Array,
    host: string,
    port: number,
    reason: "not_listed" | "credential_route",
  ): Promise<EgressForwardOutcome> {
    try {
      await deps.recordDenial({ tokenHash, host, port });
    } catch (error) {
      deps.recordFailed(error);
    }
    return { kind: "answer", answer: { decision: "deny", reason } };
  }

  return {
    async answer(question: {
      tokenHash: Uint8Array;
      host: string;
      port: number;
    }): Promise<EgressForwardOutcome> {
      const { tokenHash, port } = question;
      const host = forwardHostOf(question.host);
      const found = await deps.read.find({
        tokenHash,
        host: host ?? question.host,
        port,
      });
      if (found.outcome === "invalid_token" || found.outcome === "stale") {
        return {
          kind: "answer",
          answer: { decision: "deny", reason: "stale" },
        };
      }
      if (host === null || found.outcome === "unlisted") {
        return refuse(tokenHash, question.host, port, "not_listed");
      }
      // A row that was added before a model connection or MCP server took
      // the same host:port is closed here, whatever order they came in.
      if (await deps.credentialRoute(found.workspaceId, host, port)) {
        return refuse(tokenHash, host, port, "credential_route");
      }
      const [deny, credentialHosts] = await Promise.all([
        deps.installationHosts(),
        deps.credentialHosts(found.workspaceId, port),
      ]);
      // Untold, a public row waits too: its name may answer one of them.
      if (deny === null) {
        return {
          kind: "unavailable",
          reasonCode: "installation_hosts_pending",
        };
      }
      return {
        kind: "answer",
        answer: {
          decision: "allow",
          network: found.network,
          deny: [...deny],
          credential_hosts: credentialHosts,
          ...(found.network === "private" ? { recheck: true as const } : {}),
        },
      };
    },
  };
}

export type EgressForwardService = ReturnType<
  typeof createEgressForwardService
>;
