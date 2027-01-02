import { isIP } from "node:net";
import { type EntryRule, entryRulesOf } from "@werft-ai/system/entry-rules";
import {
  classifyAddress,
  isCloudInternalAddress,
} from "@werft-ai/system/ip-address";
import type {
  addressKeys,
  addressMemory,
  denyOf,
  installationHosts,
  installationRefusal,
  privateRefusal,
} from "./credential.ts";
import { addressKey, hostKey, nat64Ipv4 } from "./host-key.ts";
import type { ProxyLogger } from "./logger.ts";
import { messageOf } from "./message-of.ts";
import type { EgressResolver } from "./policy.ts";
import { failedAlone, later } from "./unawaited.ts";

/**
 * The forward port's question about a destination off its allowlists: is it
 * one the attempt's workspace allowed, through the authorizer's `/forward`.
 * Nothing is kept of an allowed answer, so a row taken away closes the next
 * connection. A refusal is kept a few seconds, so a tool that knocks again at
 * once does not knock on the API. A connection opened on an allowed answer is
 * asked about again while it stays open.
 */

export type ForwardQuestion = {
  token: string;
  host: string;
  port: number;
  /** The connection's peer; the API holds the token to its worker's. */
  client: string;
  /** A tunnel this proxy can read, so it can ask about each request in it. */
  apiConnections?: true;
  /** For a request of this proxy's own: no turn's, and on no session's log. */
  comparing?: true;
};

export type ForwardGrant = {
  network: "public" | "private";
  /** The installation's own hosts, as host keys. */
  deny: string[];
  /** The workspace's credential route hosts at the asked port, as host keys. */
  credentialHosts: string[];
  /** Ask the installation's hosts again once a private connection stands. */
  recheck: boolean;
  /**
   * Every entry for the address when one names methods or paths: each
   * request is judged by them, and a tunnel, which this proxy does not
   * open, cannot be.
   */
  rules?: EntryRule[];
  /**
   * API connections have keys for the address: each request is asked about,
   * with the values of these headers (connection-request.ts). With
   * `asksBeyondRules` so is one that no allow among `rules` takes.
   */
  connection?: { headers: string[]; asksBeyondRules?: true };
  /** Public web read opened it, so no one named this destination. */
  webRead?: true;
  /** The attempt only reads: no request that writes passes, whatever the entries allow. */
  readsOnly?: true;
};

/**
 * What this proxy keeps to, told in every question. With "entry-rules" the
 * API answers an address an entry narrows with its rules, rather than not
 * at all. With "reads-only" it answers an attempt that only reads with
 * `reads_only`, rather than not at all, and with "preparations" it tells a
 * repository's preparation apart (environment-files.ts).
 */
export const FORWARD_FEATURES = ["entry-rules", "reads-only", "preparations"];

export type ForwardAnswer =
  | { kind: "allow"; grant: ForwardGrant }
  /** Asked for a preparation; its workspace allows the address when `opened`. */
  | { kind: "preparation"; id: string; opened: boolean; grant: ForwardGrant }
  | { kind: "deny"; reason: string }
  /** An API from before the question: it answers 404. */
  | { kind: "older" }
  /** No answer that can be acted on: nothing opens. */
  | { kind: "unread"; reason: string }
  /** The same, as the API gave none or failed: worth asking again. */
  | { kind: "unanswered"; reason: string };

/** Why the address may not be dialled for this grant; null when it may. */
export type ForwardJudge = (address: string) => string | null;

/** The credential route's rules, handed in: this module never imports it. */
export type ForwardRules = {
  addressKeys: typeof addressKeys;
  addressMemory: typeof addressMemory;
  denyOf: typeof denyOf;
  installationHosts: typeof installationHosts;
  installationRefusal: typeof installationRefusal;
  privateRefusal: typeof privateRefusal;
};

/** A worker's bind of its token to the peer this proxy saw it at. */
export type ForwardBindQuestion = { token: string; client: string };

/**
 * `elsewhere`: it is held to another address, which bound it first.
 * `unread`: no answer that can be acted on, so the worker may ask again.
 */
export type ForwardBound = "bound" | "refused" | "elsewhere" | "unread";

