import type { Database } from "@werft-ai/db";
import {
  COMPONENT_ADDRESS_TIMES,
  type HostAddress,
  keepHostAddresses,
  recentHostAddresses,
  reportedComponentAddresses,
} from "@werft-ai/db/component-addresses";
import type { StructuredLogger } from "@werft-ai/observability";
import { classifyAddress } from "@werft-ai/system";
import type { createInstallationHosts } from "./installation-hosts.ts";

/** How long after an address was written it is not written again. */
const WRITTEN_FOR_MS = 30_000;
/**
 * How long a name's answer is read by every API process: the five minutes one
 * process remembers its own for, and the time a row may be behind.
 */
export const HOST_ADDRESS_HELD_MS = 5 * 60_000 + WRITTEN_FOR_MS;

/**
 * The `shared` of `createInstallationHosts`: writes what the names answered
 * where the other API processes read it. A public address is left to the
 * process that was told it: a public object store answers with many that
 * change by the minute, and every process's together would pass what the
 * egress proxy reads. A write that failed is told and tried again with the
 * next answer.
 */
export function sharedHostAddresses(deps: {
  write: (answered: readonly HostAddress[]) => Promise<void>;
  recent: (withinMs: number) => Promise<readonly HostAddress[]>;
  failed: (error: unknown) => void;
  now?: () => number;
}): {
  keep: (answered: readonly HostAddress[]) => void;
  recent: () => Promise<readonly HostAddress[]>;
} {
  const now = deps.now ?? (() => performance.now());
  const written = new Map<string, number>();
  return {
    keep(answered) {
      const at = now();
      for (const [key, end] of written) if (end <= at) written.delete(key);
      const due = new Map(
        answered
          .filter(({ address }) => classifyAddress(address) !== "public")
          .map((row) => [`${row.host} ${row.address}`, row] as const)
          .filter(([key]) => !written.has(key)),
      );
      if (due.size === 0) return;
      for (const key of due.keys()) written.set(key, at + WRITTEN_FOR_MS);
      deps.write([...due.values()]).catch((error: unknown) => {
        for (const key of due.keys()) written.delete(key);
        deps.failed(error);
      });
    },
    recent: () => deps.recent(HOST_ADDRESS_HELD_MS),
  };
}

/** What `createInstallationHosts` reads and writes in the database. */
export function writtenAddresses(
  db: Database,
  logger: Pick<StructuredLogger, "warn">,
): Pick<Parameters<typeof createInstallationHosts>[0], "reported" | "shared"> {
  return {
    reported: () => reportedComponentAddresses(db, COMPONENT_ADDRESS_TIMES),
    shared: sharedHostAddresses({
      write: (answered) => keepHostAddresses(db, answered),
      recent: (withinMs) => recentHostAddresses(db, withinMs),
      failed: (error) =>
        logger.warn(
          "What the installation's hosts answered was not written for the other API processes; it is tried again with the next answer",
          // The name alone: a failed query's message spells out its parameters.
          { error: error instanceof Error ? error.name : "error" },
        ),
    }),
  };
}
