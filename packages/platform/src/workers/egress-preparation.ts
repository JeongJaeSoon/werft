import {
  type EgressForwardOutcome,
  type EgressForwardServiceDeps,
  forwardHostOf,
  openedAddress,
  rulesOnWire,
} from "./egress-forward-service.ts";
import type {
  EgressClientAddress,
  EgressForwardFinding,
} from "./ports/egress-forward.ts";

/** What the workspace sets for an address, for every agent alike. */
export type WorkspaceAddress = {
  /** Unlisted where a key of the workspace's goes to it. */
  found: EgressForwardFinding;
  blocks: NonNullable<
    Extract<EgressForwardFinding, { outcome: "listed" }>["rules"]
  >;
};

/**
 * Whether a repository's preparation may read an address: only what the whole
 * workspace allows its sessions, for what it makes is every agent's, and no
 * address a key goes to. Null for a trace id that is no preparation's.
 */
export const createEgressPreparationAnswer =
  (
    deps: Pick<
      EgressForwardServiceDeps,
      | "credentialHosts"
      | "credentialRoute"
      | "installationHosts"
      | "modelEndpoint"
    > & {
      asking(
        traceHash: Uint8Array,
        client: EgressClientAddress,
      ): Promise<{ id: string; workspaceId: string } | null>;
      find(where: {
        workspaceId: string;
        host: string;
        port: number;
      }): Promise<WorkspaceAddress>;
    },
  ) =>
  async (question: {
    tokenHash: Uint8Array;
    host: string;
    port: number;
    client: EgressClientAddress;
  }): Promise<EgressForwardOutcome | null> => {
    const run = await deps.asking(question.tokenHash, question.client);
    if (run === null) return null;
    const { port } = question;
    const host = forwardHostOf(question.host);
    const { found, blocks }: WorkspaceAddress =
      host === null
        ? { found: { outcome: "unlisted" }, blocks: [] }
        : await deps.find({ workspaceId: run.workspaceId, host, port });
    const opened =
      host !== null && found.outcome === "listed"
        ? await openedAddress(deps, found, host, port)
        : null;
    const [deny, routed] = await Promise.all([
      deps.installationHosts(),
      deps.credentialHosts(run.workspaceId, port),
    ]);
    if (deny === null) {
      return { kind: "unavailable", reasonCode: "installation_hosts_pending" };
    }
    const network = opened?.network ?? "public";
    // An empty list of rules is no answer to the proxy.
    const blocked = blocks.length === 0 ? undefined : blocks;
    const rules = opened === null ? blocked : opened.rules;
    return {
      kind: "answer",
      answer: {
        decision: "preparation",
        id: run.id,
        opened: opened !== null,
        network,
        deny: [...deny],
        credential_hosts: opened?.asCredentialHost
          ? routed.filter((one) => one !== host)
          : routed,
        ...(network === "private" ? { recheck: true as const } : {}),
        ...(rules === undefined ? {} : { rules: rulesOnWire(rules) }),
      },
    };
  };
