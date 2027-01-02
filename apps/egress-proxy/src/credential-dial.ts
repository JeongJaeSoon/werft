import { isIP } from "node:net";
import { upstreamExchange } from "@werft-ai/system/upstream-http";
import { untilEnded } from "./credential-bodies.ts";
import {
  addressKeys,
  type addressMemory,
  type EgressGrant,
  installationHosts,
  installationRefusal,
  portOf,
  privateRefusal,
} from "./credential-grant.ts";
import { type Reply, unreached } from "./credential-replies.ts";
import { reservedSaid, type Said, saidOf } from "./credential-told.ts";
import { hostKey } from "./host-key.ts";
import type { ProxyLogger } from "./logger.ts";
import {
  classifyAddress,
  decideEgress,
  type EgressDecision,
  type EgressPolicy,
  type EgressResolver,
  normalizeHost,
  refusedAddress,
} from "./policy.ts";
import type { EgressPurpose } from "./purposes.ts";

export type PrivateVerdict = { status: 403 | 502; reason: string };

const UNKNOWN_AUTHORIZER: PrivateVerdict = {
  status: 502,
  reason: "the authorizer's addresses are unknown",
};

export type Dialable = {
  address: string;
  host: string;
  port: number;
  /** A registered private upstream's: why it is not dialled after all. */
  refusal?: () => PrivateVerdict | null;
  /** Under the public rules: why it is this proxy's own after all. */
  own?: () => { status: 403 | 503; reason: string } | null;
  /** Under the public rules with a deny list: why it is the installation's. */
  installation?: () => PrivateVerdict | null;
};

/** Sends one exchange of `grant` to the address `at` names, and counts it. */
export type Send = (
  grant: EgressGrant,
  upstream: URL,
  at: Dialable,
  exchange: Parameters<typeof upstreamExchange>[1],
  connectTimeoutMs?: number,
  // Asked once the connection stands, before the request is written.
  beforeRequest?: () => Promise<void>,
) => Promise<Response>;

export const createSend =
  (ca: string | undefined): Send =>
  (grant, upstream, at, exchange, connectTimeoutMs, beforeRequest) => {
    const traffic = grant.count?.({
      host: at.host,
      port: at.port,
      network: at.refusal === undefined ? "public" : "private",
    });
    return upstreamExchange(
      {
        address: at.address,
        port: at.port,
        ...(connectTimeoutMs === undefined ? {} : { connectTimeoutMs }),
        ...(beforeRequest === undefined ? {} : { beforeRequest }),
        tls:
          upstream.protocol === "https:"
            ? { serverName: at.host, ...(ca === undefined ? {} : { ca }) }
            : null,
      },
      traffic === undefined ? exchange : { ...exchange, traffic },
    );
  };

/**
 * A registered private upstream that the lists as they are once the
 * connection stands hold off: nothing was written to it.
 */
export class RefusedAtConnection extends Error {
  constructor(readonly verdict: PrivateVerdict) {
    super(verdict.reason);
  }
}

/** The authorizer could not tell its hosts when asked at the connection. */
export class UnrenewedAtConnection extends Error {}

/**
 * A registered private upstream is asked about once more when the
 * connection stands, of an authorizer that says it answers: an address a
 * component took since the last grant is on no list this exchange holds, a
 * connection waiting on an address no one held goes through the moment one
 * takes it, and nothing has been written yet. No answer, nothing is written.
 */
export function askedAtConnection(
  { refusal }: Dialable,
  again: (() => Promise<boolean>) | undefined,
  answers: boolean,
): (() => Promise<void>) | undefined {
  if (refusal === undefined || again === undefined || !answers) return;
  return async () => {
    const renewed = await again();
    const verdict = refusal();
    if (verdict !== null) throw new RefusedAtConnection(verdict);
    if (!renewed) throw new UnrenewedAtConnection();
  };
}

