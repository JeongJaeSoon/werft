// Migrate runs this after the schema migration and before any role starts,
// so every role reads the same installation settings: none of them reads the
// old env variables.
//
//   bun run apps/control-host/src/wiring/installation-config-carry.ts
import {
  carrySnapshotModelRates,
  createPostgresInstallationConfigStore,
  type ModelRatesCarry,
} from "@werft-ai/db";
import { createLogger, setLogIdentity } from "@werft-ai/observability";
import { runReported, withJobDatabase } from "../job-database.ts";
import { LOG_SERVICES } from "../role-start.ts";
import { carryInstallationConfig } from "./installation-config.ts";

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
        ...(await carrySnapshotRates(() => carrySnapshotModelRates(db))),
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
