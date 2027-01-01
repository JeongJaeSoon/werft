// Migrate runs this after the schema migration and before any role starts, to
// mark the installation as carried and name the old env variables still set:
// no role reads any of them. With --before-migrate, run before the migration,
// it only checks the installation may take this release's schema, and names
// the saved settings this release no longer has.
//
//   bun run apps/control-host/src/wiring/installation-config-carry.ts [--before-migrate]
import {
  type Database,
  markSnapshotCarry,
  type SnapshotCarryState,
  snapshotCarryBeforeMigrate,
} from "@werft-ai/db";
import {
  keepWorkspaceGcAge,
  mergeSessionArchiving,
  savedInstallationConfig,
} from "@werft-ai/db/retired-config";
import {
  createLogger,
  printError,
  startProcess,
} from "@werft-ai/observability";
import { withJobDatabase } from "../job-database.ts";
import { LOG_SERVICES } from "../role-start.ts";
import { removedSettingsIn } from "./installation-config.ts";
import { retiredSettingNote, retiredSettingsIn } from "./retired-settings.ts";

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
    return retiredSettingsIn(await savedInstallationConfig(db)).map(
      retiredSettingNote,
    );
  }
  await requireSnapshotCarry(() => markSnapshotCarry(db));
  await keepWorkspaceGcAge(db);
  await mergeSessionArchiving(db);
  return removedSettingsIn(env);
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
      for (const warning of warnings) printError(`note: ${warning}`);
    },
  );
}

if (import.meta.main) {
  startProcess({ service: LOG_SERVICES.cli });
  await main();
}
