import { isIP } from "node:net";
import { type AgentError, agentError } from "@werft-ai/contracts/agent-error";
import type { EntryRule } from "@werft-ai/system/entry-rules";
import {
  agentReply,
  refusedDestination,
  toldHost,
  uncheckedReply,
  unresolvedReply,
} from "./agent-reply.ts";
import { withDeadline } from "./deadline.ts";
import type { EgressDenial } from "./denial-report.ts";
import type {
  ForwardAllow,
  ForwardAnswer,
  ForwardGrant,
  ForwardQuestion,
} from "./forward-allow.ts";
import { refuseRead } from "./intercept.ts";
import type { ProxyLogger } from "./logger.ts";
import { messageOf } from "./message-of.ts";
import {
  decideEgress,
  type EgressDecision,
  type EgressResolver,
  NOT_ALLOWLISTED,
} from "./policy.ts";
import type { Inspected } from "./proxy-state.ts";
import { loggedHost } from "./proxy-words.ts";
import type { ProxyAuthorization } from "./request.ts";

/**
 * A destination the forward proxy's lists refused: answered with the lists'
 * words, or asked about in the workspace's allowed addresses, which may open
 * it. The proxy writes what comes back; the judging and its logs are here.
 */

const UNREAD = "allow list could not be read";

/** The client's answer; logged, and reported where that is due, already. */
export type UnlistedReply = {
  kind: "reply";
  status: number;
  message: string;
  /** Header lines to add, each ending in CRLF. */
  head?: string;
  /** What `message` tells the agent. */
  error?: AgentError;
  /** No verdict, as the authorizer gave no answer: worth asking again. */
  unanswered?: true;
};

const EVERY_REQUEST: readonly EntryRule[] = [
  { kind: "allow", methods: null, pathPatterns: [] },
];

/** A destination the workspace's allowed addresses open. */
export type UnlistedOpen = {
  kind: "open";
  decision: Extract<EgressDecision, { allowed: true }>;
  /**
   * A tunnel's, when an entry for its address names methods or paths or its
   * attempt only reads: the proxy ends its TLS and judges each request read
   * inside by these.
   */
  rules?: readonly EntryRule[];
  /** A tunnel's, when API connections have keys for its address. */
  connection?: ForwardGrant["connection"];
  /** A tunnel's, when its attempt only reads. */
  readsOnly?: true;
  /** Whose every request is taken apart (environment-files.ts). */
  preparation?: { id: string; token: string; client: string };
  /** What `settle` asks first: a refusal of the address as of now. */
  recheck(address: string): Promise<UnlistedReply | null>;
  /**
   * Once the upstream connection stands at `address`, before the client is
   * written anything: a refusal, or null once the exchange is watched. `cut`
   * ends it when the workspace no longer allows it; `alive` is false once
   * the exchange is over.
   */
  settle(
    address: string,
    cut: () => void,
    alive: () => boolean,
  ): Promise<UnlistedReply | null>;
};

export type UnlistedRequest = {
  kind: "connect" | "forward";
  host: string;
  port: number;
  proxyAuthorization: ProxyAuthorization;
  /** A forwarded request's, which the address's entry rules judge. */
  methods?: readonly string[];
  path?: string;
  rawPath?: string;
};

/**
 * `token` is the request's egress trace ID, read only off a destination
 * that may be echoed and reported; `words` is the lists' refusal.
 */
export type Unlisted = {
  (
    request: UnlistedRequest,
    refused: Extract<EgressDecision, { allowed: false }>,
    token: string | undefined,
    words: AgentError,
    client: string,
    left: () => number,
  ): Promise<UnlistedReply | UnlistedOpen>;
  /** An answer already had, judged by what its address is. */
  open(
    request: UnlistedRequest,
    question: ForwardQuestion,
    grant: ForwardGrant,
    left: () => number,
  ): Promise<UnlistedReply | UnlistedOpen>;
};

