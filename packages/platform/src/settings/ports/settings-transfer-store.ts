import type { TeamActor } from "../../access-control/ports/team-store.ts";
import type {
  SettingEntryAdd,
  SettingRefusals,
  StoredSettingEntry,
} from "../../ports/setting-section.ts";

/** Every movable setting as it stands, read in one snapshot. */
export type SettingsNow = {
  /** By the list's definition id. */
  lists: ReadonlyMap<string, readonly StoredSettingEntry[]>;
  /** By definition id; a setting nothing saved is absent. */
  values: ReadonlyMap<string, unknown>;
  /** Which of `candidates` cannot be saved here, by id, and why. */
  refused: SettingRefusals;
  /** Whether the person still holds the action. */
  holds: (action: string) => boolean;
};

export type SettingsWrites = {
  lists: ReadonlyMap<string, readonly SettingEntryAdd[]>;
  values: ReadonlyMap<string, unknown>;
};

export interface SettingsTransferStore {
  /** `candidates`: the file's values, for `refused`. */
  read(
    actor: TeamActor,
    candidates: ReadonlyMap<string, unknown>,
  ): Promise<SettingsNow>;
  /**
   * One transaction under every settings writer's locks: reads as `read`
   * does, asks `decide` and writes all of what it answers. A throw, of
   * `decide` or of a write, leaves nothing written.
   */
  apply(
    actor: TeamActor,
    candidates: ReadonlyMap<string, unknown>,
    decide: (now: SettingsNow) => SettingsWrites,
  ): Promise<string[]>;
}
