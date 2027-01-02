import { isIP } from "node:net";
import {
  ALLOWED_BY_PUBLIC_WEB_READ,
  type EgressDestinationNetwork,
} from "@werft-ai/contracts";
import { egressHostOf } from "./egress-destinations-service.ts";
import type {
  EgressClientAddress,
  EgressForwardBinding,
  EgressForwardFinding,
  EgressForwardMark,
  EgressForwardRead,
} from "./ports/egress-forward.ts";

/**
 * The egress proxy's question about a destination off its lists: does the
 * workspace of the attempt that asks allow it. Asked for every connection,
 * so a row added opens the next one and a row taken away closes it. Judged
 * cheapest first: the token, the address it is bound to, the row, the
 * credential routes' hosts as text, then the installation's own hosts,
 * which the answer carries for the proxy to hold the addresses it dials off.
 * An allow is marked on the attempt's open turn, and its address put on the
 * access log, before it is answered.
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
      /** Public web read opened it: the proxy dials no cloud-internal address. */
      web_read?: true;
      /** The attempt only reads: the proxy lets out no request that writes. */
      reads_only?: true;
      /**
       * The agent's API connections have keys for this address: each request
       * is asked about, with the values of these headers. With
       * `asks_beyond_rules` so is one the address's allows leave out, which a
       * connection may open itself; a block refuses it unasked.
       */
      connection?: { headers: string[]; asks_beyond_rules?: true };
      /**
       * The address's entries, when one names methods or paths: only to a
       * proxy that holds them, which judges each request by them.
       */
      rules?: ReturnType<typeof rulesOnWire>;
    }
  /**
   * The request is a repository's preparation's, which the proxy judges by more
   * than addresses. `opened` is whether the workspace allows its sessions this
   * one; without it `rules` holds what it blocks there.
   */
  | {
      decision: "preparation";
      id: string;
      opened: boolean;
      network: "public" | "private";
      deny: string[];
      credential_hosts: string[];
      recheck?: true;
      rules?: ReturnType<typeof rulesOnWire>;
    }
  | { decision: "deny"; reason: "not_listed" | "credential_route" | "stale" };

export const rulesOnWire = (
  rules: NonNullable<
    Extract<EgressForwardFinding, { outcome: "listed" }>["rules"]
  >,
) =>
  rules.map((rule) => ({
    kind: rule.kind,
    methods: rule.methods,
    path_patterns: rule.pathPatterns,
  }));

/** Whose attempt an allowed connection is, as the proxy's line names it. */
export type EgressWhoAnswer = {
  identity: {
    workspace_id?: string;
    session_id: string;
    attempt_id: string;
    turn_id?: string;
    agent_id?: string;
  } | null;
};

/**
 * Whose request a listed destination's allow was seen as, for the audit
 * line: the attempt its token named, the one attempt bound to the peer's
 * address, or no one (it opens as the lists say). Nothing is marked on that
 * attempt or its turn; only a call out to an address the workspace allows
 * (`answer`) is.
 */
export type EgressMarkedBy = "token" | "address" | "none";

/**
 * Why a listed destination was refused: the attempt lost its session or its
 * token is dead (`stale`), or more than one attempt is bound to the peer's
 * address, so whose request it is cannot be told (`shared_address`), or the
 * session is the assistant's, which reaches no address (`closed`).
 */
export type EgressMarkRefusal = "stale" | "shared_address" | "closed";

export type EgressForwardOutcome =
  | { kind: "answer"; answer: EgressForwardAnswer }
  /** Not judged: the installation's own hosts are not told yet. */
  | { kind: "unavailable"; reasonCode: "installation_hosts_pending" };

/** A trace ID shown from an address it is not held to; that ask is refused. */
export type EgressTraceElsewhere = {
  attemptId: string;
  boundAddress: EgressClientAddress;
  askingAddress: EgressClientAddress;
};

/** Pairs of attempt and asking address remembered as told, the oldest let go. */
const TOLD_ELSEWHERE_MAX = 1_000;

