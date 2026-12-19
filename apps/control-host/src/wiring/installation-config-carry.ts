// Migrate runs this after the schema migration and before any role starts,
// so every role reads the same installation settings: none of them reads the
// old env variables. With --before-migrate, run before the schema migration,
// it only checks the installation may take this release's schema.
//
//   bun run apps/control-host/src/wiring/installation-config-carry.ts [--before-migrate]
import {
  createPostgresEgressDestinationStore,
  createPostgresInstallationConfigStore,
  type Database,
  markSnapshotCarry,
  type SnapshotCarryState,
  snapshotCarryBeforeMigrate,
} from "@werft-ai/db";
import {
  createLogger,
  setLogIdentity,
  traceCollectorEndpoint,
} from "@werft-ai/observability";
import { egressHostOf } from "@werft-ai/platform";
import {
  consoleCarryJudge,
  parseEgressAllowlist,
} from "../api/egress/egress-allowlist.ts";
import { freshLookup } from "../api/installation/installation-hosts.ts";
import { runReported, withJobDatabase } from "../job-database.ts";
import { LOG_SERVICES } from "../role-start.ts";
import { carryInstallationConfig } from "./installation-config.ts";

type EgressAllowlistCarrier = Pick<
  ReturnType<typeof createPostgresEgressDestinationStore>,
  "carryEnvAllowlist"
>;

/**
 * EGRESS_ALLOWLIST into every workspace's allowed addresses, once: the
 * egress proxy reads the variable no more, so what was open stays open
 * through the rows and nothing more opens. An entry that is no exact host:port
 * (a wildcard, a path) is left out and named by its place in the list, and
 * so is the trace collector's host, which the console refuses as an allowed
 * address, and, in each workspace, one the console refuses there: a host a
 * credential is carried to, or a package download host. The warnings never
 * carry a host or the value.
 */
export async function carryEgressAllowlist(
  env: Record<string, string | undefined>,
  store: EgressAllowlistCarrier,
  rules: {
    objectStoreUrl: string | null;
    resolve: (host: string) => Promise<string[]>;
  },
): Promise<string[]> {
  const items = (env.EGRESS_ALLOWLIST ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
  if (items.length === 0) return [];
  const endpoint = traceCollectorEndpoint(env);
  const collector =
    endpoint === undefined ? null : egressHostOf(new URL(endpoint).hostname);
  const entries: { at: number; host: string; port: number }[] = [];
  const skipped: number[] = [];
  const collectors: number[] = [];
  items.forEach((item, at) => {
    const [entry] = parseEgressAllowlist(item);
    const host = entry === undefined ? null : egressHostOf(entry.host);
    if (entry === undefined || host === null) {
      skipped.push(at + 1);
    } else if (host === collector) {
      collectors.push(at + 1);
    } else if (
      !entries.some((one) => one.host === host && one.port === entry.port)
    ) {
      entries.push({ at: at + 1, host, port: entry.port });
    }
  });
  const warnings =
    skipped.length === 0
      ? []
      : [
          `EGRESS_ALLOWLIST entries ${skipped.join(", ")} are no exact host:port and were not carried into the allowed addresses; the egress proxy no longer reads it, so add what they should open in the console`,
        ];
  if (collectors.length > 0) {
    warnings.push(
      `EGRESS_ALLOWLIST entries ${collectors.join(", ")} name the trace collector's host and were not carried into the allowed addresses: agents send spans through the installation, never to the collector directly`,
    );
  }
  if (entries.length === 0) return warnings;
  const carry = await store.carryEnvAllowlist(
    entries.map(({ host, port }) => ({ host, port })),
    "public",
    consoleCarryJudge({ ...rules, collectorHost: collector }),
  );
  const refused = new Map<string, number[]>();
  for (const { entry, reason } of carry.outcome === "carried"
    ? (carry.refused ?? [])
    : []) {
    const at = entries[entry]?.at;
    if (at !== undefined)
      refused.set(reason, [...(refused.get(reason) ?? []), at]);
  }
  for (const [reason, ats] of refused) {
    warnings.push(
      `EGRESS_ALLOWLIST entries ${ats.sort((x, y) => x - y).join(", ")} were not carried into the allowed addresses of the workspaces whose console refuses them (${reason})`,
    );
  }
  if (carry.outcome === "carried") {
    warnings.push(
      `EGRESS_ALLOWLIST was carried into the allowed addresses of ${carry.workspaces} workspaces (${carry.added} added) and is no longer read; remove it`,
    );
  } else if (carry.outcome === "already_carried") {
    warnings.push(
      "EGRESS_ALLOWLIST was carried into the allowed addresses before, is not carried again and is no longer read; remove it",
    );
  } else {
    warnings.push(
      "EGRESS_ALLOWLIST is no longer read; the first migrate after a workspace exists carries it into the allowed addresses",
    );
  }
  return warnings;
}

/**
 * The carry above as migrate runs it: over the database's store, names
 * resolved afresh. Migrate is given no object store setting, so that host is
 * not judged here: the API, which has it, warns of a saved address naming it
 * and tells the proxy to forward nothing there.
 */
export function carryEgressAllowlistOnMigrate(
  db: Database,
  env: Record<string, string | undefined>,
): Promise<string[]> {
  return carryEgressAllowlist(env, createPostgresEgressDestinationStore(db), {
    objectStoreUrl: null,
    resolve: async (host) =>
      (await freshLookup(host)).map((answer) => answer.address),
  });
}

/**
 * Stops migrate on an installation that skipped v0.6.15, whose migrate
 * carried the LiteLLM snapshot's rates into the operator's own: this
 * release has no snapshot, so those models would cost nothing inside the
 * operator's network. Run before the schema migration too, so v0.6.15 can
 * still be applied over the schema it knows.
 */
export async function requireSnapshotCarry(
  state: () => Promise<SnapshotCarryState>,
): Promise<void> {
  if ((await state()) === "skipped") {
    throw new Error(
      "Upgrade to v0.6.15 first: its migrate carries the LiteLLM snapshot's rates into the operator's rates, and this release has no snapshot, so the models it priced would cost nothing inside the operator's network. Apply v0.6.15, then this release",
    );
  }
}

/**
 * This step of migrate, giving the warnings it notes. Before the schema
 * migration it only checks, and touches no table this release's schema may
 * change.
 */
export async function migrateStep(
  db: Database,
  env: Record<string, string | undefined>,
  beforeMigrate: boolean,
): Promise<string[]> {
  if (beforeMigrate) {
    await requireSnapshotCarry(() => snapshotCarryBeforeMigrate(db));
    return [];
  }
  const { warnings } = await carryInstallationConfig(
    env,
    createPostgresInstallationConfigStore(db),
  );
  warnings.push(...(await carryEgressAllowlistOnMigrate(db, env)));
  await requireSnapshotCarry(() => markSnapshotCarry(db));
  return warnings;
}

async function main(): Promise<void> {
  const databaseUrl = Bun.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  await withJobDatabase(
    "installation-config-carry",
    databaseUrl,
    createLogger(),
    async ({ db }) => {
      const warnings = await migrateStep(
        db,
        process.env,
        process.argv.includes("--before-migrate"),
      );
      for (const warning of warnings)
        process.stderr.write(`note: ${warning}\n`);
    },
  );
}

if (import.meta.main) {
  setLogIdentity({ service: LOG_SERVICES.cli });
  await runReported(main);
}
