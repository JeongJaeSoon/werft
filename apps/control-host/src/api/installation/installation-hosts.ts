import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import {
  type HostAddress,
  INSPECTED_COMPONENT,
  REPORTING_COMPONENTS,
} from "@werft-ai/db/component-addresses";
import { connectionHost } from "@werft-ai/db/pool";
import { resolveEveryTime } from "@werft-ai/system";
import type { Lookup } from "../oidc/provider-http.ts";
import { addressKey, hostKey } from "../oidc/registered-network.ts";

/** An answer's key, or null for one that is no address. */
function answerKey(answer: string): string | null {
  const zone = answer.indexOf("%");
  return isIP(zone < 0 ? answer : answer.slice(0, zone)) === 0
    ? null
    : addressKey(answer);
}

/** What the egress proxy reads of a grant's deny list, and no more. */
export const MAX_DENIED_HOSTS = 256;
/**
 * How long an address a name answered with stays denied after the name
 * moved: a connection to it may outlive the answer, as the proxy keeps the
 * authorizer's for the same five minutes.
 */
const MEMORY_MS = 5 * 60_000;
const LOOKUP_TIMEOUT_MS = 5_000;

/**
 * A name asked of the resolver on every call, as the egress proxy asks: an
 * answer kept for its TTL would leave a host that moved out of the list
 * the proxy is judging the new address against.
 */
export const freshLookup: Lookup = (host) => resolveEveryTime(host);

/**
 * The hosts this installation is wired to, read from the API's own
 * environment and spelled as configured: its database, its worker gateway,
 * its object store, its authorizer listener, the Kubernetes API, and what
 * the deployment and the operator add in `EGRESS_PRIVATE_DENY_HOSTS` (the
 * API's own Service names, a front VIP or NAT address no interface of this
 * process shows). Throws on a value that names no host: a deny list with a
 * hole is not one.
 */
export function installationHostNames(
  env: Record<string, string | undefined>,
): string[] {
  // By spelling, not by key: `db.corp` and `db.corp.` are one key and may
  // be two answers where a search domain is set, and both are held off.
  const names = new Set<string>();
  const add = (variable: string, host: string) => {
    if (hostKey(host) === null) {
      throw new Error(
        `${variable} names no host a private upstream can be held off`,
      );
    }
    names.add(host.toLowerCase());
  };
  for (const variable of [
    "DATABASE_URL",
    "WORKER_GATEWAY_URL",
    "AWS_ENDPOINT_URL",
  ]) {
    const given = env[variable];
    const value = given?.trim();
    if (variable === "DATABASE_URL" && given) {
      // Where the driver connects (a `host` parameter over the URL's own)
      // and the URL's own host besides: either may be the database. A
      // socket path names no host to hold off. The driver parses the value
      // as given, untrimmed, even one that is only blanks.
      const driver = connectionHost(given);
      const own = value ? URL.parse(value)?.hostname : undefined;
      for (const host of [driver, own]) {
        if (!host) continue;
        // The driver dials an IPv6 address with its zone; the address
        // alone is what is held off, as an interface's is.
        const zone = host.indexOf("%");
        add(
          variable,
          zone > 0 && isIP(host.slice(0, zone)) === 6
            ? host.slice(0, zone)
            : host,
        );
      }
      continue;
    }
    if (!value) continue;
    add(variable, URL.parse(value)?.hostname ?? "");
  }
  // With no endpoint of its own the storage client is the AWS SDK's, which
  // then reads this one for S3. Not otherwise: a value nothing uses may name
  // a host that no longer resolves, and every private grant would wait on it.
  const s3 = env.AWS_ENDPOINT_URL_S3?.trim();
  if (
    s3 &&
    !env.AWS_ENDPOINT_URL?.trim() &&
    env.CHECKPOINT_OBJECT_STORE?.trim() !== "disabled"
  ) {
    add("AWS_ENDPOINT_URL_S3", URL.parse(s3)?.hostname ?? "");
  }
  for (const variable of [
    "EGRESS_AUTHORIZER_HOST",
    "KUBERNETES_SERVICE_HOST",
  ]) {
    const value = env[variable]?.trim();
    if (value) add(variable, value);
  }
  for (const entry of (env.EGRESS_PRIVATE_DENY_HOSTS ?? "").split(",")) {
    if (entry.trim() !== "") add("EGRESS_PRIVATE_DENY_HOSTS", entry.trim());
  }
  return [...names];
}