export type EgressForwardServiceDeps = {
  read: EgressForwardRead;
  binding: EgressForwardBinding;
  /** The open turn's record that a call was let out; before every allow. */
  mark: EgressForwardMark;
  /**
   * The access log's first row for the attempt's open turn and this
   * address, after the mark and before every allow; one there already is
   * read, not written again. Only the address: no path, query, header or
   * body reaches it.
   */
  recordAccess: (access: {
    attemptId: string;
    host: string;
    port: number;
    network: EgressDestinationNetwork;
    /** What opened it, when no row for the exact host did. */
    allowedBy?: string;
  }) => Promise<unknown>;
  /** The operator's warning; once per attempt and asking address. */
  shownElsewhere: (shown: EgressTraceElsewhere) => void;
  /** Whether a credential is carried to host:port for the workspace. */
  credentialRoute: (
    workspaceId: string,
    host: string,
    port: number,
  ) => Promise<boolean>;
  /** Whether host:port is a model endpoint and no other credential route's. */
  modelEndpoint: (
    workspaceId: string,
    host: string,
    port: number,
  ) => Promise<boolean>;
  /** The hosts a credential is carried to for the workspace, at `port`. */
  credentialHosts: (workspaceId: string, port: number) => Promise<string[]>;
  /**
   * Whether a request of the token's session may carry a secret of one of the
   * levels. Without it no secret opens the host its registry's downloads come
   * from.
   */
  takesSecret?: (
    tokenHash: Uint8Array,
    levels: readonly ("agent" | "workspace")[],
  ) => Promise<boolean>;
  /** The installation's own hosts; null while they are not all told. */
  installationHosts: () => Promise<readonly string[] | null>;
  /** Puts a refusal on the session's list, as the proxy's report would. */
  recordDenial: (report: {
    tokenHash: Uint8Array;
    host: string;
    port: number;
    credentialRoute: boolean;
    reason?: "blocked";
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

/**
 * The peer address as the proxy saw it, in one spelling: a proxy that listens
 * on `::` sees an IPv4 peer as `::ffff:a.b.c.d`, which is the same peer as
 * `a.b.c.d` seen by one on `0.0.0.0`. Null for anything that is no address.
 */
export function egressClientAddressOf(
  client: string,
): EgressClientAddress | null {
  const family = isIP(client);
  if (family === 4) return client as EgressClientAddress;
  if (family !== 6) return null;
  let spelled: string;
  try {
    spelled = new URL(`http://[${client}]/`).hostname.slice(1, -1);
  } catch {
    return null;
  }
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(spelled);
  if (mapped === null) return spelled as EgressClientAddress;
  const high = Number.parseInt(mapped[1] ?? "", 16);
  const low = Number.parseInt(mapped[2] ?? "", 16);
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}` as EgressClientAddress;
}

/**
 * What an owner's row for the very host opens. For a model connection's
 * endpoint that opens it, with none of our keys, as far as that row says: a
 * wildcard beside it adds nothing. Any other credential route keeps its
 * address, as does a model endpoint only a wildcard or public web read names.
 */
export function openedByOwnRow(
  found: Extract<EgressForwardFinding, { outcome: "listed" }>,
) {
  return (
    found.exact ??
    (found.allowedBy === undefined && !found.connectionOnly ? found : undefined)
  );
}

/**
 * What opens an address that is listed: an owner's own row, with none of our
 * keys, or null when a credential is carried there and nothing opens it.
 */
export async function openedAddress(
  deps: Pick<EgressForwardServiceDeps, "credentialRoute" | "modelEndpoint">,
  found: Extract<EgressForwardFinding, { outcome: "listed" }>,
  host: string,
  port: number,
) {
  const own = openedByOwnRow(found);
  const direct =
    own !== undefined &&
    (await deps.modelEndpoint(found.workspaceId, host, port));
  const asCredentialHost = direct || found.enterpriseApi === true;
  if (
    !asCredentialHost &&
    (await deps.credentialRoute(found.workspaceId, host, port))
  ) {
    return null;
  }
  return {
    ...(direct
      ? { network: own.network, rules: own.rules, allowedBy: undefined }
      : {
          network: found.network,
          rules: found.rules,
          allowedBy: found.allowedBy,
        }),
    asCredentialHost,
  };
}

export function createEgressForwardService(deps: EgressForwardServiceDeps) {
  async function refuse(
    tokenHash: Uint8Array,
    host: string,
    port: number,
    reason: "not_listed" | "credential_route",
    /** An owner's block row: the record says so, the proxy is told no more. */
    blocked = false,
    comparing = false,
  ): Promise<EgressForwardOutcome> {
    try {
      if (!comparing)
        await deps.recordDenial({
          tokenHash,
          host,
          port,
          credentialRoute: reason === "credential_route",
          ...(blocked ? { reason: "blocked" as const } : {}),
        });
    } catch (error) {
      deps.recordFailed(error);
    }
    return { kind: "answer", answer: { decision: "deny", reason } };
  }

  // The worker's own bind says which address is the attempt's. An ask from
  // another one is told to the operator, not on the session's list.
  const told = new Set<string>();
  function tellElsewhere(shown: EgressTraceElsewhere): void {
    const pair = `${shown.attemptId} ${shown.askingAddress}`;
    if (told.has(pair)) return;
    if (told.size >= TOLD_ELSEWHERE_MAX) {
      for (const oldest of told) {
        told.delete(oldest);
        break;
      }
    }
    told.add(pair);
    deps.shownElsewhere(shown);
  }

  /**
   * A request to a destination on the proxy's own lists that names no
   * attempt by a token held to its address: it is seen as the request of the
   * one attempt whose live token is bound to that address. When more than
   * one is bound there it is refused as `shared_address`, since whose
   * request it is cannot be told. Opened as the lists say when no attempt is
   * bound there; `stale` when the one found lost its session.
   */
  async function markAt(
    client: EgressClientAddress,
  ): Promise<EgressMarkedBy | EgressMarkRefusal> {
    const found = await deps.read.boundAt({ client });
    const [only] = found;
    if (only === undefined) return "none";
    if (found.length > 1) return "shared_address";
    if (!only.holds) return "stale";
    return only.closed ? "closed" : "address";
  }

  return {
    async answer(question: {
      tokenHash: Uint8Array;
      host: string;
      port: number;
      client: EgressClientAddress;
      /** The proxy holds an entry's methods and paths. */
      entryRules: boolean;
      /** The proxy asks about each request to an API connection's address. */
      apiConnections?: boolean;
      /** The proxy holds an attempt that only reads to such requests. */
      readsOnly?: boolean;
      /**
       * The proxy's own request, to compare what the session's repository was
       * prepared with: judged as the session's, and no turn's or access log's.
       */
      comparing?: boolean;
    }): Promise<EgressForwardOutcome> {
      const { tokenHash, port, client } = question;
      const host = forwardHostOf(question.host);
      const stale: EgressForwardOutcome = {
        kind: "answer",
        answer: { decision: "deny", reason: "stale" },
      };
      let found = await deps.read.find({
        tokenHash,
        host: host ?? question.host,
        port,
        entryRules: question.entryRules,
        apiConnections: question.apiConnections === true,
        readsOnly: question.readsOnly === true,
      });
      if (found.outcome === "invalid_token" || found.outcome === "stale") {
        return stale;
      }
      // Before the row: a token asked about from an address it is not held to
      // opens nothing, whatever it asks for.
      const bound = await deps.binding.heldAt({ tokenHash, client });
      // Unbound, it waits for its worker's own bind: whoever asks first is
      // not told apart from the worker, so it opens nothing and is held to
      // no one.
      if (bound.outcome === "gone" || bound.outcome === "unbound") {
        return stale;
      }
      if (bound.outcome === "elsewhere") {
        tellElsewhere({
          attemptId: bound.attemptId,
          boundAddress: bound.bound,
          askingAddress: client,
        });
        return stale;
      }
      const { packageFiles } = found;
      if (
        packageFiles !== undefined &&
        (await deps.takesSecret?.(tokenHash, packageFiles.levels))
      ) {
        found = packageFiles.instead;
      }
      if (host === null || found.outcome === "unlisted") {
        return refuse(
          tokenHash,
          question.host,
          port,
          "not_listed",
          found.outcome === "unlisted" && found.blocked === true,
          question.comparing,
        );
      }
      const judged = await openedAddress(deps, found, host, port);
      if (judged === null) {
        return refuse(
          tokenHash,
          host,
          port,
          "credential_route",
          false,
          question.comparing,
        );
      }
      const { asCredentialHost } = judged;
      const [deny, routedHosts] = await Promise.all([
        deps.installationHosts(),
        deps.credentialHosts(found.workspaceId, port),
      ]);
      // The proxy refuses a host on this list.
      const credentialHosts = asCredentialHost
        ? routedHosts.filter((routed) => routed !== host)
        : routedHosts;
      // Untold, a public row waits too: its name may answer one of them.
      if (deny === null) {
        return {
          kind: "unavailable",
          reasonCode: "installation_hosts_pending",
        };
      }
      // Last, once nothing else refuses, and before the allow goes out: a
      // mark or an access row that cannot be written throws, and no allow
      // is answered. A token dead or an attempt fenced out since `find`
      // opens nothing, nor does an attempt whose turn or session was stopped.
      const whose = await deps.read.identity({ tokenHash });
      if (
        whose === null ||
        whose.stopped ||
        (!question.comparing &&
          (await deps.mark.mark({
            sessionId: whose.sessionId,
            attemptId: whose.attemptId,
          }))) === "stale"
      ) {
        return stale;
      }
      if (!question.comparing)
        await deps.recordAccess({
          attemptId: whose.attemptId,
          host,
          port,
          network: judged.network,
          ...(judged.allowedBy === undefined
            ? {}
            : { allowedBy: judged.allowedBy }),
        });
      return {
        kind: "answer",
        answer: {
          decision: "allow",
          network: judged.network,
          deny: [...deny],
          credential_hosts: credentialHosts,
          ...(judged.network === "private" ? { recheck: true as const } : {}),
          ...(judged.allowedBy === ALLOWED_BY_PUBLIC_WEB_READ
            ? { web_read: true as const }
            : {}),
          ...(found.readsOnly ? { reads_only: true as const } : {}),
          ...(found.connectionHeaders === undefined
            ? {}
            : {
                connection: {
                  headers: found.connectionHeaders,
                  ...(judged.rules === undefined
                    ? {}
                    : { asks_beyond_rules: true as const }),
                },
              }),
          // `find` names rules only to a proxy that said it holds them.
          ...(judged.rules === undefined
            ? {}
            : { rules: rulesOnWire(judged.rules) }),
        },
      };
    },

    /**
     * A destination on the proxy's own lists, which it opens without asking
     * `answer`, asked about before it is dialled for whose request it is.
     * These are the installation's own destinations, so nothing is marked:
     * a call there reached nothing outside, and a turn cut off after one is
     * still run again. A token held elsewhere, or not bound yet, names no
     * attempt here: the request is seen as the attempt's bound to the asking
     * address, as for a request without a token. A dead token (revoked or
     * expired) and an attempt fenced out of its session are `stale`, as
     * `answer` refuses them: a worker cut off from its session may run on
     * past its turn's end, and a dead token is no attempt's.
     */
    async mark(question: {
      tokenHash: Uint8Array;
      host: string;
      port: number;
      client: EgressClientAddress;
    }): Promise<EgressMarkedBy | EgressMarkRefusal> {
      const { tokenHash, port, client } = question;
      const found = await deps.read.find({
        tokenHash,
        host: forwardHostOf(question.host) ?? question.host,
        port,
        entryRules: false,
      });
      if (found.outcome === "invalid_token" || found.outcome === "stale") {
        return "stale";
      }
      if (found.outcome === "unlisted" && found.closed) return "closed";
      const bound = await deps.binding.heldAt({ tokenHash, client });
      return bound.outcome === "held" ? "token" : markAt(client);
    },

    /** A request to a destination on the proxy's own lists without a token. */
    markAt(question: {
      client: EgressClientAddress;
    }): Promise<EgressMarkedBy | EgressMarkRefusal> {
      return markAt(question.client);
    },

    /**
     * The worker's own bind, through the proxy that saw `client`, before its
     * engine holds the token. One from another address is refused as a
     * question from one is, and the address that bound first keeps it.
     */
    async start(question: {
      tokenHash: Uint8Array;
      client: EgressClientAddress;
    }): Promise<{ bound: true } | { bound: false; elsewhere: boolean }> {
      const found = await deps.binding.start(question);
      if (found.outcome === "held") return { bound: true };
      if (found.outcome !== "elsewhere") {
        return { bound: false, elsewhere: false };
      }
      tellElsewhere({
        attemptId: found.attemptId,
        boundAddress: found.bound,
        askingAddress: question.client,
      });
      return { bound: false, elsewhere: true };
    },

    /**
     * Whose attempt a token the proxy let through is, for its log line. Only
     * a token held to the asking address names anyone: one shown from
     * elsewhere, or not bound yet, could put another session's name on a
     * connection. Reads only: it binds and revokes nothing.
     */
    who: createEgressWho(deps.read),
  };
}

export const createEgressWho =
  (read: Pick<EgressForwardRead, "identity">) =>
  async (question: {
    tokenHash: Uint8Array;
    client: EgressClientAddress;
  }): Promise<EgressWhoAnswer> => {
    const found = await read.identity({ tokenHash: question.tokenHash });
    if (
      found === null ||
      found.binding === null ||
      egressClientAddressOf(found.binding) !== question.client
    ) {
      return { identity: null };
    }
    return {
      identity: {
        ...(found.workspaceId === null
          ? {}
          : { workspace_id: found.workspaceId }),
        session_id: found.sessionId,
        attempt_id: found.attemptId,
        ...(found.turnSequence === null
          ? {}
          : { turn_id: String(found.turnSequence) }),
        ...(found.agentId === null ? {} : { agent_id: found.agentId }),
      },
    };
  };

export type EgressForwardService = ReturnType<
  typeof createEgressForwardService
>;