/**
 * A destination on the proxy's own lists, asked about for whose request it
 * is; no turn is marked. Allowed, it says whose request it was seen as: the
 * attempt the token named (`token`), the one attempt bound to the peer
 * (`address`), or no one, the lists opening it alone (`none`); `open` when
 * the API's allow does not say (an older API). `stale` when the attempt no
 * longer holds its session or its token is dead; `shared_address` when more
 * than one attempt is bound to the peer, so whose request it is cannot be
 * told; `unread` when no answer that can be acted on came, an older API's
 * refusal of the question among them; `unanswered` when the API gave none or
 * failed, so the same question may be answered a moment later.
 */
export type ForwardMarked =
  | ForwardMarkedBy
  | "open"
  | "stale"
  | "shared_address"
  | "unread"
  | "unanswered";

export type ForwardMarkedBy = "token" | "address" | "none";

const MARKED_BY = new Set<unknown>(["token", "address", "none"]);

/** A request that carried no token, known only by the peer it came from. */
export type ForwardAddressQuestion = Omit<ForwardQuestion, "token">;

export type ForwardAllow = {
  ask(question: ForwardQuestion): Promise<ForwardAnswer>;
  /**
   * Asked for every connection, never remembered: an attempt may be fenced
   * out of its session between two.
   */
  mark(question: ForwardQuestion): Promise<ForwardMarked>;
  /**
   * The same for a request without a token: every attempt bound to its peer
   * is asked about, and nothing is marked. The answer does not depend on the
   * destination, so connections from one peer that ask while a question is
   * out share its answer; none is kept once it comes.
   */
  markAt(question: ForwardAddressQuestion): Promise<ForwardMarked>;
  /** Asked once, never remembered: binding is the authorizer's alone. */
  bind(question: ForwardBindQuestion): Promise<ForwardBound>;
  /**
   * The judge of the grant's addresses by what is known now; null when the
   * authorizer's own addresses are not known and the grant is private.
   */
  judge(
    question: ForwardQuestion,
    grant: ForwardGrant,
  ): Promise<ForwardJudge | null>;
  /** The installation's hosts as the authorizer tells them now; null untold. */
  deniedNow(): Promise<string[] | null>;
  /**
   * Asks about an open connection again on a beat, together with every other
   * connection of the same attempt to the same destination, and calls `end`
   * once its row is gone, its address is refused, or no answer came for the
   * grace. It leaves, never ended, once `alive` is false or the returned
   * function is called.
   */
  watch(
    question: ForwardQuestion,
    grant: ForwardGrant,
    address: string,
    end: (reason: string) => void,
    alive?: () => boolean,
  ): () => void;
  stop(): void;
};

const ASK_TIMEOUT_MS = 5_000;
const REFUSAL_MEMORY_MS = 5_000;
// The credential route's regrant numbers (credential.ts).
const RECHECK_INTERVAL_MS = 30_000;
const RECHECK_GRACE_MS = 90_000;
const CREDENTIAL_LOOKUP_MS = 30_000;
const CREDENTIAL_ADDRESS_MEMORY_MS = 5 * 60_000;
const AUTHORIZER_ADDRESS_MEMORY_MS = 5 * 60_000;
const ADDRESSES_KEPT = 64;

const DENY_REASONS = new Set(["not_listed", "credential_route", "stale"]);

/** An API that failed or asked for later, not one that judged the question. */
export const failing = (status: number): boolean =>
  status >= 500 || status === 429;

