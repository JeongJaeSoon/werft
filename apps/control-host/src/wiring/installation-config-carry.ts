// Migrate runs this after the schema migration and before any role starts,
// so every role reads the same installation settings: none of them reads the
// old env variables.
//
//   bun run apps/control-host/src/wiring/installation-config-carry.ts
import {
  carrySnapshotModelRates,
  createPostgresEgressDestinationStore,
  createPostgresInstallationConfigStore,
  type ModelRatesCarry,
} from "@werft-ai/db";
import {
  createLogger,
  setLogIdentity,
  traceCollectorEndpoint,
} from "@werft-ai/observability";
import { egressHostOf } from "@werft-ai/platform";
import { parseEgressAllowlist } from "../api/egress/egress-allowlist.ts";
import { withJobDatabase } from "../job-database.ts";
import { LOG_SERVICES } from "../role-start.ts";
import { carryInstallationConfig } from "./installation-config.ts";

type EgressAllowlistCarrier = Pick<
  ReturnType<typeof createPostgresEgressDestinationStore>,
  "carryEnvAllowlist"
>;

/**
 * EGRESS_ALLOWLIST into every workspace's allowed addresses, once: the
 * egress proxy still reads the variable in this release, so what was open
 * stays open and nothing more opens. An entry that is no exact host:port
 * (a wildcard, a path) is left out and named by its place in the list, and
 * so is the trace collector's host, which the console refuses as an allowed
 * address. The warnings never carry a host or the value.
 */
export async function carryEgressAllowlist(
  env: Record<string, string | undefined>,
  store: EgressAllowlistCarrier,
): Promise<string[]> {
  const items = (env.EGRESS_ALLOWLIST ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
  if (items.length === 0) return [];
  const endpoint = traceCollectorEndpoint(env);
  const collector =
    endpoint === undefined ? null : egressHostOf(new URL(endpoint).hostname);
  const entries: { host: string; port: number }[] = [];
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
      entries.push({ host, port: entry.port });
    }
  });
  const warnings =
    skipped.length === 0
      ? []
      : [
          `EGRESS_ALLOWLIST entries ${skipped.join(", ")} are no exact host:port and were not carried into the allowed addresses; add what they should open in the console before the release that stops reading it`,
        ];
  if (collectors.length > 0) {
    warnings.push(
      `EGRESS_ALLOWLIST entries ${collectors.join(", ")} name the trace collector's host and were not carried into the allowed addresses: agents send spans through the installation, never to the collector directly`,
    );
  }
  if (entries.length === 0) return warnings;
  const carry = await store.carryEnvAllowlist(entries);
  if (carry.outcome === "carried") {
    warnings.push(
      `EGRESS_ALLOWLIST was carried into the allowed addresses of ${carry.workspaces} workspaces (${carry.added} added); the egress proxy still reads it in this release, remove it before the next`,
    );
  } else if (carry.outcome === "already_carried") {
    warnings.push(
      "EGRESS_ALLOWLIST was carried into the allowed addresses before and is not carried again; the egress proxy still reads it in this release, remove it before the next",
    );
  } else {
    warnings.push(
      "EGRESS_ALLOWLIST is carried into the allowed addresses by the first migrate after a workspace exists; until the next release the egress proxy reads it",
    );
  }
  return warnings;
}

/**
 * The LiteLLM snapshot's rates into the operator's own, once, before the
 * release that drops the snapshot. An older role still prices a carried
 * model from the snapshot, at the same rates, so this runs before every
 * role is upgraded. The note names counts only.
 */
export async function carrySnapshotRates(
  carry: () => Promise<ModelRatesCarry>,
): Promise<string[]> {
  const result = await carry();
  if (result.outcome === "already_carried") return [];
  const notes = [
    `The LiteLLM snapshot's rates were carried into the operator's rates of ${result.models} models on ${result.connections} connections; the next release no longer has the snapshot`,
  ];
  if (result.notCarried > 0) {
    notes.push(
      `${result.notCarried} models the LiteLLM snapshot prices by prompt length were not carried; set their rates in the console before the next release, or their calls are refused on a public endpoint and cost nothing inside the operator's network`,
    );
  }
  if (result.unlinked > 0) {
    notes.push(
      `${result.unlinked} calls the LiteLLM snapshot priced name no connection or no model asked for, and were not read for names to carry`,
    );
  }
  return notes;
}

async function main(): Promise<void> {
  const databaseUrl = Bun.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  await withJobDatabase(
    "installation-config-carry",
    databaseUrl,
    createLogger(),
    async ({ db }) => {
      const { warnings } = await carryInstallationConfig(
        process.env,
        createPostgresInstallationConfigStore(db),
      );
      warnings.push(
        ...(await carryEgressAllowlist(
          process.env,
          createPostgresEgressDestinationStore(db),
        )),
      );
      warnings.push(
        ...(await carrySnapshotRates(() => carrySnapshotModelRates(db))),
      );
      for (const warning of warnings)
        process.stderr.write(`note: ${warning}\n`);
    },
  );
}

if (import.meta.main) {
  setLogIdentity({ service: LOG_SERVICES.cli });
  await main();
}
