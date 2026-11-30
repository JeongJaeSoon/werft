import type {
  InstallationHostsPendingCause,
  InstallationStatus,
} from "@werft-ai/contracts";

/**
 * How long the list may stay untold before it is called stuck: past a
 * restart's window (a second or two), and as long as the egress proxy holds
 * a model call that waits on it, after which that call fails.
 */
export const INSTALLATION_HOSTS_STUCK_AFTER_MS = 20_000;

/** What an operator does about each cause; no value of the deployment's. */
export const INSTALLATION_HOSTS_FIX: Record<
  InstallationHostsPendingCause,
  string
> = {
  database_function_refused:
    "the database function that reads the database server's addresses is refused: its owner may not read server files, or the API's role may not run it. Grant the role that ran the migrations (never the API's role) pg_read_server_files and EXECUTE on the server file reader it calls (the two GRANT lines in the database reference), or have a DBA make a superuser the owner of public.installation_database_network_files(); an API that connects as another role needs EXECUTE on it",
  database_addresses_unreadable:
    "the database server's addresses could not be read: the function is not in the public schema, or the server answers for a whole address range; see the database reference",
  component_unresolved:
    "a name in INSTALLATION_COMPONENT_HOSTS or INSTALLATION_REPORTING_HOSTS does not resolve: start that component, or mark one the deployment may leave out with a trailing ?",
  too_many_hosts:
    "the list passes 256 hosts: fewer entries in EGRESS_PRIVATE_DENY_HOSTS, or fewer workers beside one egress proxy",
  egress_proxy_silent:
    "an egress proxy does not say its own addresses: an image from before this API is running; upgrade the egress proxy",
  address_unreported:
    "a component answers with an address no running process reported: an image from before the reports, or a process that cannot reach the database; upgrade or restart it",
};

type State = NonNullable<InstallationStatus["installation_hosts"]>;

/**
 * Watches the installation's own hosts as they are asked: since when they
 * cannot be told and the latest cause seen meanwhile. Past
 * INSTALLATION_HOSTS_STUCK_AFTER_MS untold, `stuck` is told once, with the
 * cause; `recovered` once they are told again after that.
 */
export function createInstallationHostsHealth(deps: {
  stuck: (cause: InstallationHostsPendingCause | null, forMs: number) => void;
  recovered: (forMs: number) => void;
  /** Milliseconds since the epoch. */
  now?: () => number;
  stuckAfterMs?: number;
}) {
  const now = deps.now ?? Date.now;
  const after = deps.stuckAfterMs ?? INSTALLATION_HOSTS_STUCK_AFTER_MS;
  let since: number | null = null;
  let cause: InstallationHostsPendingCause | null = null;
  let told = false;

  function check(at: number): void {
    if (since === null || told || at - since < after) return;
    told = true;
    deps.stuck(cause, at - since);
  }

  return {
    /** A cause one of the asks saw; kept for the current untold stretch. */
    noted(seen: InstallationHostsPendingCause): void {
      cause = seen;
    },
    /** What one ask of the hosts gave. */
    listed(list: readonly string[] | null): void {
      const at = now();
      if (list !== null) {
        if (told && since !== null) deps.recovered(at - since);
        since = null;
        cause = null;
        told = false;
        return;
      }
      since ??= at;
      check(at);
    },
    /** For a timer: tells `stuck` without waiting for the next ask. */
    tick(): void {
      check(now());
    },
    /** Whether the list is untold past the restart window. */
    isStuck(): boolean {
      return since !== null && now() - since >= after;
    },
    state(): State {
      return since === null
        ? { state: "known" }
        : {
            state: "pending",
            reason_code: "installation_hosts_pending",
            cause,
            since: new Date(since).toISOString(),
          };
    },
  };
}

export type InstallationHostsHealth = ReturnType<
  typeof createInstallationHostsHealth
>;
