import type { MonitoringTarget } from "@werft-ai/contracts";
import { workspacePathOf } from "@werft-ai/contracts/console-menu";
import type { MonitoringStore } from "@werft-ai/db";
import {
  parseCollectorSettings,
  type StructuredLogger,
} from "@werft-ai/observability";
import type { EnvironmentCollector } from "./delivery.ts";
import { RESERVED_HEADERS } from "./destinations.ts";

const RETRY_MS = 30_000;
/** Soon after its first workspace is made, an installation has a session. */
const NO_WORKSPACE_RETRY_MS = 2_000;

/**
 * The collector the environment names, which spans went to before one could
 * be connected in the console. Null with none; a value it cannot be read
 * from throws, as it did.
 */
export function environmentCollector(
  env: Readonly<Record<string, string | undefined>>,
): EnvironmentCollector | null {
  const collector = parseCollectorSettings(env);
  if (collector === undefined) return null;
  const { origin, pathname } = new URL(collector.endpoint);
  return {
    url: collector.endpoint,
    storedUrl: `${origin}${pathname}`,
    headers: Object.fromEntries(
      Object.entries(collector.headers).filter(
        ([name]) => !RESERVED_HEADERS.has(name),
      ),
    ),
    tenantHeaders: collector.tenantHeaders,
  };
}

/** The same as the console would show it: an address of the installation's own. */
export const environmentTarget = ({
  storedUrl,
}: Pick<EnvironmentCollector, "storedUrl">): MonitoringTarget & {
  destination: "custom";
} => ({
  destination: "custom",
  endpoint: storedUrl.replace(/\/v1\/traces\/?$/, "").replace(/\/+$/, ""),
});

/**
 * Makes the environment's collector the connection, once in the
 * installation's life: one disconnected in the console stays so. Tried until
 * it is settled, as the database may be away and a new installation has no
 * workspace yet. Resolves after the first try.
 */
export async function carryOverEnvironmentCollector(deps: {
  environment: EnvironmentCollector | null;
  store: Pick<MonitoringStore, "carry">;
  /** Without one the headers cannot be stored: they are read from the environment. */
  canStoreSecrets: boolean;
  carried: () => Promise<void>;
  logger: Pick<StructuredLogger, "info" | "warn">;
  retryMs?: number;
}): Promise<void> {
  const { environment, store, logger } = deps;
  if (environment === null) return;
  const headers =
    deps.canStoreSecrets && Object.keys(environment.headers).length > 0
      ? environment.headers
      : null;
  const attempt = async (): Promise<void> => {
    let wait = NO_WORKSPACE_RETRY_MS;
    try {
      const outcome = await store.carry({
        target: environmentTarget(environment),
        url: environment.storedUrl,
        headers,
      });
      if (outcome === "carried") {
        logger.info(
          `The collector in OTEL_EXPORTER_OTLP_* was carried into ${workspacePathOf("monitoring").en}; traces go on to it`,
          { event: "monitoring.carried" },
        );
        await deps.carried();
      }
      if (outcome !== "no_workspace") return;
    } catch (error) {
      wait = RETRY_MS;
      logger.warn("The collector could not be carried over; retrying", {
        event: "monitoring.carry_failed",
        error,
      });
    }
    setTimeout(() => void attempt(), deps.retryMs ?? wait).unref();
  };
  await attempt();
}
