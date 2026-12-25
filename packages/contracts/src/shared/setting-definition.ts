import type { z } from "zod";

// One setting is one definition: what its value looks like, who changes it,
// when a change counts, the receipt it leaves and whether a settings file
// carries it. docs/architecture/settings.md says how to add one.

/** When a saved change counts: from what comes next, or at once. */
export const SETTING_APPLIES_VALUES = [
  "now",
  "next_call",
  "next_turn",
  "next_session",
  "next_run",
  "next_month",
] as const;
export type SettingApplies = (typeof SETTING_APPLIES_VALUES)[number];

/** Why a settings file does not carry a setting. */
export const SETTING_STAYS_VALUES = [
  // A key, a token, a sign-in, a private key.
  "secret",
  // It names this installation's address, or an app registered for it, or
  // hangs on the releases this installation ran and may go back to.
  "this_installation",
  // It names people, teams or agents another installation may not have.
  "people_agents",
  // What is going on now, not a setting: an emergency stop.
  "state",
  // It has files of its own beside the value.
  "has_files",
  // Read by nothing, or not usable now. `ticket` says where that is settled.
  "retired",
] as const;
export type SettingStays = (typeof SETTING_STAYS_VALUES)[number];

/** What a person still does after an import, before the entry is usable. */
export type SettingNeeds = "key" | "private_key" | "sign_in";

export type SettingMove =
  | { file: true; needs?: SettingNeeds }
  | {
      file: false;
      why: SettingStays | readonly SettingStays[];
      /** Required beside `retired`. */
      ticket?: string;
    };

type Common = {
  scope: "workspace" | "installation";
  /** The authorization action a change needs. */
  change: string;
  /** The one a person needs to see it in an export; `change` when left out. */
  read?: string;
  applies: SettingApplies;
  /** The receipt operation a change leaves; null while nothing changes it. */
  receipt: string | null;
  move: SettingMove;
};

/** Where a value is kept. A table of its own is named, with its columns. */
export type SettingStore =
  | "workspace_settings"
  | "installation_config"
  | { table: string; columns: readonly string[] };

export type SettingShape = Common & {
  schema: z.ZodType;
  default: unknown;
  store: SettingStore;
  /** The list whose entries the value names, and which ones it names. */
  refs?: { list: string; of: (value: never) => readonly string[] };
  /** What of the value a file carries, when some of it names people or agents. */
  inFile?: (value: never) => unknown;
  /**
   * Whether taking this value lets agents reach more outside with nothing
   * more for a person to do. An import says so on the setting's line.
   */
  widens?: (value: never) => boolean;
  /** The variable migrate carries in once, while nothing is saved. */
  env?: string;
  /** Such a variable that is carried no more, only named as ignored. */
  removedEnv?: string;
};

export type SettingListShape = Common & {
  table: string;
  /** What tells two entries apart, in the file and here. */
  identity: string;
};

export type SettingDefinition = SettingShape & { id: string; kind: "value" };
export type SettingListDefinition = SettingListShape & {
  id: string;
  kind: "list";
};
export type AnySettingDefinition = SettingDefinition | SettingListDefinition;

type Defined<K extends string, S, Kind extends string> = S & {
  id: K;
  kind: Kind;
};

function withIds(
  shapes: Record<string, object>,
  kind: "value" | "list",
): Record<string, object> {
  return Object.fromEntries(
    Object.entries(shapes).map(([id, shape]) => [id, { id, kind, ...shape }]),
  );
}

/** Settings of one value each, by id. */
export function defineSettings<const T extends Record<string, SettingShape>>(
  shapes: T,
): { [K in keyof T & string]: Defined<K, T[K], "value"> } {
  return withIds(shapes, "value") as never;
}

/** Settings kept as many entries, by id. */
export function defineSettingLists<
  const T extends Record<string, SettingListShape>,
>(shapes: T): { [K in keyof T & string]: Defined<K, T[K], "list"> } {
  return withIds(shapes, "list") as never;
}

/** The reasons a setting stays out of a file; none when it goes in. */
export function settingStaysOf(move: SettingMove): readonly SettingStays[] {
  if (move.file) return [];
  return typeof move.why === "string" ? [move.why] : move.why;
}
