import { isStorableIdentifier } from "@werft-ai/contracts";
import { SessionServiceError } from "../../access-control/index.ts";
import {
  installationHostsRetry,
  installationHostsUnknown,
} from "../ports/installation-hosts.ts";
import type { WorkspaceMcpNetwork } from "../ports/workspace-mcp-store.ts";
import { refused } from "./refusals.ts";
import type { WorkspaceMcpRemoteDeps } from "./remote.ts";
import type { WorkspaceMcpServiceDeps } from "./service.ts";

/** Where a server URL may be registered and what its requests go out with. */
export function createWorkspaceMcpNetwork(
  deps: Pick<
    WorkspaceMcpServiceDeps,
    | "remote"
    | "serverUrlProblem"
    | "serverNetwork"
    | "privateRemote"
    | "publicRemote"
  >,
) {
  const { remote } = deps;

  function checkUrl(url: string): void {
    if (!isStorableIdentifier(url)) {
      throw refused(
        "url_invalid",
        "The URL may hold no control character or lone surrogate",
      );
    }
    if (!URL.canParse(url))
      throw refused("url_invalid", "The URL is not a URL");
    const parsed = new URL(url);
    if (
      parsed.username !== "" ||
      parsed.password !== "" ||
      parsed.hash !== "" ||
      url.includes("#")
    ) {
      throw refused(
        "url_invalid",
        "The URL may hold no user name, password or fragment",
      );
    }
    const problem = deps.serverUrlProblem(url);
    if (problem !== null) {
      throw refused(
        problem,
        problem === "url_insecure"
          ? "The URL must be https"
          : "The URL must name its host, not an address",
      );
    }
  }

  /**
   * What the URL resolves to, before anything is sent to it. A private one
   * only once the manager acknowledged it; plain http only for a private one.
   */
  async function judgedNetwork(
    url: string,
    acknowledged: boolean,
  ): Promise<WorkspaceMcpNetwork> {
    const judged = await deps.serverNetwork(url);
    if ("problem" in judged) {
      if (judged.problem === "unreachable") {
        throw new SessionServiceError(
          "BACKEND_UNAVAILABLE",
          "The server's name did not resolve",
          undefined,
          { reason_code: "mcp_unreachable" },
        );
      }
      if (
        judged.problem === "installation_hosts_unavailable" ||
        judged.problem === "installation_hosts_pending"
      ) {
        const unknown = installationHostsUnknown(
          judged.cause,
          judged.problem === "installation_hosts_pending",
        );
        const retry = installationHostsRetry(judged.cause);
        throw new SessionServiceError(
          "BACKEND_UNAVAILABLE",
          `${unknown.charAt(0).toUpperCase()}${unknown.slice(1)}; nothing was sent or saved${retry === undefined ? "" : ", try again"}`,
          retry,
          { reason_code: judged.problem },
        );
      }
      throw refused(
        "address_not_allowed",
        "The server resolves to an address this server may not call",
      );
    }
    if (judged.network === "private") {
      if (!acknowledged) {
        throw refused(
          "private_address_unacknowledged",
          "The server is on the internal network. Werft sends it the agents' MCP requests and the credential stored for it; send acknowledge_private: true once you have checked it is an MCP server you run",
        );
      }
      return "private";
    }
    if (new URL(url).protocol !== "https:") {
      throw refused(
        "url_insecure",
        "Plain http is only for a server on the internal network",
      );
    }
    return "public";
  }

  /**
   * What a server's requests go out with: its own origin under the policy
   * of the network it was registered on. Every other URL a public server
   * names (metadata, an authorization server elsewhere) is held to the
   * public policy too, since only newly registered servers are public; a
   * private one's, as one carried from the operator's list may hold, and
   * a server from before the network column stay under `remote`.
   */
  function remoteFor(server: {
    url: string;
    network: WorkspaceMcpNetwork | null;
  }): WorkspaceMcpRemoteDeps {
    const own =
      server.network === "private"
        ? deps.privateRemote
        : server.network === "public"
          ? deps.publicRemote
          : undefined;
    if (own === undefined) return remote;
    const elsewhere =
      server.network === "public" ? (deps.publicRemote ?? remote) : remote;
    const origin = new URL(server.url).origin;
    const at = (url: string) =>
      URL.canParse(url) && new URL(url).origin === origin ? own : elsewhere;
    return {
      http: (request) => at(request.url).http(request),
      allowsUrl: (url) => at(url).allowsUrl(url),
    };
  }

  return { checkUrl, judgedNetwork, remoteFor };
}
