import { isIP } from "node:net";
import {
  type CreateEgressDestinationRequest,
  type DeleteEgressDestinationResponse,
  EGRESS_DESTINATION_DEFAULT_PORT,
  type EgressDestination,
  type EgressDestinationList,
  parseEgressDestinationId,
} from "@werft-ai/contracts";
import { classifyAddress } from "@werft-ai/system";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  readsPresentTeamOnly,
  requirePermitted,
  requirePermittedOnceConfirmed,
  SessionServiceError,
} from "../access-control/index.ts";
import { installationHostsRefusal } from "../extensions/index.ts";
import { egressEntryRulesOf } from "./egress-entry-rules.ts";
import { PUBLIC_PACKAGE_HOSTS } from "./package-registries.ts";

export { egressHostsOpening } from "@werft-ai/system";

import type {
  EgressDestinationChange,
  EgressDestinationNetworkCheck,
  EgressDestinationRecord,
  EgressDestinationStore,
} from "./ports/egress-destinations.ts";

// Allowed addresses: what a workspace's agents may reach without a
// credential. Owners and admins list, add and remove them from a signed-in
// console session. Nothing here opens a connection: the egress proxy asks.

export type EgressDestinationServiceDeps = {
  authorization: AuthorizationPolicy;
  store: EgressDestinationStore;
  /** The one judgment a model connection's endpoint has too. */
  network: EgressDestinationNetworkCheck;
  /**
   * Which host:port pairs a credential is carried to for the workspace. An
   * allowed address for one is saved and listed with `notice`
   * `credential_route`: the credential route keeps serving it, and only a
   * model connection's endpoint also opens for a session's own calls. A
   * public package registry's is `packages_route`. Left out, none is marked.
   */
  routedHosts?: (
    workspaceId: string,
  ) => Promise<(host: string, port: number) => boolean>;
  /**
   * Which of those a session may also call itself: its row is listed with
   * `direct_calls`. Left out, none is.
   */
  directHosts?: (
    workspaceId: string,
  ) => Promise<(host: string, port: number) => boolean>;
  /**
   * The installation's package download hosts, `host:port` as saved: the
   * packages route alone follows a redirect there, so a worker never
   * reaches one straight.
   */
  redirectHosts: () => Promise<readonly string[]>;
  /** A name's addresses as it answers now. */
  resolve: (host: string) => Promise<string[]>;
  /**
   * The hosts monitoring data goes to, the server's own and an engine's, as
   * host keys. Workers send it through the ingest listener; a direct route
   * would hand a compromised worker the collector, on any port.
   */
  collectorHosts?: () => Promise<readonly string[]>;
  newId?: () => string;
};

const refused = (reasonCode: string, message: string) =>
  new SessionServiceError("BAD_REQUEST", message, undefined, {
    reason_code: reasonCode,
  });

export const packagesRedirectHostRefused = () =>
  refused(
    "packages_redirect_host",
    "This host:port is on the installation's package download hosts (Session rules), which only the packages route follows a redirect to; it cannot also be an allowed address",
  );

const REFUSED: Record<EgressAddressRefusal, () => SessionServiceError> = {
  host_invalid: () =>
    refused(
      "host_invalid",
      "An allowed address is one exact name or IP address, or *. and a name of two labels or more (*.example.com), with no other wildcard, scheme, path or port (the port is its own field)",
    ),
  trace_collector_host: () =>
    refused(
      "trace_collector_host",
      "This is the trace collector's host. Agents send spans through the installation, never to the collector directly, so it cannot be an allowed address",
    ),
  packages_redirect_host: packagesRedirectHostRefused,
  resolves_to_private: () =>
    refused(
      "resolves_to_private",
      "This name resolves to a private address, so it cannot be an allowed address. Write a private destination as its IP address and send acknowledge_private: true",
    ),
};

export type EgressAddressRefusal =
  | "host_invalid"
  | "trace_collector_host"
  | "packages_redirect_host"
  | "resolves_to_private";

export type EgressAddressRules = Pick<
  EgressDestinationServiceDeps,
  "redirectHosts" | "resolve" | "collectorHosts"
>;

/**
 * A name is refused when it answers a private address, since only an address
 * literal is allowed as private. A name that does not resolve is left to the
 * network judgment that follows.
 */
async function nameRefusal(
  rules: EgressAddressRules,
  host: string,
): Promise<EgressAddressRefusal | null> {
  const answers = await rules.resolve(host).catch(() => null);
  return (answers ?? []).some((answer) => classifyAddress(answer) === "private")
    ? "resolves_to_private"
    : null;
}