/**
 * The installation's own components by name, as its deployment renders
 * them and never from the operator's values: the egress proxy and its
 * listeners, the scheduler, the reconciler, Slack and the rest (compose
 * service names, the chart's Services). Unset or empty, nothing says which
 * hosts they are: null, and no private upstream is registered or granted.
 * An entry ending in `?` is one the deployment may leave out (a one-shot
 * that exits, a profile that is off); the mark is kept for
 * `createInstallationHosts`. Throws on an entry that names no host, as
 * `installationHostNames` does.
 */
export function componentHostNames(
  env: Record<string, string | undefined>,
): string[] | null {
  const names = new Set<string>();
  for (const entry of (env.INSTALLATION_COMPONENT_HOSTS ?? "").split(",")) {
    const host = entry.trim();
    if (host === "") continue;
    if (hostKey(host.replace(/\?$/, "")) === null) {
      throw new Error(
        "INSTALLATION_COMPONENT_HOSTS names no host a private upstream can be held off",
      );
    }
    names.add(host.toLowerCase());
  }
  return names.size === 0 ? null : [...names];
}

/**
 * The components whose every process says what its own addresses are, as
 * the deployment renders them and never from the operator's values: names
 * out of `components`. An address one of them answers with that no report
 * holds is a process whose other addresses nothing knows (one on a network
 * the name does not answer for, one from before reports), and there is no
 * list until it reports. Unset or empty, nothing says which they are: null,
 * and no private upstream is registered or granted. Throws on a name the
 * components do not hold, which would never be asked.
 */
export function reportingHostNames(
  env: Record<string, string | undefined>,
  components: readonly string[] | null,
): string[] | null {
  const hosts = reportingHostComponents(env, components);
  return hosts === null ? null : [...hosts.keys()];
}

/**
 * Those names, each with the component whose processes it answers with:
 * `name=component` as the deployment renders it (the chart's headless
 * Services), or the name alone where the two are one (compose's services).
 * An address a name answers with is covered only by a process of that
 * component still reporting. Throws, as `reportingHostNames` does, on a
 * name the components do not hold, and on a component that reports no
 * addresses: a name nothing could ever cover.
 */
export function reportingHostComponents(
  env: Record<string, string | undefined>,
  components: readonly string[] | null,
): ReadonlyMap<string, string> | null {
  const known = new Set(
    (components ?? []).map((entry) => entry.replace(/\?$/, "")),
  );
  const reports: ReadonlySet<string> = new Set(REPORTING_COMPONENTS);
  const names = new Map<string, string>();
  for (const entry of (env.INSTALLATION_REPORTING_HOSTS ?? "").split(",")) {
    const [host = "", component = host, ...more] = entry
      .trim()
      .toLowerCase()
      .split("=");
    if (host === "" && more.length === 0 && component === "") continue;
    if (!known.has(host)) {
      throw new Error(
        "INSTALLATION_REPORTING_HOSTS names a host INSTALLATION_COMPONENT_HOSTS does not",
      );
    }
    if (more.length > 0 || !reports.has(component)) {
      // Says which entry, what is taken and how to write it: an installation
      // that renamed its services meets this at its first start on this build.
      throw new Error(
        `INSTALLATION_REPORTING_HOSTS names a component that reports no addresses: "${entry.trim()}". A component is one of ${REPORTING_COMPONENTS.join(", ")}; a host of another name is written name=component, as in proxy=egress-proxy`,
      );
    }
    names.set(host, component);
  }
  return names.size === 0 ? null : names;
}

/**
 * Whether the deployment has a scheduler read the addresses of the
 * containers that report none and report them in their place, as it renders
 * it and never from the operator's values: compose names those services to
 * the scheduler and to the API alike in `INSTALLATION_INSPECTED_SERVICES`.
 * Set, the API waits on that report as it does on a component's own. Unset
 * or empty, nothing is read for them and nothing waited on (the chart,
 * where a Pod has one address and its name answers with it).
 */
