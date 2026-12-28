import { z } from "zod";

// What an import of a settings file says it would do. No shape here has a
// field a secret value fits in.

/** An import past this is refused; a real file is a few dozen KiB. */
export const SETTINGS_IMPORT_BODY_MAX_BYTES = 1024 * 1024;

export const SETTINGS_TRANSFER_KIND_VALUES = [
  "connection",
  "repository",
  "mcp_server",
  "api_connection",
  "egress",
  "masking_rule",
  "setting",
] as const;
export type SettingsTransferKind =
  (typeof SETTINGS_TRANSFER_KIND_VALUES)[number];

export const SETTINGS_LEFT_OUT_VALUES = [
  /** What is here differs, in `fields`. */
  "different",
  /** The repository is here under another id. */
  "same_repository",
  /** It names an entry neither here nor added. */
  "missing_ref",
  /** The caller may not change it. */
  "not_allowed",
  /** An allowed address on the internal network is added by hand. */
  "private_address",
  "bad_address",
  /** A name the platform keeps for itself, or a tool reads its settings from. */
  "bad_name",
  /** A masking rule the filter cannot use, alone or beside the others. */
  "bad_rule",
  /** The audit export, on an API without an object store. */
  "object_store_disabled",
  /** A time zone this installation's database does not know. */
  "unknown_time_zone",
  /** No setting this version moves. */
  "unknown",
] as const;

export const SETTINGS_NOTE_VALUES = [
  "private_address",
  /** Agents may call every tool of the server. */
  "all_tools",
  /** Agents may call the tools in `value.allowed_tools`, whatever they do. */
  "more_tools",
  "widens_access",
  "zero_cost",
] as const;

export const SETTINGS_NEED_VALUES = [
  "key",
  "private_key",
  "sign_in",
  "check",
  /** The part of an MCP server's address after `?`, which no file carries. */
  "address",
] as const;
export type SettingsNeed = (typeof SETTINGS_NEED_VALUES)[number];

/**
 * A second address an entry's calls go to: the GitHub API a repository's App
 * signs in at, when the repository's own address does not say it.
 */
const apiAddress = z.strictObject({
  address: z.string(),
  network: z.enum(["public", "private"]),
});

const line = {
  kind: z.enum(SETTINGS_TRANSFER_KIND_VALUES),
  /** The entry's id or name; a setting's definition id. */
  id: z.string().min(1),
  /** Where it points, without what a URL could hide a secret in. */
  address: z.string().nullable(),
  api_address: apiAddress.optional(),
  /** A setting's value in the file, or what an entry lets through. */
  value: z.unknown().optional(),
  /** A setting's value here now. */
  now: z.unknown().optional(),
};

export const settingsPlanSchema = z.strictObject({
  /**
   * Of the file and of what is here now. An apply names it, and is refused
   * once either changed.
   */
  digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  add: z.array(
    z.strictObject({
      ...line,
      /** What a person does before it is usable; null for nothing. */
      need: z.enum(SETTINGS_NEED_VALUES).nullable(),
      /** The last four of the value where the file came from. */
      last4: z.string().optional(),
      notes: z.array(z.enum(SETTINGS_NOTE_VALUES)),
    }),
  ),
  keep: z.array(
    z.strictObject({
      ...line,
      /** The same entry, turned off or removed here: it stays so. */
      inactive: z.boolean(),
    }),
  ),
  leave: z.array(
    z.strictObject({
      ...line,
      reason: z.enum(SETTINGS_LEFT_OUT_VALUES),
      fields: z.array(z.string()),
      /** Only the primary owner may change it. */
      primary_owner: z.boolean(),
    }),
  ),
});
export type SettingsPlan = z.infer<typeof settingsPlanSchema>;
export type SettingsPlanAdd = SettingsPlan["add"][number];
export type SettingsPlanKeep = SettingsPlan["keep"][number];
export type SettingsPlanLeave = SettingsPlan["leave"][number];

/** Entries that wait for a person, worked out from what is here now. */
export const settingsTodoSchema = z.strictObject({
  items: z.array(
    z.strictObject({
      kind: z.enum(SETTINGS_TRANSFER_KIND_VALUES),
      id: z.string().min(1),
      address: z.string().nullable(),
      api_address: apiAddress.optional(),
      need: z.enum(SETTINGS_NEED_VALUES),
    }),
  ),
});
export type SettingsTodo = z.infer<typeof settingsTodoSchema>;
export type SettingsTodoItem = SettingsTodo["items"][number];