/**
 * Every judgment an address passes before the network it resolves to,
 * whoever allows it, the console or a carry of an old list: its form, the
 * trace collector, the package download hosts, and a name's private answers.
 */
export async function egressAddressRefusal(
  rules: EgressAddressRules,
  text: string,
  port: number,
): Promise<{ host: string } | { refused: EgressAddressRefusal }> {
  // A wildcard names no one host to judge here: the proxy resolves and
  // judges each name it opens, and a credential route or a package download
  // host under it still takes its own requests first.
  if (text.startsWith("*.")) {
    const wildcard = egressWildcardOf(text);
    return wildcard === null ? { refused: "host_invalid" } : { host: wildcard };
  }
  const host = egressHostOf(text);
  if (host === null) return { refused: "host_invalid" };
  if ((await rules.collectorHosts?.())?.includes(host))
    return { refused: "trace_collector_host" };
  if (
    redirectHostOverlaps(await rules.redirectHosts(), [{ host, port }]).length >
    0
  ) {
    return { refused: "packages_redirect_host" };
  }
  const byAnswers = isIP(host) === 0 ? await nameRefusal(rules, host) : null;
  return byAnswers === null ? { host } : { refused: byAnswers };
}

/**
 * The host as it is kept and compared: a name in lower case ASCII (an
 * international one as punycode) without a trailing dot, or an address as
 * written, IPv6 without brackets. Null for anything else: a wildcard, a
 * port, a path or scheme, a zone id, a name the URL parser would read as an
 * address.
 */