/** To the worker; which rule and which address stay in the proxy's log. */
const PRIVATE_UPSTREAM_REFUSED =
  "egress denied: a registered private upstream may not be this address";
const INSTALLATION_REFUSED =
  "egress denied: the destination is one of the installation's own";

/** Where an upstream may be dialled, judged against the lists and the installation. */
export function createDialing({
  resolve,
  authorizeUrl,
  authorizerHost,
  authorizerSeen,
  selfAddresses,
  logger,
  reply,
  retryLater,
}: {
  resolve: EgressResolver;
  authorizeUrl: URL;
  authorizerHost: string;
  authorizerSeen: ReturnType<typeof addressMemory>;
  selfAddresses: () => readonly string[];
  logger: ProxyLogger;
  reply: Reply;
  retryLater: (purpose: EgressPurpose, said: Said) => Response;
}) {
  async function authorizerDestination(host: string): Promise<EgressDecision> {
    try {
      const addresses = await resolve(host);
      if (addresses.length === 0) {
        return {
          allowed: false,
          failure: "unresolved",
          reason: "host does not resolve",
        };
      }
      // The API's own name, but what it resolves to is judged all the same.
      for (const address of addresses) {
        const refused = refusedAddress(address);
        if (refused !== null) {
          return { allowed: false, failure: "denied", reason: refused };
        }
      }
      return { allowed: true, scope: "private", addresses };
    } catch {
      return {
        allowed: false,
        failure: "unresolved",
        reason: "host does not resolve",
      };
    }
  }

  /**
   * Looks the authorizer's name up into the memory of its addresses, and
   * answers what it found; null when the answer has none to tell it by.
   */
  async function authorizerLookedUp(): Promise<string[] | null> {
    if (isIP(authorizerHost) !== 0) return [];
    let answers: string[];
    try {
      // The name as the control requests look it up, trailing dot and all.
      answers = await resolve(authorizeUrl.hostname);
    } catch {
      return null;
    }
    const now = addressKeys(answers);
    if (now.length === 0) return null;
    authorizerSeen(now);
    return now;
  }

  /** The authorizer's addresses as remembered this instant; null with a hole. */
  function authorizerNow(): string[] | null {
    return isIP(authorizerHost) === 0 ? authorizerSeen([]) : [];
  }

  /**
   * Why a registered private upstream is not dialled at `addresses`, by
   * what is known this instant: nothing is awaited, so what another
   * exchange has just learnt of the authorizer counts. `known` is what an
   * earlier judgment of the same upstream went by. null if it may be.
   */
  function privateVerdict(
    denied: readonly string[],
    host: string,
    addresses: readonly string[],
    known: readonly string[] = [],
  ): PrivateVerdict | null {
    const authorizer = authorizerNow();
    if (authorizer === null) return UNKNOWN_AUTHORIZER;
    const installation = installationHosts(denied, authorizerHost, [
      ...selfAddresses(),
      ...authorizer,
      ...known,
    ]);
    if (installation.has(hostKey(host) ?? host)) {
      return { status: 403, reason: `${host} is the installation's own` };
    }
    for (const address of addresses) {
      const reason = privateRefusal(address, installation);
      if (reason !== null) return { status: 403, reason };
    }
    return null;
  }

  function refusedPrivate(
    verdict: PrivateVerdict,
    fields: Readonly<Record<string, unknown>>,
    purpose: EgressPurpose,
  ): Response {
    if (verdict.status === 502) {
      logger.warn("Credential route lookup failed", {
        ...fields,
        reason: verdict.reason,
      });
      return reply(
        502,
        saidOf("unconnected", purpose, "host does not resolve"),
        purpose,
      );
    }
    logger.warn("Credential route denied", {
      ...fields,
      reason: verdict.reason,
    });
    return reply(403, reservedSaid(purpose, PRIVATE_UPSTREAM_REFUSED), purpose);
  }

  /**
   * Why an upstream under the public rules is not dialled at `addresses`,
   * by its grant's deny list and the authorizer's addresses as known this
   * instant. Not knowing them refuses nothing: the list names the API's own
   * addresses already, and only a list the grant could not carry is no
   * grant at all. `known` is what an earlier judgment went by.
   */
  function publicVerdict(
    denied: readonly string[],
    host: string,
    addresses: readonly string[],
    known: readonly string[] = [],
  ): PrivateVerdict | null {
    // No API that answered gave a list: its grants go as they always did.
    if (denied.length === 0) return null;
    const installation = installationHosts(denied, authorizerHost, [
      ...(authorizerNow() ?? []),
      ...known,
    ]);
    const reason = installationRefusal(host, addresses, installation);
    return reason === null ? null : { status: 403, reason };
  }

  function refusedInstallation(
    verdict: PrivateVerdict,
    fields: Readonly<Record<string, unknown>>,
    purpose: EgressPurpose,
  ): Response {
    logger.warn("Credential route denied", {
      ...fields,
      reason: verdict.reason,
    });
    return reply(403, reservedSaid(purpose, INSTALLATION_REFUSED), purpose);
  }

  /** Why one of `addresses` may not be dialled as this proxy's own, or null. */
  function ownVerdict(
    addresses: readonly string[],
  ): { status: 403 | 503; reason: string } | null {
    let mine: readonly string[];
    try {
      mine = addressKeys(selfAddresses());
    } catch {
      return {
        status: 503,
        reason: "this proxy's own addresses could not be read",
      };
    }
    const self = addresses.find((address) =>
      addressKeys([address]).some((key) => mine.includes(key)),
    );
    return self === undefined
      ? null
      : { status: 403, reason: `${self} is this proxy's own` };
  }

  function refusedOwn(
    verdict: { status: 403 | 503; reason: string },
    fields: Readonly<Record<string, unknown>>,
    purpose: EgressPurpose,
  ): Response {
    logger.warn("Credential route denied", {
      ...fields,
      reason: verdict.reason,
    });
    return verdict.status === 503
      ? retryLater(purpose, saidOf("unchecked", purpose, verdict.reason))
      : reply(
          403,
          reservedSaid(purpose, "egress denied: the destination is this proxy"),
          purpose,
        );
  }

  /** Where `upstream` may be dialled under `policy`, or the refusal to send. */
  async function dialable(
    upstream: URL,
    // null: the API's own built-in MCP server, on the authorizer's listener.
    policy: EgressPolicy | null,
    purpose: EgressPurpose,
    who: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
    // A registered private upstream's deny list as its newest grant gives
    // it, read at each judgment; null for anything else.
    denied: (() => readonly string[]) | null = null,
    // The same for a grant dialled under the public rules that carries one.
    publicDenied: (() => readonly string[]) | null = null,
  ): Promise<Dialable | Response> {
    const host = normalizeHost(upstream.hostname);
    const port = portOf(upstream);
    const fields = { ...who, host, port };
    // The authorizer's addresses by this exchange's own lookup: its for
    // the whole judgment, however long the upstream's lookup then takes.
    let own: readonly string[] = [];
    if (denied !== null) {
      const looked = await untilEnded(authorizerLookedUp(), signal);
      // Before the name is looked up, and before the private rules pass it.
      const early =
        looked === null
          ? UNKNOWN_AUTHORIZER
          : privateVerdict(denied(), host, [], looked);
      if (early !== null) return refusedPrivate(early, fields, purpose);
      own = looked ?? [];
    }
    // Under the public rules the authorizer's addresses count once its name has
    // answered, by the judgment or by the time the connection starts; not
    // knowing them refuses nothing, so a lookup that hangs holds nothing up.
    let lookedUp: readonly string[] = [];
    if (publicDenied !== null) {
      void authorizerLookedUp().then(
        (found) => {
          lookedUp = found ?? [];
        },
        () => {},
      );
    }
    const decision = await untilEnded(
      policy === null
        ? authorizerDestination(host)
        : decideEgress(policy, { host, port }, resolve),
      signal,
    );
    if (!decision.allowed) {
      if (decision.failure === "unresolved") {
        logger.warn("Credential route lookup failed", {
          ...fields,
          reason: decision.reason,
        });
        return unreached(
          reply(502, saidOf("unconnected", purpose, decision.reason), purpose),
        );
      }
      logger.warn("Credential route denied", {
        ...fields,
        reason: decision.reason,
      });
      return reply(
        403,
        reservedSaid(purpose, `egress denied: ${decision.reason}`),
        purpose,
      );
    }
    // A privately listed name may resolve publicly for a worker's own
    // traffic, but a name that carries a login stays inside: an internal git
    // host whose DNS now points outside must not be handed the password.
    const outside = decision.addresses.find(
      (address) => classifyAddress(address) === "public",
    );
    if (decision.scope === "private" && outside !== undefined) {
      logger.warn("Credential route denied", {
        ...fields,
        reason: `${outside} is public, and ${host} is listed as private`,
      });
      return reply(
        403,
        reservedSaid(
          purpose,
          "egress denied: a private upstream resolved publicly",
        ),
        purpose,
      );
    }
    // Under the public rules this proxy is never its own upstream: a public
    // name may answer with one of its interfaces (one on a public network),
    // which no public rule holds off and the API may not have judged
    // against. The forward listener refuses the same. A host on a private
    // list is held by that list (and a marked one by its deny list).
    const publicRules = policy !== null && decision.scope === "public";
    if (publicRules) {
      const self = ownVerdict(decision.addresses);
      if (self !== null) return refusedOwn(self, fields, purpose);
    }
    // Its name and every address it answered with, not only the one
    // dialled: the API judged its own lookup, and this one may differ. The
    // authorizer's addresses by this exchange's own lookup when it has
    // answered. A host on a private list is held by that list, not by this.
    const fenced = publicRules ? publicDenied : null;
    if (fenced !== null) {
      const judged = publicVerdict(
        fenced(),
        host,
        decision.addresses,
        lookedUp,
      );
      if (judged !== null) return refusedInstallation(judged, fields, purpose);
    }
    // Read afresh now that the lookup has been waited for: another exchange
    // may have learnt a new address of the authorizer meanwhile.
    const late =
      denied === null
        ? null
        : privateVerdict(denied(), host, decision.addresses, own);
    if (late !== null) return refusedPrivate(late, fields, purpose);
    // A certificate is checked for a name; an address would have to be checked
    // for itself, which the upstream client does not do. Nothing in the catalog
    // needs it: trigger to add, an https upstream only reachable by IP.
    if (upstream.protocol === "https:" && isIP(host) !== 0) {
      logger.warn("Credential route denied", {
        ...fields,
        reason: "an https upstream must be named, not an address",
      });
      return reply(
        502,
        reservedSaid(purpose, "an https upstream must be named"),
        purpose,
      );
    }
    // The address that was judged, and only it. A POST is never retried
    // against a second address: its body may already have reached the first.
    const address = decision.addresses[0] ?? "";
    if (denied === null) {
      // Read again where the connection starts: an interface may have taken
      // one of the addresses while the body was waited for, and a regrant
      // may have named one meanwhile.
      const known = authorizerNow() ?? [];
      return publicRules
        ? {
            address,
            host,
            port,
            own: () => ownVerdict(decision.addresses),
            ...(fenced === null
              ? {}
              : {
                  installation: () =>
                    publicVerdict(fenced(), host, decision.addresses, [
                      ...lookedUp,
                      ...known,
                    ]),
                }),
          }
        : { address, host, port };
    }
    // And read once more where the connection starts, on top of this.
    const known = [...own, ...(authorizerNow() ?? [])];
    return {
      address,
      host,
      port,
      refusal: () => privateVerdict(denied(), host, decision.addresses, known),
    };
  }

  return { dialable, refusedPrivate, refusedInstallation, refusedOwn };
}