export function inspectedByDeployment(
  env: Record<string, string | undefined>,
): boolean {
  return (env.INSTALLATION_INSPECTED_SERVICES ?? "")
    .split(",")
    .some((entry) => entry.trim() !== "");
}

/**
 * Where every egress proxy process says what its own addresses are at that
 * moment, as the deployment renders it and never from the operator's
 * values: `http://<name>:<port>`, the name one of `reporting` that answers
 * with each proxy process (compose's service, the chart's headless Service)
 * and the port of their credential routes. A report is as old as the
 * proxy's watch of its interfaces; asked itself, a proxy says the address
 * it took a moment ago. Unset or empty, nothing says where to ask: null,
 * and no private upstream is registered or granted. Throws on a value that
 * is not that, or whose name `reporting` does not hold: one never asked.
 */
export function proxyAddressesEndpoint(
  env: Record<string, string | undefined>,
  reporting: readonly string[] | null,
): { host: string; port: number } | null {
  const value = env.INSTALLATION_PROXY_ADDRESSES_URL?.trim() ?? "";
  if (value === "") return null;
  const url = URL.parse(value);
  if (
    url === null ||
    url.protocol !== "http:" ||
    url.port === "" ||
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw new Error(
      "INSTALLATION_PROXY_ADDRESSES_URL is not http://<name>:<port>",
    );
  }
  const host = url.hostname.toLowerCase();
  if (reporting?.includes(host) !== true) {
    throw new Error(
      "INSTALLATION_PROXY_ADDRESSES_URL names a host INSTALLATION_REPORTING_HOSTS does not",
    );
  }
  return { host, port: Number(url.port) };
}

/** The resolver's code for a failed question, or null when it gave none. */
function failureCode(error: unknown): string | null {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === "string" && /^E[A-Z0-9_]+$/.test(code) ? code : null;
}

/**
 * A resolver's answer that the name has no address, as against no answer.
 * Docker's DNS answers a name no container holds with what the host's
 * resolver says, and one that takes no single label says not implemented,
 * which getaddrinfo reports as EAI_AGAIN (Bun up to 1.3.14 renamed it
 * ENOTIMP): taken as absence only of a component the deployment may leave
 * out, as a running one never gets it from the DNS that holds its name.
 */
function noSuchName(code: string | null, mayBeLeftOut: boolean): boolean {
  return (
    code === "ENOTFOUND" ||
    code === "ENODATA" ||
    (mayBeLeftOut && (code === "ENOTIMP" || code === "EAI_AGAIN"))
  );
}

/**
 * The failures a name has while its process restarts: Docker's DNS has no
 * container to answer with for a moment, or the resolver does not answer
 * in time. A name that answered within the five minutes is then held off
 * at what it answered with, as a component that left its name is.
 */
const RESTARTING = new Set(["EAI_AGAIN", "ENOTFOUND", "ETIMEOUT"]);

/**
 * What one call to the installation's hosts tells beside its list.
 * `failed`: what a direct ask of this call threw. `known`: told once when
 * the call leaves no list, with every key it knows the installation holds
 * all the same (each wired name, what the names answered within the five
 * minutes, the interfaces, reports and direct answers it read). Those are
 * never a list: whoever takes them still treats anything else as unknown.
 */
export type InstallationHostsWatch = {
  failed?: (error: unknown) => void;
  known?: (keys: readonly string[]) => void;
};

/**
 * A wired host one call leaves out: its name and what it answered, but not
 * an address that anything else in the list holds. Where its container's
 * addresses are read in its place (`inspected`), the ones it answered this
 * call with are left out of that read too, and no other: a name that
 * answers with another read container's address leaves that one out. For
 * the grant whose upstream that host is (the object store's own route, held
 * to its one host:port); still asked, so a failure of it leaves no list as
 * for any other call.
 */
export type InstallationHostsExcept = { except?: string };

/**
 * Every key a call read on its way, for `InstallationHostsWatch.known`:
 * kept apart from the list, which is weighed without it.
 */
type Seen = Set<string>;