/**
 * An inspected connection judged as its CONNECT was, for a request inside it
 * that waited: what it is sent by is as allowed now, or it is not sent.
 */
export async function judgeAgain(
  judge: Unlisted,
  inspect: Inspected,
  client: string,
  left: () => number,
): Promise<UnlistedReply | null> {
  const { host, port, proxyAuthorization, token } = inspect;
  const verdict = await judge(
    { kind: "connect", host, port, proxyAuthorization },
    { allowed: false, failure: "denied", reason: NOT_ALLOWLISTED },
    token,
    refusedDestination({ host, port }, NOT_ALLOWLISTED),
    client,
    left,
  );
  if (verdict.kind === "reply") return verdict;
  inspect.opened = verdict;
  inspect.decision = verdict.decision;
  inspect.rules = verdict.rules ?? EVERY_REQUEST;
  return null;
}

export function createUnlisted(options: {
  logger: ProxyLogger;
  resolve: EgressResolver;
  reportDenial?: (denial: EgressDenial) => void;
  forwardAllow?: ForwardAllow;
  /** This proxy ends the TLS of a tunnel whose address has entry rules. */
  inspects?: boolean;
}): Unlisted {
  const { logger, resolve, forwardAllow } = options;
  const unanswered = (request: UnlistedRequest) =>
    uncheckedReply(request, { unanswered: true });

  /**
   * The lists' refusal, told to the authorizer's old denial path when no
   * `/forward` answer already put it on the session's refused list.
   */
  function refuse(
    request: UnlistedRequest,
    refused: Extract<EgressDecision, { allowed: false }>,
    words: AgentError,
    asked: "unasked" | "older" | "denied",
    token: string | undefined,
  ): UnlistedReply {
    const unresolved = refused.failure === "unresolved";
    const fields = {
      ...loggedHost(request.host, { reason: refused.reason }),
      method: request.kind,
      port: request.port,
      ...(asked === "unasked" ? {} : { asked }),
    };
    if (unresolved) logger.warn("Egress lookup failed", fields);
    else logger.info("Egress denied", fields);
    if (unresolved) return unresolvedReply(502, request);
    const destination = { host: request.host, port: request.port };
    // Only off a refused request, and only for the one refusal the
    // allowlist decides: an address the proxy never dials is no one's to
    // add. A `/forward` refusal was recorded where it was answered.
    if (
      token !== undefined &&
      asked !== "denied" &&
      options.reportDenial !== undefined
    ) {
      try {
        options.reportDenial({ token, ...destination });
      } catch (error) {
        logger.warn("Egress denial report failed", {
          ...destination,
          error,
        });
      }
    }
    // npm falls back from a GitHub tarball to `git clone` only on an
    // HTTP error, so a refusal answers rather than drops
    // (npm-git-dependency.test.ts).
    return agentReply(403, words);
  }

  /** An allowed address the installation or a credential route holds. */
  function refuseForwarded(
    request: UnlistedRequest,
    reason: string,
  ): UnlistedReply {
    logger[reason === UNREAD ? "warn" : "info"]("Egress denied", {
      host: request.host,
      method: request.kind,
      port: request.port,
      reason,
      list: "workspace",
    });
    if (reason === UNREAD) return unanswered(request);
    // The reason names addresses inside the installation: logged, not said.
    return agentReply(403, refusedDestination(request, reason));
  }

  /**
   * The request judged by its address's entry rules; null when they let it
   * through, or when it is a tunnel this proxy ends the TLS of and reads
   * (intercept.ts). A proxy that ends none can hold no method or path in a
   * tunnel to them: it is refused.
   */
  function ruled(
    request: UnlistedRequest,
    rules: readonly EntryRule[],
    token: string,
    readsOnly: true | undefined,
  ): UnlistedReply | null {
    const { methods, path, rawPath } = request;
    if (
      request.kind !== "forward" ||
      methods === undefined ||
      path === undefined ||
      rawPath === undefined
    ) {
      if (options.inspects === true) return null;
      logger.info("Egress denied", {
        host: request.host,
        port: request.port,
        method: request.kind,
        reason: readsOnly ? "look_around_on_tunnel" : "entry_rules_on_tunnel",
        list: "workspace",
      });
      return agentReply(
        403,
        agentError(readsOnly ? "ADDRESS_LOOK_AROUND" : "ADDRESS_NOT_READABLE", {
          fill: { host: toldHost(request) },
        }),
      );
    }
    return refuseRead(
      { logger, report: options.reportDenial },
      { host: request.host, port: request.port, token, readsOnly },
      rules,
      { methods, path, rawPath },
    );
  }

  /** Why the private row's dialled address is refused now; null if not. */
  async function privateAgain(
    fa: ForwardAllow,
    question: ForwardQuestion,
    grant: ForwardGrant,
    address: string,
  ): Promise<string | null> {
    const denied = await fa.deniedNow();
    if (denied === null) return UNREAD;
    const judge = await fa.judge(question, { ...grant, deny: denied });
    return judge === null
      ? "the authorizer's addresses are unknown"
      : judge(address);
  }

  /**
   * The allowed answer judged: the row's network alone, then the
   * installation's own hosts and the credential routes' addresses.
   */
  async function open(
    fa: ForwardAllow,
    request: UnlistedRequest,
    question: ForwardQuestion,
    grant: ForwardGrant,
    left: () => number,
  ): Promise<UnlistedReply | UnlistedOpen> {
    // Before anything is looked up or dialled.
    const rules = grant.rules ?? (grant.readsOnly ? EVERY_REQUEST : undefined);
    if (rules !== undefined) {
      const refusal = ruled(request, rules, question.token, grant.readsOnly);
      if (refusal !== null) return refusal;
    }
    const destination = { host: request.host, port: request.port };
    const only = [destination];
    let decision: EgressDecision;
    try {
      // The row's network and nothing else: a public row's name must answer
      // public addresses, a private row's private ones.
      decision = await withDeadline(
        decideEgress(
          grant.network === "public"
            ? { allow: only, allowPrivate: [] }
            : { allow: [], allowPrivate: only },
          destination,
          resolve,
        ),
        left(),
        `looking up ${request.host} timed out`,
      );
    } catch {
      logger.warn("Egress lookup timed out", {
        ...loggedHost(request.host),
        port: request.port,
        list: "workspace",
      });
      return unresolvedReply(504, request);
    }
    if (!decision.allowed) {
      const unresolved = decision.failure === "unresolved";
      const fields = {
        ...loggedHost(request.host, { reason: decision.reason }),
        method: request.kind,
        port: request.port,
        list: "workspace",
      };
      if (unresolved) logger.warn("Egress lookup failed", fields);
      else logger.info("Egress denied", fields);
      return unresolved
        ? unresolvedReply(502, request)
        : agentReply(403, refusedDestination(request, decision.reason));
    }
    let judge: Awaited<ReturnType<ForwardAllow["judge"]>>;
    try {
      judge = await withDeadline(
        fa.judge(question, grant),
        left(),
        "judging timed out",
      );
    } catch {
      judge = null;
    }
    if (judge === null) {
      logger.warn("Egress denied", {
        host: request.host,
        port: request.port,
        reason: "the authorizer's addresses are unknown",
        list: "workspace",
      });
      return unanswered(request);
    }
    for (const address of decision.addresses) {
      const refusal = judge(address);
      if (refusal !== null) return refuseForwarded(request, refusal);
    }
    const allowed = decision;
    // A private row's address is judged once more by the installation's
    // hosts as told now: a component may have taken it between the
    // answer and the connect.
    const recheck = async (address: string) => {
      if (!grant.recheck) return null;
      const refusal = await privateAgain(fa, question, grant, address).catch(
        () => UNREAD,
      );
      return refusal === null ? null : refuseForwarded(request, refusal);
    };
    return {
      kind: "open",
      decision: allowed,
      ...(request.kind === "connect" && rules !== undefined ? { rules } : {}),
      ...(request.kind === "connect" && grant.readsOnly
        ? { readsOnly: grant.readsOnly }
        : {}),
      // Its requests are read even when no entry narrows the address.
      ...(request.kind === "connect" && grant.connection !== undefined
        ? {
            rules: rules ?? EVERY_REQUEST,
            connection: grant.connection,
          }
        : {}),
      recheck,
      async settle(address, cut, alive) {
        const refusal = await recheck(address);
        if (refusal !== null) return refusal;
        logger.info("Egress allowed by the workspace", {
          address,
          host: request.host,
          port: request.port,
          scope: allowed.scope,
        });
        fa.watch(
          question,
          grant,
          address,
          (reason) => {
            logger.warn("Egress cut: the workspace no longer allows it", {
              host: request.host,
              port: request.port,
              reason,
            });
            cut();
          },
          alive,
        );
        return null;
      },
    };
  }

  const judge: Omit<Unlisted, "open"> &
    ((...of: Parameters<Unlisted>) => ReturnType<Unlisted>) = async (
    request,
    refused,
    token,
    words,
    client,
    left,
  ) => {
    // The lists come first: a destination on them is never judged here, only
    // its turn marked (listed-mark.ts), and the worker gateway's calls are
    // not even that, so they never wait on the authorizer.
    if (token === undefined || forwardAllow === undefined) {
      return refuse(request, refused, words, "unasked", token);
    }
    // A socket that lost a dual-stack race can come without its peer: with
    // no address the token cannot be held to one, so nothing opens.
    if (isIP(client) === 0) {
      logger.warn("Forward allow list not asked: no peer address", {
        host: request.host,
        port: request.port,
      });
      return uncheckedReply(request);
    }
    const question = {
      token,
      host: request.host,
      port: request.port,
      client,
      ...(request.kind === "connect" && options.inspects === true
        ? { apiConnections: true as const }
        : {}),
    };
    let answer: ForwardAnswer;
    try {
      answer = await withDeadline(
        forwardAllow.ask(question),
        left(),
        "asking timed out",
      );
    } catch (error) {
      answer = { kind: "unanswered", reason: messageOf(error) };
    }
    if (answer.kind === "older") {
      return refuse(request, refused, words, "older", token);
    }
    if (answer.kind === "deny") {
      // On the list, but served by a route no owner opens to the session.
      const told =
        answer.reason === "credential_route" &&
        words.code === "address_not_allowed"
          ? agentError("ADDRESS_OWN_ROUTE", {
              fill: { host: toldHost(request) },
            })
          : words;
      return refuse(request, refused, told, "denied", token);
    }
    // Not a verdict on the destination: the client may ask again.
    if (answer.kind === "unread") return uncheckedReply(request);
    if (answer.kind === "unanswered") return unanswered(request);
    if (answer.kind === "preparation") {
      // In a tunnel this proxy does not read, nobody could say what came.
      return request.kind === "connect" && options.inspects !== true
        ? refuse(request, refused, words, "denied", token)
        : ofPreparation({ id: answer.id, token, client });
    }
    return open(forwardAllow, request, question, answer.grant, left);
  };
  return Object.assign(judge, {
    open: async (...[request, ...rest]: Parameters<Unlisted["open"]>) =>
      forwardAllow === undefined
        ? unanswered(request)
        : open(forwardAllow, request, ...rest),
  });
}

/** Sent on to this process, which judges and sends each request itself. */
const ofPreparation = (
  preparation: NonNullable<UnlistedOpen["preparation"]>,
): UnlistedOpen => ({
  kind: "open",
  decision: { allowed: true, addresses: ["127.0.0.1"], scope: "public" },
  rules: EVERY_REQUEST,
  preparation,
  recheck: async () => null,
  settle: async () => null,
});