/** The answer's body, read field by field; null when any is not as told. */
export function forwardAnswerOf(
  body: unknown,
  denyOf: ForwardRules["denyOf"],
): ForwardAnswer | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return null;
  }
  const {
    decision,
    network,
    deny,
    credential_hosts,
    recheck,
    reason,
    rules,
    connection,
    web_read,
    reads_only,
    id,
    opened,
  } = body as Record<string, unknown>;
  if (decision === "deny") {
    return typeof reason === "string" && DENY_REASONS.has(reason)
      ? { kind: "deny", reason }
      : null;
  }
  const ofPreparation = decision === "preparation";
  if (decision !== "allow" && !ofPreparation) return null;
  if (
    ofPreparation &&
    !(typeof id === "string" && typeof opened === "boolean")
  ) {
    return null;
  }
  if (network !== "public" && network !== "private") return null;
  if (recheck !== undefined && recheck !== true) return null;
  if (web_read !== undefined && web_read !== true) return null;
  if (reads_only !== undefined && reads_only !== true) return null;
  const denied = denyOf(deny);
  // A list that names nothing is not one: the API always holds itself.
  if (denied === null || denied.length === 0) return null;
  const credentialHosts = denyOf(credential_hosts);
  if (credentialHosts === null) return null;
  const entryRules = rules === undefined ? undefined : entryRulesOf(rules);
  if (entryRules === null) return null;
  const { headers, asks_beyond_rules } = (connection ?? {}) as {
    headers?: unknown;
    asks_beyond_rules?: unknown;
  };
  if (
    connection !== undefined &&
    !(Array.isArray(headers) && headers.every((h) => typeof h === "string"))
  ) {
    return null;
  }
  return {
    ...(ofPreparation
      ? { kind: "preparation", id: id as string, opened: opened as boolean }
      : { kind: "allow" }),
    grant: {
      network,
      deny: denied,
      credentialHosts,
      recheck: network === "private" && recheck === true,
      ...(entryRules === undefined ? {} : { rules: entryRules }),
      ...(connection === undefined
        ? {}
        : {
            connection: {
              headers: headers as string[],
              ...(asks_beyond_rules === true
                ? { asksBeyondRules: true as const }
                : {}),
            },
          }),
      ...(web_read === true ? { webRead: true as const } : {}),
      ...(reads_only === true ? { readsOnly: true as const } : {}),
    },
  };
}

/** What judges the grant's requests, as one string, to tell a change. */
const rulesKey = (grant: ForwardGrant): string =>
  JSON.stringify([
    grant.rules ?? null,
    grant.connection ?? null,
    grant.readsOnly ?? false,
  ]);

// The peer is part of the key: a question from another address shares no
// answer in flight and no recheck, so the API sees every address that asks.
const keyOf = (question: ForwardQuestion): string =>
  `${question.token} ${question.host} ${question.port} ${question.client} ${question.apiConnections ?? false} ${question.comparing ?? false}`;

