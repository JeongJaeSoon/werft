import type { SettingsEntries } from "@werft-ai/platform";
import { repositoriesSection } from "../github/setting-section.ts";
import type { Database } from "../queries.ts";
import { secretOwnerWorkspace } from "../sessions/installation-settings.ts";
import { storedLast4 } from "../sessions/sealed-last4.ts";
import { connectionsSection } from "../sessions/setting-section.ts";

/** The model connections and repositories in use, as an export reads them. */
export async function exportedEntries(db: Database): Promise<{
  entries: SettingsEntries;
  last4: ReadonlyMap<string, string>;
}> {
  const entries: SettingsEntries = {
    connections: {},
    connection_models: {},
    repositories: {},
  };
  for (const { id, entry, active } of await connectionsSection.read(db, "")) {
    if (!active) continue;
    const one = entry as {
      entry: SettingsEntries["connections"][string];
      models?: { models: string[] };
      modelBilling?: Record<string, "per_token" | "none">;
      modelRates?: NonNullable<
        SettingsEntries["connection_model_rates"]
      >[string];
    };
    entries.connections[id] = one.entry;
    if (one.models)
      entries.connection_models = {
        ...entries.connection_models,
        [id]: one.models,
      };
    if (one.modelBilling) {
      entries.connection_model_billing = {
        ...entries.connection_model_billing,
        [id]: one.modelBilling,
      };
    }
    if (one.modelRates) {
      entries.connection_model_rates = {
        ...entries.connection_model_rates,
        [id]: one.modelRates,
      };
    }
  }
  for (const { id, entry, active } of await repositoriesSection.read(db, "")) {
    if (active) {
      entries.repositories[id] =
        entry as SettingsEntries["repositories"][string];
    }
  }
  return {
    entries,
    last4: await storedLast4(db, await secretOwnerWorkspace(db)),
  };
}
