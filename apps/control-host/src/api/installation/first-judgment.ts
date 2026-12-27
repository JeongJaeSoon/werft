import type { ReadyDetail } from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import type { JudgedNetwork } from "./connection-network.ts";
import type { InstallationHostsHealth } from "./installation-hosts-health.ts";

/** What an authorization still waits on. */
type AuthorizationPending = NonNullable<ReadyDetail["authorization_pending"]>;

/**
 * How long readiness is held back for the first judgment. The console is
 * where an owner fixes what keeps it from coming, so it opens all the same.
 */
export const FIRST_JUDGMENT_WAIT_MS = 20_000;

/**
 * Holds readiness back from the process's start until an outbound request
 * can be judged, so one sent to a ready API is not answered "ask again" for
 * what the API has yet to learn. It opens once and never closes: what is lost
 * later is waited out by the egress proxy.
 */
export function createFirstJudgment(deps: {
  hosts: () => Promise<readonly string[] | null>;
  health: Pick<InstallationHostsHealth, "state">;
  objectStore:
    | { network: () => JudgedNetwork; judge: () => Promise<void> }
    | undefined;
  /** False where the deployment leaves out what the hosts are told by. */
  tellable: boolean;
  /** The deployment has a scheduler report for the containers that do not. */
  inspected: boolean;
  logger: Pick<StructuredLogger, "error">;
  waitMs?: number;
  everyMs?: number;
}) {
  const { health, objectStore } = deps;
  const waitMs = deps.waitMs ?? FIRST_JUDGMENT_WAIT_MS;
  let holding = deps.tellable;
  /** Asks the hosts, then at once the object store that waited on them. */
  const ask = async (): Promise<void> => {
    if ((await deps.hosts()) === null) return;
    if (objectStore?.network() === null) await objectStore.judge();
  };
  const cause = () => {
    const hosts = health.state();
    return hosts.state === "pending" ? hosts.cause : null;
  };
  const pending = (): AuthorizationPending | null => {
    if (health.state().state === "pending") return "installation_hosts";
    return objectStore?.network() === null ? "object_store" : null;
  };
  // A proxy reports through the authorizer, which the chart's Service routes
  // to a ready Pod alone; compose's name answers before the API is ready.
  const needsReady = () => !deps.inspected && cause() === "address_unreported";
  if (holding) {
    // Apart from the asks, one of which may hang.
    const timer = setTimeout(() => {
      holding = false;
      deps.logger.error(
        "Ready without being able to judge every outbound request: until it can, the requests that wait on it are answered 503, and the egress proxy holds a session's for a while",
        {
          reason_code: "authorization_pending",
          pending: pending(),
          cause: cause(),
          after_ms: waitMs,
        },
      );
    }, waitMs);
    void (async () => {
      while (holding) {
        const asked = await ask().then(
          () => true,
          () => false,
        );
        if (asked && (pending() === null || needsReady())) {
          clearTimeout(timer);
          holding = false;
          return;
        }
        await Bun.sleep(deps.everyMs ?? 500);
      }
    })();
  }
  return {
    ask,
    /** For the readiness probe: why it is not ready yet. */
    problems: (): string[] =>
      holding ? [`outbound requests cannot be judged yet (${pending()})`] : [],
    /** And what a ready answer says is still missing. */
    pending: () => (deps.tellable ? pending() : null),
  };
}
