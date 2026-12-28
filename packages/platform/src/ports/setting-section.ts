import type { SettingsNeed, SettingsPlanLeave } from "@werft-ai/contracts";
import { SessionServiceError } from "../access-control/index.ts";
import type { TeamActor } from "../access-control/ports/team-store.ts";

// What the owner of a setting fills in for a settings file to move it. Each
// runs inside the import's one transaction and writes only its own tables;
// `settings` puts the sections together and knows none of their owners.

/** An entry of a setting list as it stands here. */
export type StoredSettingEntry = {
  /** What tells it apart: its id, or its name. */
  id: string;
  /** The parts a file carries; null when only its secret value is left. */
  entry: unknown;
  /** False for one turned off or removed, whose id stays taken. */
  active: boolean;
  /** What a person does before it is usable; null for nothing. */
  need: SettingsNeed | null;
  /** The last four of its secret value, where the console shows them too. */
  last4?: string;
};

export type SettingEntryAdd = {
  id: string;
  entry: unknown;
  /** What its address resolved to, where the owner keeps that. */
  network?: "public" | "private";
};

export interface SettingListSection<Tx> {
  /** The definition's id. */
  list: string;
  /**
   * Holds the list to the end of an import, before it is read there. For one
   * whose new entries were judged beside those here.
   */
  hold?(tx: Tx, workspaceId: string): Promise<void>;
  read(tx: Tx, workspaceId: string): Promise<StoredSettingEntry[]>;
  /** The receipts it left. Throws when one cannot be added. */
  write(
    tx: Tx,
    actor: TeamActor,
    adds: readonly SettingEntryAdd[],
  ): Promise<string[]>;
}

export type SettingRefusals = ReadonlyMap<string, SettingsPlanLeave["reason"]>;

export interface SettingValueSection<Tx> {
  /** The definitions' ids. */
  values: readonly string[];
  /** The saved values as stored; a setting nothing saved is left out. */
  read(tx: Tx, workspaceId: string): Promise<ReadonlyMap<string, unknown>>;
  /** Which of these new values cannot be saved here, by id, and why. */
  refused?(
    tx: Tx,
    values: ReadonlyMap<string, unknown>,
  ): Promise<SettingRefusals>;
  write(
    tx: Tx,
    actor: TeamActor,
    values: ReadonlyMap<string, unknown>,
  ): Promise<string[]>;
}

export type SettingSection<Tx> =
  | SettingListSection<Tx>
  | SettingValueSection<Tx>;

const STALE = "settings_stale";

/** A write met what another change left since the read: the import is off. */
export const settingsStale = () =>
  new SessionServiceError(
    "REVISION_CONFLICT",
    "The settings changed while they were being written; nothing was imported",
    undefined,
    { reason_code: STALE },
  );

export const isSettingsStale = (error: unknown) =>
  error instanceof SessionServiceError &&
  (error.details as { reason_code?: string } | null)?.reason_code === STALE;