export function createForwardAllow(options: {
  authorizerUrl: string;
  token: string;
  logger: ProxyLogger;
  rules: ForwardRules;
  resolve: EgressResolver;
  askTimeoutMs?: number;
  refusalMemoryMs?: number;
  recheckIntervalMs?: number;
  recheckGraceMs?: number;
  now?: () => number;
}): ForwardAllow {
  const { logger, rules, resolve } = options;
  const forwardUrl = new URL("/forward", options.authorizerUrl);
  const privateDenyUrl = new URL("/private-deny", options.authorizerUrl);
  const authorizerName = forwardUrl.hostname;
  const authorizerHost = hostKey(authorizerName) ?? authorizerName;
  const askMs = options.askTimeoutMs ?? ASK_TIMEOUT_MS;
  const refusalMs = options.refusalMemoryMs ?? REFUSAL_MEMORY_MS;
  const intervalMs = options.recheckIntervalMs ?? RECHECK_INTERVAL_MS;
  const graceMs = options.recheckGraceMs ?? RECHECK_GRACE_MS;
  const now = options.now ?? (() => performance.now());
  const authorizerSeen = rules.addressMemory(
    AUTHORIZER_ADDRESS_MEMORY_MS,
    ADDRESSES_KEPT,
    now,
  );
  const refused = new Map<string, { until: number; answer: ForwardAnswer }>();
  const inFlight = new Map<string, Promise<ForwardAnswer>>();
  const credentialLookups = new Map<
    string,
    { at: number; seen: (resolved: readonly string[]) => string[] | null }
  >();
  const watched = new Map<
    string,
    {
      question: ForwardQuestion;
      members: Set<{
        network: string;
        rules: string;
        address: string;
        end: (r: string) => void;
        alive: () => boolean;
      }>;
      lastAllow: number;
      timer: ReturnType<typeof setTimeout> | undefined;
    }
  >();
  const headers = {
    authorization: `Bearer ${options.token}`,
    "content-type": "application/json",
  };

  /** One POST, tried again once only when it failed before any answer. */
  async function post(
    question:
      | (ForwardQuestion & { features: string[] })
      | ((ForwardQuestion | ForwardAddressQuestion) & { mark: true })
      | (ForwardBindQuestion & { start: true }),
  ): Promise<Response> {
    const signal = AbortSignal.timeout(askMs);
    const send = () =>
      fetch(forwardUrl, {
        method: "POST",
        headers,
        body: JSON.stringify(question),
        redirect: "error",
        signal,
      });
    try {
      return await send();
    } catch (error) {
      // A kept connection the API closed while shutting down fails here
      // with nothing answered; the question is the same if asked again.
      if (signal.aborted) throw error;
      return await send();
    }
  }

  async function askNow(question: ForwardQuestion): Promise<ForwardAnswer> {
    const started = now();
    let answer: ForwardAnswer;
    let status: number | null = null;
    try {
      const { apiConnections, comparing, ...asked } = question;
      const response = await post({
        ...asked,
        features: [
          ...FORWARD_FEATURES,
          ...(apiConnections ? ["api-connections"] : []),
          ...(comparing ? ["comparing"] : []),
        ],
      });
      status = response.status;
      if (status === 404) {
        await response.body?.cancel();
        answer = { kind: "older" };
      } else if (status !== 200) {
        await response.body?.cancel();
        answer = {
          kind: failing(status) ? "unanswered" : "unread",
          reason: `the authorizer answered ${status}`,
        };
      } else {
        const body: unknown = await response.json().catch(() => null);
        answer = forwardAnswerOf(body, rules.denyOf) ?? {
          kind: "unread",
          reason: "the authorizer's answer could not be read",
        };
      }
    } catch (error) {
      answer = { kind: "unanswered", reason: messageOf(error) };
    }
    const fields = {
      host: question.host,
      port: question.port,
      outcome: answer.kind === "deny" ? `deny:${answer.reason}` : answer.kind,
      status,
      ask_ms: Math.round(now() - started),
    };
    if (status === 401) {
      logger.error("Forward allow list refused this proxy's bearer", fields);
    } else if (answer.kind === "unread" || answer.kind === "unanswered") {
      logger.warn("Forward allow list could not be read", {
        ...fields,
        reason: answer.reason,
      });
    } else {
      logger.info("Forward allow list asked", fields);
    }
    return answer;
  }

  function ask(question: ForwardQuestion): Promise<ForwardAnswer> {
    const key = keyOf(question);
    const at = now();
    for (const [old, kept] of refused)
      if (kept.until <= at) refused.delete(old);
    const kept = refused.get(key);
    if (kept !== undefined) return Promise.resolve(kept.answer);
    const flying = inFlight.get(key);
    if (flying !== undefined) return flying;
    const asked = askNow(question)
      .then((answer) => {
        // Only a refusal: an answer that could not be read, or an older
        // API's, is asked again by the next connection.
        if (answer.kind === "deny") {
          refused.set(key, { until: now() + refusalMs, answer });
        }
        return answer;
      })
      .finally(() => inFlight.delete(key));
    inFlight.set(key, asked);
    return asked;
  }

  /** The authorizer's addresses, looked up now into what is remembered. */
  async function authorizerAddresses(): Promise<string[] | null> {
    if (isIP(authorizerHost) !== 0) return [];
    try {
      authorizerSeen(rules.addressKeys(await resolve(authorizerName)));
    } catch {}
    return authorizerSeen([]);
  }

  /**
   * The addresses of the credential route hosts, as address keys. A host
   * that does not resolve drops out: the API's own comparison still stands.
   */
  async function credentialAddresses(
    hosts: readonly string[],
  ): Promise<Set<string>> {
    const at = now();
    for (const [host, lookup] of credentialLookups) {
      if (at - lookup.at >= CREDENTIAL_ADDRESS_MEMORY_MS) {
        credentialLookups.delete(host);
      }
    }
    const keys = new Set<string>();
    await Promise.all(
      hosts.map(async (host) => {
        if (isIP(host) !== 0) {
          for (const key of rules.addressKeys([host])) keys.add(key);
          return;
        }
        let lookup = credentialLookups.get(host);
        if (lookup === undefined || at - lookup.at >= CREDENTIAL_LOOKUP_MS) {
          const seen =
            lookup?.seen ??
            rules.addressMemory(
              CREDENTIAL_ADDRESS_MEMORY_MS,
              ADDRESSES_KEPT,
              now,
            );
          lookup = { at, seen };
          credentialLookups.set(host, lookup);
          try {
            seen(rules.addressKeys(await resolve(host)));
          } catch (error) {
            logger.warn("A credential route host did not resolve", {
              host,
              error,
            });
          }
        }
        // A memory with a hole holds off what it holds all the same.
        for (const key of lookup.seen([]) ?? []) keys.add(key);
      }),
    );
    // A NAT64 answer is reached at the IPv4 address it carries, which an
    // address the judge is asked about may be written as.
    for (const key of [...keys]) {
      const carried = nat64Ipv4(key);
      if (carried !== null) keys.add(carried);
    }
    return keys;
  }

  async function judge(
    question: ForwardQuestion,
    grant: ForwardGrant,
  ): Promise<ForwardJudge | null> {
    const host = hostKey(question.host) ?? question.host;
    const [authorizer, credential] = await Promise.all([
      authorizerAddresses(),
      credentialAddresses(grant.credentialHosts),
    ]);
    if (authorizer === null && grant.network === "private") return null;
    const installation = rules.installationHosts(
      grant.deny,
      authorizerHost,
      authorizer ?? [],
    );
    const literal = isIP(question.host) !== 0;
    return (address) => {
      const own =
        grant.network === "private"
          ? installation.has(host)
            ? `${question.host} is the installation's own`
            : rules.privateRefusal(address, installation)
          : rules.installationRefusal(question.host, [address], installation);
      if (own !== null) return own;
      if (grant.webRead && isCloudInternalAddress(address)) {
        return `${address} answers only inside a cloud`;
      }
      if (grant.credentialHosts.includes(host)) {
        return `${question.host} is a credential route's host`;
      }
      // Under a name on a public address the TLS gate binds the name; an
      // address literal, or a private address, binds nothing further.
      const keys = [addressKey(address), nat64Ipv4(address)];
      if (
        keys.some((key) => key !== null && credential.has(key)) &&
        (literal || classifyAddress(address) !== "public")
      ) {
        return `${address} is a credential route's address`;
      }
      return null;
    };
  }

  async function deniedNow(): Promise<string[] | null> {
    try {
      const response = await fetch(privateDenyUrl, {
        method: "POST",
        headers,
        body: "{}",
        redirect: "error",
        signal: AbortSignal.timeout(askMs),
      });
      if (response.status !== 200) {
        await response.body?.cancel();
        return null;
      }
      const body: unknown = await response.json().catch(() => null);
      const deny = rules.denyOf((body as { deny?: unknown } | null)?.deny);
      return deny === null || deny.length === 0 ? null : deny;
    } catch {
      return null;
    }
  }

  function schedule(key: string): void {
    const group = watched.get(key);
    if (group === undefined) return;
    // A recheck that failed opened nothing again: what it was for ends.
    const failed = () => endAll(key, "it could not be judged again");
    group.timer = later(logger, "recheck", intervalMs, failed, () =>
      recheck(key),
    );
    group.timer.unref?.();
  }

  /** False once no member's exchange is still going; the group is gone then. */
  function prune(key: string, group: { members: Set<{ alive(): boolean }> }) {
    for (const member of group.members) {
      if (!member.alive()) group.members.delete(member);
    }
    if (group.members.size > 0) return true;
    watched.delete(key);
    return false;
  }

  /** One that cannot be ended keeps none of the others open. */
  function endOne(member: { end(reason: string): void }, reason: string): void {
    try {
      member.end(reason);
    } catch (error) {
      failedAlone(logger, "recheck end", error);
    }
  }

  function endAll(key: string, reason: string): void {
    const group = watched.get(key);
    if (group === undefined) return;
    watched.delete(key);
    clearTimeout(group.timer);
    for (const member of [...group.members]) endOne(member, reason);
  }

  async function recheck(key: string): Promise<void> {
    const group = watched.get(key);
    if (group === undefined) return;
    group.timer = undefined;
    if (!prune(key, group)) return;
    const answer = await askNow(group.question);
    if (watched.get(key) !== group || !prune(key, group)) return;
    if (answer.kind === "deny" || answer.kind === "older") {
      endAll(key, "its row is gone");
      return;
    }
    if (answer.kind === "unread" || answer.kind === "unanswered") {
      if (now() - group.lastAllow >= graceMs) {
        endAll(key, "no answer from the authorizer within the grace");
        return;
      }
      schedule(key);
      return;
    }
    group.lastAllow = now();
    const judged = await judge(group.question, answer.grant);
    if (watched.get(key) !== group || !prune(key, group)) return;
    const rules = rulesKey(answer.grant);
    for (const member of [...group.members]) {
      const reason =
        member.network !== answer.grant.network
          ? "its row's network changed"
          : // Opened under other rules, or under none: it is judged anew.
            member.rules !== rules
            ? "its entries' rules changed"
            : judged === null
              ? "the authorizer's addresses are unknown"
              : judged(member.address);
      if (reason === null) continue;
      group.members.delete(member);
      endOne(member, reason);
    }
    if (group.members.size === 0) {
      watched.delete(key);
      return;
    }
    schedule(key);
  }

  function watch(
    question: ForwardQuestion,
    grant: ForwardGrant,
    address: string,
    end: (reason: string) => void,
    alive: () => boolean = () => true,
  ): () => void {
    const key = keyOf(question);
    let group = watched.get(key);
    if (group === undefined) {
      group = {
        question,
        members: new Set(),
        lastAllow: now(),
        timer: undefined,
      };
      watched.set(key, group);
      schedule(key);
    }
    const member = {
      network: grant.network,
      rules: rulesKey(grant),
      address,
      end,
      alive,
    };
    group.members.add(member);
    const mine = group;
    return () => {
      mine.members.delete(member);
      if (mine.members.size > 0 || watched.get(key) !== mine) return;
      clearTimeout(mine.timer);
      watched.delete(key);
    };
  }

  async function bind(question: ForwardBindQuestion): Promise<ForwardBound> {
    let status: number | null = null;
    let bound: ForwardBound = "unread";
    try {
      const response = await post({ ...question, start: true });
      status = response.status;
      if (status === 200) {
        const body: unknown = await response.json().catch(() => null);
        const said = body as { bound?: unknown; elsewhere?: unknown } | null;
        if (said?.bound === true) bound = "bound";
        else if (said?.bound === false) {
          bound = said.elsewhere === true ? "elsewhere" : "refused";
        }
      } else {
        await response.body?.cancel();
      }
    } catch {}
    const fields = { outcome: bound, status };
    if (bound === "unread") {
      logger.warn("Egress trace ID bind could not be asked", fields);
    } else {
      logger.info("Egress trace ID bind asked", fields);
    }
    return bound;
  }

  async function mark(
    question: ForwardQuestion | ForwardAddressQuestion,
  ): Promise<ForwardMarked> {
    let status: number | null = null;
    let marked: ForwardMarked = "unread";
    try {
      const response = await post({ ...question, mark: true });
      status = response.status;
      if (status === 200) {
        const body: unknown = await response.json().catch(() => null);
        const said = body as {
          decision?: unknown;
          reason?: unknown;
          marked?: unknown;
        } | null;
        if (said?.decision === "allow") {
          // Not guessed when not said: the line leaves it out.
          marked = MARKED_BY.has(said.marked)
            ? (said.marked as ForwardMarkedBy)
            : "open";
        } else if (
          said?.decision === "deny" &&
          (said.reason === "stale" || said.reason === "shared_address")
        ) {
          marked = said.reason;
        }
      } else {
        await response.body?.cancel();
        if (failing(status)) marked = "unanswered";
      }
    } catch {
      marked = "unanswered";
    }
    if (marked === "unread" || marked === "unanswered") {
      logger.warn("Forward mark could not be asked", {
        host: question.host,
        port: question.port,
        status,
      });
    }
    return marked;
  }

  const markingAt = new Map<string, Promise<ForwardMarked>>();
  function markAt(question: ForwardAddressQuestion): Promise<ForwardMarked> {
    const asking = markingAt.get(question.client);
    if (asking !== undefined) return asking;
    const marked = mark(question).finally(() => {
      markingAt.delete(question.client);
    });
    markingAt.set(question.client, marked);
    return marked;
  }

  return {
    ask,
    mark,
    markAt,
    bind,
    judge,
    deniedNow,
    watch,
    stop() {
      for (const group of watched.values()) clearTimeout(group.timer);
      watched.clear();
    },
  };
}
