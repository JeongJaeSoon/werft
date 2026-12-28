import type { SettingsPlanLeave } from "@werft-ai/contracts";
import {
  type RoleAction,
  roleHolds,
  type SettingListSection,
  type SettingSection,
  type SettingsNow,
  type SettingsTransferStore,
  type SettingValueSection,
  type StoredSettingEntry,
  type TeamActor,
} from "@werft-ai/platform";
import {
  holdWorkspaceSettings,
  lockedRole,
  readRole,
} from "../access-control/index.ts";
import { lockCatalogWrites } from "../github/index.ts";
import type { Database } from "../queries.ts";
import { lockInstallationConfig } from "../sessions/index.ts";

const isList = (
  section: SettingSection<Database>,
): section is SettingListSection<Database> => "list" in section;
const isValues = (
  section: SettingSection<Database>,
): section is SettingValueSection<Database> => "values" in section;

/**
 * Moves every setting `sections` covers in one transaction. It touches no
 * table of its own: each section reads and writes its owner's.
 */
export function createPostgresSettingsTransferStore(
  db: Database,
  sections: readonly SettingSection<Database>[],
): SettingsTransferStore {
  const lists = sections.filter(isList);
  const valueSections = sections.filter(isValues);

  const chosen = (
    section: SettingValueSection<Database>,
    values: ReadonlyMap<string, unknown>,
  ) => new Map([...values].filter(([id]) => section.values.includes(id)));

  // One query after another: a transaction has one connection.
  async function readIn(
    tx: Database,
    { workspaceId }: TeamActor,
    candidates: ReadonlyMap<string, unknown>,
    holds: SettingsNow["holds"],
  ): Promise<SettingsNow> {
    const entries = new Map<string, readonly StoredSettingEntry[]>();
    for (const section of lists) {
      entries.set(section.list, await section.read(tx, workspaceId));
    }
    const values = new Map<string, unknown>();
    const refused = new Map<string, SettingsPlanLeave["reason"]>();
    for (const section of valueSections) {
      for (const [id, value] of await section.read(tx, workspaceId)) {
        values.set(id, value);
      }
      const asked = chosen(section, candidates);
      if (asked.size === 0) continue;
      for (const [id, reason] of (await section.refused?.(tx, asked)) ?? []) {
        refused.set(id, reason);
      }
    }
    return { lists: entries, values, refused, holds };
  }

  return {
    read(actor, candidates) {
      return db.transaction(
        async (tx) => {
          const held = await readRole(tx, actor.workspaceId, actor.userId);
          return readIn(tx, actor, candidates, holding(held));
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    },

    apply(actor, candidates, decide) {
      return db.transaction(async (tx) => {
        await lockCatalogWrites(tx);
        // Before the workspace's row: an allowed address being added holds
        // this lock and waits on that row.
        await lockInstallationConfig(tx);
        const { workspaceId, userId } = actor;
        // Before the workspace's row, as every other settings writer does.
        const role = await lockedRole(tx, workspaceId, userId);
        const primaryOwner = await holdWorkspaceSettings(
          tx,
          workspaceId,
          userId,
        );
        const holds = holding({ role, primaryOwner });
        for (const section of lists) await section.hold?.(tx, workspaceId);
        const writes = decide(await readIn(tx, actor, candidates, holds));
        const receiptIds: string[] = [];
        for (const section of lists) {
          const adds = writes.lists.get(section.list) ?? [];
          if (adds.length === 0) continue;
          receiptIds.push(...(await section.write(tx, actor, adds)));
        }
        // After the lists: a setting may name an entry they added.
        for (const section of valueSections) {
          const values = chosen(section, writes.values);
          if (values.size === 0) continue;
          receiptIds.push(...(await section.write(tx, actor, values)));
        }
        return receiptIds;
      });
    },
  };
}

const holding =
  (held: {
    role: string | null;
    primaryOwner: boolean;
  }): SettingsNow["holds"] =>
  (action) =>
    roleHolds(held.role, action as RoleAction, held.primaryOwner);
