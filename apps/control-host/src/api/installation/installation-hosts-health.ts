import type {
  InstallationHostsPendingCause,
  InstallationStatus,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";

/**
 * How long the list may stay untold before it is called stuck: past a
 * restart's window (a few seconds), and well inside the time the egress
 * proxy holds a call that waits on it.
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
    "the list passes 256 hosts: fewer workers running beside one egress proxy at once; do not drop EGRESS_PRIVATE_DENY_HOSTS entries to fit, as what they hold off would open",
  egress_proxy_silent:
    "an egress proxy does not say its own addresses: an image from before this API is running; upgrade the egress proxy",
  address_unreported:
    "a component answers with an address no running process reported, or no running scheduler reports the addresses of the containers that report none: an image from before the reports, or a process that cannot reach the database or the container runtime; upgrade or restart it",
};

/**
 * Since when the hosts cannot be told, and why, as the log says it: past a
 * restart's window an error says what to fix, as every public model call
 * waits on them too.
 */
export const hostsHealthLog = (
  logger: Pick<StructuredLogger, "error" | "info">,
): Pick<
  Parameters<typeof createInstallationHostsHealth>[0],
  "stuck" | "recovered"
> => ({
  stuck: (cause, forMs) =>
    logger.error(
      "The installation's own addresses have not been told for longer than a restart takes: every public model call, model list read and workspace MCP request waits on them, and a model call fails once the egress proxy stops holding it",
      {
        reason_code: "installation_hosts_pending",
        cause: cause ?? "untold",
        for_ms: forMs,
        fix:
          cause === null
            ? "the warnings before this line name what did not answer"
            : INSTALLATION_HOSTS_FIX[cause],
      },
    ),
  recovered: (forMs) =>
    logger.info("The installation's own addresses are told again", {
      for_ms: forMs,
    }),
});

type State = NonNullable<InstallationStatus["installation_hosts"]>;

/**
 * Watches the installation's own hosts as they are asked: since when they
 * cannot be told and the latest cause seen meanwhile that has not cleared
 * since. Past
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
  // Oldest first; a cause told again moves to the end.
  let causes: InstallationHostsPendingCause[] = [];
  let told = false;
  const cause = () => causes.at(-1) ?? null;

  function check(at: number): void {
    if (since === null || told || at - since < after) return;
    told = true;
    deps.stuck(cause(), at - since);
  }

  return {
    /** A cause one of the asks saw; kept for the current untold stretch. */
    noted(seen: InstallationHostsPendingCause): void {
      causes = [...causes.filter((one) => one !== seen), seen];
    },
    /** A cause whose source answered again, though the list may still not. */
    cleared(gone: InstallationHostsPendingCause): void {
      causes = causes.filter((one) => one !== gone);
    },
    /** What one ask of the hosts gave. */
    listed(list: readonly string[] | null): void {
      const at = now();
      if (list !== null) {
        if (told && since !== null) deps.recovered(at - since);
        since = null;
        causes = [];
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
            cause: cause(),
            since: new Date(since).toISOString(),
          };
    },
  };
}

export type InstallationHostsHealth = ReturnType<
  typeof createInstallationHostsHealth
>;

/**
 * One beat of the watch for a timer. While the hosts are untold they are
 * asked again first: after a deploy that starts the API beside a component
 * whose first report lands a moment after the first ask, the next ask tells
 * them and `stuck` is never said. One that stays untold is still timed from
 * its first untold ask, so `stuck` comes on the same schedule.
 */
export function installationHostsBeat(
  health: InstallationHostsHealth,
  ask: () => Promise<unknown>,
): () => Promise<void> {
  let asking = false;
  return async () => {
    if (!asking && health.state().state === "pending") {
      asking = true;
      try {
        await ask();
      } catch {
        // An ask that throws is an untold list, told to the health by it.
      } finally {
        asking = false;
      }
    }
    health.tick();
  };
}
