// Migrate runs this after the schema migration and before any role starts,
// so every role reads the same installation settings: none of them reads the
// old env variables. With --before-migrate, run before the schema migration,
// it only checks the installation may take this release's schema.
//
//   bun run apps/control-host/src/wiring/installation-config-carry.ts [--before-migrate]
import {
  createPostgresInstallationConfigStore,
  type Database,
  markSnapshotCarry,
  type SnapshotCarryState,
  snapshotCarryBeforeMigrate,
} from "@werft-ai/db";
import { createLogger, setLogIdentity } from "@werft-ai/observability";
import { runReported, withJobDatabase } from "../job-database.ts";
import { LOG_SERVICES } from "../role-start.ts";
import { carryInstallationConfig } from "./installation-config.ts";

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