/**
 * The installation's own hosts as keys, for a private grant's deny list
 * and for refusing one at registration: every address of this process's
 * interfaces and each of `names` with the addresses it resolves to, and
 * the addresses a name answered with in the last five minutes. Every call
 * asks every name itself, after it was made, so its list is never older
 * than the call; it adds what any other call learnt meanwhile. Null when a
 * name cannot be resolved, when a later question of a name failed while
 * this call waited, or when the list would pass what the proxy reads: the
 * caller then gives no private grant, never a shorter list.
 *
 * `components` are held off the same way, except that one the resolver
 * says has no such name (one not in DNS) is held off by its name and
 * whatever address it answered with in the last five minutes. Null, they
 * cannot be told, and neither can the list. One marked `?` (see
 * `componentHostNames`) is absent on not implemented too. Any name, wired
 * and reporting ones too, that fails as a restarting process's does
 * (`RESTARTING`) is held off the same way while what it answered is under
 * five minutes old: such a failure closes no other call, and counts as no
 * answer. A name with nothing that recent leaves no list.
 *
 * `reported` are the addresses the components' own processes said they
 * hold (every interface, on whatever network), and all of them are in the
 * list: a name answers with one address of a process, not with the ones it
 * has on other networks. They only ever add to it, and are read after the
 * names answered. Each address a name in `reporting` answers with must be
 * among those of a process still reporting, or be this process's own; while
 * one is not, or while they cannot be read, there is no list. A name in
 * `reporting` has to answer too, unless it is marked `?`: one that is
 * gone from its name may be running where the name does not show. Null
 * `reporting`, the names cannot be told, and neither can the list.
 *
 * `direct` are asked last, each for the addresses of something no name
 * and no report gives whole (the database server's, read from the server
 * itself). What they say is added to the list and to nothing else: it
 * stands for no reporting process. Nothing of an earlier call is kept, so
 * one that cannot tell now leaves no list now.
 */