export function egressHostOf(text: string): string | null {
  const bare =
    text.startsWith("[") && text.endsWith("]") ? text.slice(1, -1) : text;
  if (/[*%/\\@?#\s]/.test(bare)) return null;
  const literal = isIP(bare);
  if (literal === 4) return bare;
  if (literal === 6) {
    // isIP takes some spellings the URL parser refuses, such as
    // "0:0::0:0:0.0.0.1": no host either can open.
    return URL.parse(`http://[${bare}]/`)?.hostname.slice(1, -1) ?? null;
  }
  if (bare.includes(":") || bare !== text) return null;
  let host: string;
  try {
    host = new URL(`http://${bare}/`).hostname.replace(/\.$/, "");
  } catch {
    return null;
  }
  // "1.2.3" or "0x7f.1" come back as an address: not a name.
  if (isIP(host) !== 0) return null;
  if (host.length === 0 || host.length > 253) return null;
  const labels = host.split(".");
  const label = /^[a-z0-9](?:[a-z0-9_-]{0,61}[a-z0-9])?$/;
  return labels.every((one) => label.test(one)) ? host : null;
}

/**
 * `*.` and a name of two labels or more, as `egressHostOf` keeps the name;
 * null for anything else: `*`, `*.com`, a second or inner `*`, an address.
 */
export function egressWildcardOf(text: string): string | null {
  if (!text.startsWith("*.")) return null;
  const rest = egressHostOf(text.slice(2));
  if (rest === null || isIP(rest) !== 0 || !rest.includes(".")) return null;
  return `*.${rest}`;
}

/**
 * The package download hosts, as saved, that are also an allowed address:
 * the same host as `egressHostOf` keeps it, at the same port. Neither list
 * takes a wildcard, so no entry stands for another name.
 */
export function redirectHostOverlaps(
  redirectHosts: readonly string[],
  allowed: readonly { host: string; port: number }[],
): string[] {
  const keys = new Set(
    allowed.map(({ host, port }) => `${egressHostOf(host) ?? host}:${port}`),
  );
  return redirectHosts.filter((entry) => {
    const key = redirectKeyOf(entry);
    return key !== null && keys.has(key);
  });
}

function redirectKeyOf(entry: string): string | null {
  const colon = entry.lastIndexOf(":");
  const host = egressHostOf(entry.slice(0, colon));
  return host === null ? null : `${host}:${Number(entry.slice(colon + 1))}`;
}

/**
 * The entries of a new package download list that overlap an allowed
 * address the list it replaces did not already overlap. Removing an
 * overlapping entry, or adding or removing one that overlaps nothing, adds
 * none: a list held by an address in another workspace can still be edited.
 */
export function addedRedirectHostOverlaps(
  before: readonly string[],
  after: readonly string[],
  allowed: readonly { host: string; port: number }[],
): string[] {
  const kept = new Set(
    redirectHostOverlaps(before, allowed).map(redirectKeyOf),
  );
  return redirectHostOverlaps(after, allowed).filter(
    (entry) => !kept.has(redirectKeyOf(entry)),
  );
}

const viewOf = (
  record: EgressDestinationRecord,
  routed: ((host: string, port: number) => boolean) | undefined,
  direct: ((host: string, port: number) => boolean) | undefined,
): EgressDestination => ({
  id: record.id,
  agent_id: record.agentId,
  host: record.host,
  port: record.port,
  ...(record.kind === "block" ? { kind: record.kind } : {}),
  network: record.network,
  source: record.source,
  methods: record.methods,
  path_patterns: record.pathPatterns,
  created_by:
    record.createdBy === null
      ? null
      : {
          user_id: record.createdBy.userId,
          display_name: record.createdBy.displayName,
        },
  created_at: record.createdAt.toISOString(),
  ...(record.lastUsedOn === undefined
    ? {}
    : { last_used_on: record.lastUsedOn }),
  ...(routed?.(record.host, record.port) === true
    ? {
        notice: PUBLIC_PACKAGE_HOSTS.includes(record.host)
          ? ("packages_route" as const)
          : ("credential_route" as const),
      }
    : {}),
  ...(record.kind !== "block" && direct?.(record.host, record.port) === true
    ? { direct_calls: true as const }
    : {}),
});

/** A block names a whole host:port. */
function blockRules(body: CreateEgressDestinationRequest) {
  if (
    body.methods != null ||
    body.path_patterns !== undefined ||
    body.preset !== undefined
  ) {
    throw refused(
      "block_narrowed",
      "A block shuts the whole address: it takes no methods, path patterns or preset",
    );
  }
  return { methods: null, pathPatterns: [] };
}

function blockHost(text: string): string {
  const host = text.startsWith("*.")
    ? egressWildcardOf(text)
    : egressHostOf(text);
  if (host === null) throw REFUSED.host_invalid();
  return host;
}

/** The signed-in person behind a console session; any other caller is refused. */
function consoleUser(caller: Caller): string {
  const userId = caller.actor?.userId;
  if (
    caller.subject.surface.kind !== "web" ||
    caller.subject.principal?.kind !== "user" ||
    !userId
  ) {
    throw new SessionServiceError(
      "FORBIDDEN",
      "Allowed addresses are read and changed from a signed-in console session, not with an API key",
      undefined,
      { reason_code: "web_session_required" },
    );
  }
  return userId;
}

export function createEgressDestinationService(
  deps: EgressDestinationServiceDeps,
) {
  const { authorization, store } = deps;
  const newId = deps.newId ?? (() => crypto.randomUUID());

  async function manager(caller: Caller): Promise<EgressDestinationChange> {
    await requirePermitted(authorization, caller, "workspace.manage", {
      kind: "workspace",
      id: caller.ownerId,
    });
    return changeBy(caller);
  }

  const changeBy = (caller: Caller): EgressDestinationChange => ({
    principal: caller,
    actorUserId: consoleUser(caller),
    workspaceId: caller.ownerId,
  });

  /** What host:port resolves to; private only once acknowledged. */
  async function judged(
    host: string,
    port: number,
    acknowledged: boolean,
  ): Promise<"public" | "private"> {
    const at = isIP(host) === 6 ? `[${host}]` : host;
    const verdict = await deps.network(`https://${at}:${port}/`);
    if ("problem" in verdict) {
      if (verdict.problem === "unreachable") {
        throw new SessionServiceError(
          "BACKEND_UNAVAILABLE",
          "The address's name did not resolve; nothing was saved",
          undefined,
          { reason_code: "unreachable" },
          "address_unresolved",
        );
      }
      if (verdict.problem === "address_not_allowed") {
        throw refused(
          "address_not_allowed",
          "No allowed address may resolve to a metadata, loopback, link-local or unspecified address, or to one of this installation's own; nothing was saved",
        );
      }
      throw installationHostsRefusal(
        { ...verdict, problem: verdict.problem },
        (unknown) =>
          `${unknown.charAt(0).toUpperCase()}${unknown.slice(1)}; nothing was saved`,
      );
    }
    if (verdict.network === "private" && !acknowledged) {
      throw refused(
        "private_address_unacknowledged",
        "The address is on the internal network. Agents' code reaches it with no credential and no request check; send acknowledge_private: true once you have checked they should",
      );
    }
    return verdict.network;
  }

  /** Every judgment an address passes before it is allowed, and what it resolves to. */
  async function judge(
    text: string,
    port: number,
    acknowledgedPrivate: boolean,
  ): Promise<{ host: string; network: "public" | "private" }> {
    const rule = await egressAddressRefusal(deps, text, port);
    if ("refused" in rule) {
      // A name no IP address of it could stand in for is told so first.
      const host = egressHostOf(text);
      if (rule.refused === "resolves_to_private" && host !== null) {
        await judged(host, port, true);
      }
      throw REFUSED[rule.refused]();
    }
    // A wildcard is public: the proxy holds each name under it to public
    // answers, request by request.
    if (rule.host.startsWith("*."))
      return { host: rule.host, network: "public" };
    // The name is resolved again for the network judgment, and the answer
    // may differ from the one the refusal above read (a lookup that failed or
    // answered public). Only an address literal is kept as private, so a
    // name the network judgment finds private is refused, acknowledged or not.
    const named = isIP(rule.host) === 0;
    const network = await judged(rule.host, port, acknowledgedPrivate || named);
    if (named && network === "private") throw REFUSED.resolves_to_private();
    return { host: rule.host, network };
  }

  /** A row as the API says it, with what the workspace's routes make of it now. */
  async function viewer(workspaceId: string) {
    const [routed, direct] = await Promise.all([
      deps.routedHosts?.(workspaceId),
      deps.directHosts?.(workspaceId),
    ]);
    return (record: EgressDestinationRecord) => viewOf(record, routed, direct);
  }

  return {
    judge,

    async list(caller: Caller): Promise<EgressDestinationList> {
      const change = await manager(caller);
      const records = await store.list(change.workspaceId);
      return { items: records.map(await viewer(change.workspaceId)) };
    },

    /**
     * What one agent may reach, read only: the workspace's admins and the
     * agent's admins, from a console session.
     */
    async listOfAgent(
      caller: Caller,
      rawAgentId: string,
    ): Promise<EgressDestinationList> {
      const agentId = rawAgentId.toLowerCase();
      await requirePermitted(authorization, caller, "egress_destination.read", {
        kind: "agent",
        id: agentId,
      });
      consoleUser(caller);
      // A manager is allowed whatever the id names.
      const records = await store.listOfAgent({
        workspaceId: caller.ownerId,
        agentId,
        presentTeamOnly: await readsPresentTeamOnly(
          authorization,
          caller,
          "egress_access.read",
        ),
      });
      if (records === null) throw NOT_FOUND();
      return { items: records.map(await viewer(caller.ownerId)) };
    },

    async add(
      caller: Caller,
      body: CreateEgressDestinationRequest,
    ): Promise<{ destination: EgressDestination; created: boolean }> {
      const port = body.port ?? EGRESS_DESTINATION_DEFAULT_PORT;
      const block = body.kind === "block";
      const { change, rules, host, network } =
        await requirePermittedOnceConfirmed(
          authorization,
          caller,
          "workspace.manage",
          { kind: "workspace", id: caller.ownerId },
          async () => {
            const change = changeBy(caller);
            // Shutting an address is safe whatever it resolves to, so only
            // its spelling is checked.
            const rules = block ? blockRules(body) : egressEntryRulesOf(body);
            const address = block
              ? { host: blockHost(body.host), network: null }
              : await judge(body.host, port, body.acknowledge_private === true);
            return { change, rules, ...address };
          },
        );
      const id = parseEgressDestinationId(newId());
      if (id === null) throw new Error("a destination id is not a UUID");
      const added = await store.add({
        ...change,
        id,
        agentId: body.agent_id?.toLowerCase() ?? null,
        host,
        port,
        ...(block ? { kind: "block" as const } : {}),
        network,
        ...rules,
        ...(body.preset === undefined ? {} : { preset: body.preset }),
      });
      if (added.outcome === "actor_inactive") throw ACTOR_INACTIVE();
      if (added.outcome === "packages_redirect_host") {
        throw packagesRedirectHostRefused();
      }
      if (added.outcome === "agent_not_found") {
        throw new SessionServiceError(
          "NOT_FOUND",
          "This workspace has no agent with that id",
          undefined,
          { reason_code: "agent_not_found" },
        );
      }
      const view = await viewer(change.workspaceId);
      return {
        destination: view(added.record),
        created: added.outcome === "added",
      };
    },

    async remove(
      caller: Caller,
      rawId: string,
    ): Promise<DeleteEgressDestinationResponse> {
      const change = await manager(caller);
      const id = parseEgressDestinationId(rawId);
      if (id === null) throw NOT_FOUND();
      const removed = await store.remove({ ...change, id });
      if (removed.outcome === "actor_inactive") throw ACTOR_INACTIVE();
      if (removed.outcome === "not_found") throw NOT_FOUND();
      return { id, deleted: true };
    },
  };
}

export type EgressDestinationService = ReturnType<
  typeof createEgressDestinationService
>;