export function createInstallationHosts(deps: {
  names: readonly string[];
  components?: readonly string[] | null;
  /** See `reportingHostNames`. Left out, no name waits on a report. */
  reporting?: readonly string[] | null;
  /**
   * What each component's process reported of late, and whether it is
   * still reporting; null when unreadable.
   */
  reported?: () => Promise<
    | readonly {
        addresses: readonly string[];
        live: boolean;
        /** The component the process is of; needed with `componentOf`. */
        component?: string;
      }[]
    | null
  >;
  /**
   * The component each name in `reporting` answers with (see
   * `reportingHostComponents`). An address such a name answers with is then
   * covered only by a process of that component still reporting, or by this
   * process where the component is `self`: a row left by a process of
   * another component that ended without saying so stands for nothing that
   * answers at its address under this name. A name it does not hold, or a
   * row that names no component, covers nothing. Left out, any process
   * still reporting covers any name.
   */
  componentOf?: ReadonlyMap<string, string>;
  /**
   * What the names answered with, kept where every API process reads it: one
   * that just started has not asked before, and what a name answered another
   * a moment ago may still be the installation's. `keep` takes what one
   * call's questions were answered with and is not waited on; `recent` only
   * ever adds to the list, and unreadable leaves none. What is read under
   * the left-out name of `InstallationHostsExcept` is left out with it.
   */
  shared?: {
    keep: (answered: readonly HostAddress[]) => void;
    recent: () => Promise<readonly HostAddress[]>;
  };
  /** The component this process is of. `api` when left out. */
  self?: string;
  /** Told once each time a name answers with an address no report holds. */
  unreported?: (host: string) => void;
  /**
   * Whether the deployment has a process that reports the addresses of
   * the containers that report none (see `inspectedByDeployment`). While no
   * row of it is a running process's, what those containers hold is not
   * known, and there is no list. Its rows only ever add to the list: they
   * stand for no process at any address, so they cover no name's answer.
   */
  inspected?: boolean;
  /** Told once each time no running process reports those addresses. */
  uninspected?: () => void;
  /**
   * Asked at the end of every call that has a list so far, before its
   * length is weighed. Each gives addresses, or null when it cannot tell;
   * null, a throw or an answer that is no address leaves no list.
   * Once all have answered, what was weighed before them is weighed again
   * (this process's interfaces, a later question that failed, an answer no
   * report holds), and an address a name first answered with meanwhile
   * leaves no list: a call beside this one may have seen it while they were
   * awaited.
   * What one throws is told to `failed` of the call that asked it, and to
   * no other call.
   * `answersOf` is what a name answered the questions asked of it since
   * this call began with, as keys: those a call beside this one asked
   * among them. Null,
   * what to ask cannot be told, and neither can the list; left out, nothing
   * is asked.
   * `known` takes addresses the ask read that are the installation's
   * whatever it gives (what one proxy said while another did not): told to
   * `watch.known` when the call leaves no list, and never put in the list.
   * `last` takes a check to be held to at the very end: after all of the
   * above was weighed again, and with nothing awaited between it and the
   * list. One that says false, or throws, leaves no list; one given once
   * the checks were run is not held to. For what only
   * the one that asked can tell (whether everything a name answered with
   * was asked): an address in the list already is not new to it, whoever
   * was or was not asked there.
   */
  direct?:
    | readonly ((ctx: {
        answersOf: (host: string) => readonly string[];
        last: (check: () => boolean) => void;
        known: (addresses: readonly string[]) => void;
      }) => Promise<readonly string[] | null>)[]
    | null;
  interfaces?: () => readonly string[];
  lookup?: Lookup;
  /** A clock that never steps back; what it counts from does not matter. */
  now?: () => number;
  /**
   * Told once each time a name stops answering, with why; `held` when it is
   * held off at its last addresses meanwhile, and again once it no longer is.
   */
  unanswered?: (host: string, reason: string, held: boolean) => void;
  /** Told each time a list would hold more than MAX_DENIED_HOSTS hosts. */
  overflowed?: (count: number) => void;
}): (
  watch?: InstallationHostsWatch,
  options?: InstallationHostsExcept,
) => Promise<readonly string[] | null> {
  const lookup = deps.lookup ?? freshLookup;
  const capped = (hosts: ReadonlySet<string>): string[] | null => {
    if (hosts.size <= MAX_DENIED_HOSTS) return [...hosts];
    deps.overflowed?.(hosts.size);
    return null;
  };
  const now = deps.now ?? (() => performance.now());
  const interfaces =
    deps.interfaces ??
    (() =>
      Object.values(networkInterfaces()).flatMap((entries) =>
        (entries ?? []).map((entry) => entry.address),
      ));
  // The key each name is compared by, and the spelling the resolver is
  // asked: a trailing dot keeps a name off the search domains.
  // A wired name must answer; a component may be absent, and one marked
  // as one the deployment may leave out may be absent on not implemented.
  const absence = new Map<string, { absentOk: boolean; leftOut: boolean }>();
  for (const entry of deps.components ?? []) {
    const name = entry.replace(/\?$/, "");
    // Unmarked anywhere is unmarked: a mark never widens what an entry
    // without one asks.
    const prior = absence.get(name);
    const leftOut = entry !== name && (prior === undefined || prior.leftOut);
    absence.set(name, { absentOk: true, leftOut });
  }
  for (const name of deps.names) {
    absence.set(name, { absentOk: false, leftOut: false });
  }
  // A component that reports has to be there to be seen reporting.
  for (const name of deps.reporting ?? []) {
    if (absence.get(name)?.leftOut === false) {
      absence.set(name, { absentOk: false, leftOut: false });
    }
  }
  const wired = [...absence].map(([name, how]) => {
    const key = hostKey(name);
    if (key === null) throw new Error("A wired host names no host");
    return { key, name: name.replace(/^\[|\]$/g, ""), ...how };
  });
  const components = deps.components;
  const reporting =
    deps.reporting === undefined || deps.reporting === null
      ? deps.reporting
      : new Set(deps.reporting);
  // Per name: each address it answered with and when that lapses, the
  // newest question of it that failed, and what it answered the questions
  // a call still running may have to weigh. One per name for the life of
  // the process; the addresses are only ever added to and aged.
  const known = new Map<
    string,
    {
      until: Map<string, number>;
      failed: number;
      /** What `unanswered` was told since the name last answered. */
      told: null | "held" | "failed";
      answers: { question: number; keys: readonly string[] }[];
      unreported: boolean;
    }
  >();
  // Questions are told apart by the order they were asked in, not by the
  // clock, which may read the same for two of them.
  let questions = 0;
  let uninspected = false;

  /** Whether `until` still holds an address at `at`. */
  const remembers = (until: ReadonlyMap<string, number>, at: number) =>
    [...until.values()].some((end) => end > at);

  /**
   * Which question `name` answered, or null when it did not; `held` when
   * it failed and stands for what it answered within the five minutes.
   * `heard` is told every address the answer holds, even one that leaves
   * no list.
   */
  async function ask(
    name: string,
    absentOk: boolean,
    leftOut: boolean,
    heard: (keys: readonly string[]) => void,
  ): Promise<{ question: number; held: boolean } | null> {
    questions += 1;
    const question = questions;
    // An address names itself; its key is already in the list.
    if (isIP(name) !== 0) return { question, held: false };
    let state = known.get(name);
    if (state === undefined) {
      state = {
        until: new Map(),
        failed: 0,
        told: null,
        answers: [],
        unreported: false,
      };
      known.set(name, state);
    }
    const { until } = state;
    const failed = (reason: string) => {
      state.failed = Math.max(state.failed, question);
      if (state.told !== "failed") deps.unanswered?.(name, reason, false);
      state.told = "failed";
      return null;
    };
    let answers: readonly { address: string }[];
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // A lookup cannot be cancelled; one that answers late is not used.
      answers = await Promise.race([
        lookup(name),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                Object.assign(new Error("lookup timed out"), {
                  code: "ETIMEOUT",
                }),
              ),
            LOOKUP_TIMEOUT_MS,
          );
        }),
      ]);
    } catch (error) {
      const code = failureCode(error);
      if (absentOk && noSuchName(code, leftOut)) answers = [];
      else if (
        code !== null &&
        RESTARTING.has(code) &&
        remembers(until, now())
      ) {
        // Neither newest failure nor answer, and no address's time is
        // lengthened: the memory still lapses five minutes after the name
        // last answered.
        if (state.told === null) {
          deps.unanswered?.(
            name,
            `${code}, held off at its last addresses`,
            true,
          );
        }
        state.told ??= "held";
        return { question, held: true };
      } else return failed(code ?? "failed");
    } finally {
      clearTimeout(timer);
    }
    const keys = answers.map(({ address }) => answerKey(address));
    heard(keys.filter((key): key is string => key !== null));
    if (keys.length === 0 && !absentOk) return failed("no address");
    if (keys.includes(null)) return failed("an answer that is no address");
    // An answer to a question asked before the newest failure says nothing
    // of whether the name answers now.
    if (question > state.failed) state.told = null;
    state.answers.push({ question, keys: keys as string[] });
    const at = now();
    for (const key of keys) until.set(key as string, at + MEMORY_MS);
    for (const [address, end] of until) {
      if (end <= at) until.delete(address);
    }
    return { question, held: false };
  }

  /** The list for a call whose first question is `first`. */
  async function list(
    first: number,
    failed: ((error: unknown) => void) | undefined,
    seen: Seen,
    skipped: string | null,
  ): Promise<readonly string[] | null> {
    const configured =
      components !== null && reporting !== null && deps.direct !== null;
    // Interfaces that cannot be read are a list that cannot be told.
    const own = (): readonly string[] | null => {
      try {
        return interfaces();
      } catch {
        return null;
      }
    };
    // What is read is known as it is read, an address beside one that is
    // none among it.
    const note = (addresses: unknown) => {
      if (!Array.isArray(addresses)) return;
      for (const address of addresses) {
        const key = typeof address === "string" ? answerKey(address) : null;
        if (key !== null) seen.add(key);
      }
    };
    const before = own();
    note(before);
    // Asked even when no list can follow: what the names answer is known
    // all the same, and held off where a judgment takes what is known.
    const asked = await Promise.all(
      wired.map(({ name, key, absentOk, leftOut }) =>
        ask(name, absentOk, leftOut, key === skipped ? () => {} : note),
      ),
    );
    deps.shared?.keep(
      wired.flatMap(({ name }, index) =>
        (known.get(name)?.answers ?? [])
          .filter(({ question }) => question === asked[index]?.question)
          .flatMap(({ keys }) =>
            keys.map((address) => ({ host: name, address })),
          ),
      ),
    );
    if (!configured || before === null) return null;
    // What the left-out name answered this call's own question with: read
    // of its container in its place, that is left out with it. Anything
    // else that holds such an address (another name, a process still
    // reporting, this process) keeps it in the list below.
    const left = new Set<string>();
    for (const [index, { name, key }] of wired.entries()) {
      if (key !== skipped) continue;
      const question = asked[index]?.question;
      for (const answer of known.get(name)?.answers ?? []) {
        if (answer.question !== question) continue;
        for (const address of answer.keys) left.add(address);
      }
    }
    const leftOut = (component: string | undefined, address: unknown) =>
      component === INSPECTED_COMPONENT &&
      typeof address === "string" &&
      left.has(answerKey(address) ?? "");
    // After the names: a report that landed while they were asked counts.
    const [reported, shared] = await Promise.all([
      deps.reported === undefined ? [] : deps.reported().catch(() => null),
      deps.shared === undefined ? [] : deps.shared.recent().catch(() => null),
    ]);
    const elsewhere = shared
      ?.filter(({ host }) => hostKey(host) !== skipped)
      .map(({ address }) => address);
    note(elsewhere);
    for (const { addresses, component } of reported ?? []) {
      if (Array.isArray(addresses)) {
        note(addresses.filter((address) => !leftOut(component, address)));
      }
    }
    if (reported === null || elsewhere === undefined) return null;
    const hosts = new Set<string>([
      ...wired.flatMap(({ key }) => (key === skipped ? [] : [key])),
      ...elsewhere,
    ]);
    // This process's, and those of the processes still reporting: what a
    // name in `reporting` may answer with.
    const held = new Set<string>();
    // The same apart, for a name that answers with one component: this
    // process's alone, and the still reporting processes' by component.
    const mine = new Set<string>();
    const heldBy = new Map<string, Set<string>>();
    // Read again: an address this process took while the names were asked.
    const after = own();
    note(after);
    if (after === null) return null;
    for (const address of [...before, ...after]) {
      const key = answerKey(address);
      if (key === null) return null;
      hosts.add(key);
      held.add(key);
      mine.add(key);
    }
    for (const { addresses, live, component } of reported) {
      for (const address of addresses) {
        const key = answerKey(address);
        if (key === null) return null;
        if (leftOut(component, address)) continue;
        hosts.add(key);
        // What was read of another's containers is no process at them.
        if (!live || component === INSPECTED_COMPONENT) continue;
        held.add(key);
        if (component === undefined) continue;
        const of = heldBy.get(component) ?? new Set<string>();
        of.add(key);
        heldBy.set(component, of);
      }
    }
    // Whether `address`, one `name` answered with, is a process's that the
    // name may answer with.
    const covered = (name: string, address: string): boolean => {
      if (deps.componentOf === undefined) return held.has(address);
      const component = deps.componentOf.get(name);
      if (component === undefined) return false;
      return (
        (component === (deps.self ?? "api") && mine.has(address)) ||
        heldBy.get(component)?.has(address) === true
      );
    };
    const at = now();
    for (const [index, { name, key }] of wired.entries()) {
      const mine = asked[index];
      if (mine === null || mine === undefined) return null;
      const state = known.get(name);
      if (state === undefined) continue;
      // A question of this name asked after this call's failed: what this
      // call holds of it may be behind, and nothing says it is not.
      if (state.failed > mine.question) return null;
      // Held at a memory that lapsed since: nothing stands for the name.
      if (mine.held && !remembers(state.until, at)) return null;
      if (key === skipped) continue;
      for (const [address, end] of state.until) {
        if (end <= at) continue;
        hosts.add(address);
        // Held as read: the memory may let it go before the call ends.
        seen.add(address);
      }
    }
    const unreported = (): boolean => {
      let any = false;
      for (const { name } of wired) {
        const state = known.get(name);
        if (state === undefined || reporting?.has(name) !== true) continue;
        // Every answer since this call began, its own among them: a call
        // asked meanwhile may have been answered with other replicas, and no
        // answer says another's replicas are gone.
        const missing = state.answers.some(
          ({ question, keys }) =>
            question >= first &&
            keys.some((address) => !covered(name, address)),
        );
        if (missing && !state.unreported) deps.unreported?.(name);
        state.unreported = missing;
        any ||= missing;
      }
      return any;
    };
    if (unreported()) return null;
    const blind =
      deps.inspected === true &&
      !reported.some(
        ({ component, live }) => live && component === INSPECTED_COMPONENT,
      );
    if (blind && !uninspected) deps.uninspected?.();
    uninspected = blind;
    if (blind) return null;
    const asks = deps.direct ?? [];
    if (asks.length === 0) {
      return capped(hosts);
    }
    const answersOf = (host: string): readonly string[] => {
      const key = hostKey(host);
      const answered = wired
        .filter((entry) => entry.key === key)
        .flatMap(({ name }) => known.get(name)?.answers ?? [])
        .filter(({ question }) => question >= first)
        .flatMap(({ keys }) => keys);
      return [...new Set(answered)];
    };
    const checks: (() => boolean)[] = [];
    const told = await Promise.all(
      asks.map(async (ask) => {
        try {
          return await ask({
            answersOf,
            last: (check) => {
              checks.push(check);
            },
            known: note,
          });
        } catch (error) {
          try {
            failed?.(error);
          } catch {
            // Whoever watches does not decide the list.
          }
          return null;
        }
      }),
    );
    for (const addresses of told) note(addresses);
    // While those were awaited a call beside this one may have seen what
    // this one has not, so what was weighed before them is weighed again.
    const last = own();
    note(last);
    if (last === null) return null;
    for (const address of last) {
      const key = answerKey(address);
      if (key === null) return null;
      hosts.add(key);
      held.add(key);
      mine.add(key);
    }
    const later = now();
    for (const [index, { name, key }] of wired.entries()) {
      const state = known.get(name);
      if (state === undefined) continue;
      const mine = asked[index] as { question: number; held: boolean };
      if (state.failed > mine.question) return null;
      if (mine.held && !remembers(state.until, later)) return null;
      if (key === skipped) continue;
      // An address the name first answered with meanwhile: what was asked
      // directly was asked without it.
      for (const [address, end] of state.until) {
        if (end <= later) continue;
        seen.add(address);
        if (!hosts.has(address)) return null;
      }
    }
    if (unreported()) return null;
    for (const addresses of told) {
      if (addresses === null) return null;
      for (const address of addresses) {
        const key = answerKey(address);
        if (key === null) return null;
        hosts.add(key);
      }
    }
    // Nothing is awaited from here to the list: what a check sees is what
    // the list is given on.
    for (const check of checks) {
      try {
        if (!check()) return null;
      } catch {
        return null;
      }
    }
    return capped(hosts);
  }

  // The first question of each call still running: an answer to a question
  // older than all of them is weighed by none, and let go.
  const calls = new Set<{ first: number }>();
  /** What `watch.known` is told for a call that leaves no list. */
  function knownOf(
    seen: Seen,
    first: number,
    skipped: string | null,
  ): string[] {
    const keys = new Set<string>(seen);
    const at = now();
    for (const { key, name } of wired) {
      if (key === skipped) continue;
      keys.add(key);
      const state = known.get(name);
      for (const [address, end] of state?.until ?? []) {
        if (end > at) keys.add(address);
      }
      // Every answer since the call began, however old the memory of it.
      for (const { question, keys: answered } of state?.answers ?? []) {
        if (question >= first)
          for (const address of answered) keys.add(address);
      }
    }
    return [...keys];
  }

  return async (
    watch?: InstallationHostsWatch,
    options?: InstallationHostsExcept,
  ) => {
    const call = { first: questions + 1 };
    calls.add(call);
    const skipped =
      options?.except === undefined ? null : hostKey(options.except);
    try {
      const seen: Seen = new Set();
      const hosts = await list(
        call.first,
        typeof watch?.failed === "function" ? watch.failed : undefined,
        seen,
        skipped,
      );
      if (hosts === null && typeof watch?.known === "function") {
        try {
          watch.known(knownOf(seen, call.first, skipped));
        } catch {
          // Whoever watches does not decide the list.
        }
      }
      return hosts;
    } finally {
      calls.delete(call);
      const oldest = Math.min(...[...calls].map(({ first }) => first));
      for (const state of known.values()) {
        state.answers = state.answers.filter(
          ({ question }) => question >= oldest,
        );
      }
    }
  };
}
