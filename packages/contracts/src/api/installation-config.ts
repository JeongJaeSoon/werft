import { z } from "zod";
import { securityLevelSchema } from "../agents/isolation.ts";
import {
  dockerGateSchema,
  workerIsolationCheckSchema,
} from "../domain/isolation-check.ts";
import { timestampSchema } from "../shared/index.ts";
import { EXPECTED } from "../shared/setting-change.ts";
import { REMOVED_ENV_OF } from "../shared/setting-value-checked.ts";
import { INSTALLATION_CONFIG } from "./settings.ts";

export * from "./settings.ts";

/** The env variables a key was read from before the console held it. */
export const installationConfigRemovedEnvOf = (
  key: InstallationConfigKey,
): readonly string[] =>
  (REMOVED_ENV_OF as Partial<Record<InstallationConfigKey, readonly string[]>>)[
    key
  ] ?? [];

export type InstallationConfigKey = keyof typeof INSTALLATION_CONFIG;

export const INSTALLATION_CONFIG_KEYS = Object.keys(
  INSTALLATION_CONFIG,
) as InstallationConfigKey[];

export type InstallationConfigValues = {
  [K in InstallationConfigKey]: z.infer<
    (typeof INSTALLATION_CONFIG)[K]["schema"]
  >;
};

const entrySchema = <S extends z.ZodType>(schema: S) =>
  z
    .object({
      /** What applies now: the saved value, else the default. */
      value: schema,
      default: schema,
      /** False while nothing was saved or carried in. */
      saved: z.boolean(),
      /**
       * True while the old env value could not be carried in and nothing is
       * saved: what the key sets is refused until a value is saved.
       */
      blocked: z.boolean(),
    })
    .strict();

type EntryOf<S> = S extends z.ZodType
  ? ReturnType<typeof entrySchema<S>>
  : never;

const rule = <K extends InstallationConfigKey>(
  key: K,
): (typeof INSTALLATION_CONFIG)[K]["schema"] => INSTALLATION_CONFIG[key].schema;

const byKey = <V>(of: (key: InstallationConfigKey) => V) =>
  Object.fromEntries(INSTALLATION_CONFIG_KEYS.map((key) => [key, of(key)]));

/**
 * Whether archiving can run, as the API's object store settings say; the
 * archive job reads its own and may be switched off apart.
 */
export const sessionArchiveStatusSchema = z
  .object({
    available: z.boolean(),
    reason: z.enum(["object_store_disabled", "unversioned"]).nullable(),
  })
  .strict();

/**
 * How the audit export stands. "unavailable": this API has no object store,
 * so it cannot be turned on. "waiting": it is on, and the reconciler has not
 * said how it went for a while (`checked_at`; null when it never did).
 * "stopped": it is on and nothing goes out, or with "rows_failed" not all of
 * it, for `reason`, since `stopped_since`.
 */
export const auditExportStatusSchema = z
  .object({
    state: z.enum(["off", "unavailable", "waiting", "running", "stopped"]),
    reason: z
      .enum([
        "object_store_disabled",
        "key_missing",
        "key_differs",
        "object_store_failed",
        "rows_failed",
      ])
      .nullable(),
    stopped_since: timestampSchema.nullable(),
    checked_at: timestampSchema.nullable(),
    /** Rows of the installation not copied yet; null while it is off. */
    waiting_rows: z.number().int().min(0).nullable(),
    oldest_waiting_at: timestampSchema.nullable(),
    /** Some rows from before the start are still to be counted. */
    reading_earlier_rows: z.boolean(),
    last_uploaded_at: timestampSchema.nullable(),
    /**
     * Whether the bucket holds each object against deletion; null before the
     * first pass.
     */
    object_lock: z.boolean().nullable(),
  })
  .strict();

/** Every key's entry, as the settings source reads them. */
export const installationConfigEntriesSchema = z
  .object(
    byKey((key) => entrySchema(rule(key))) as unknown as {
      [K in InstallationConfigKey]: EntryOf<
        (typeof INSTALLATION_CONFIG)[K]["schema"]
      >;
    },
  )
  .strict();

/**
 * A saved budget time zone that does not cut months yet: until `applies_from`
 * the month under way keeps `previous`'s boundary.
 */
export const budgetTimeZoneChangeSchema = z
  .object({ previous: z.string(), applies_from: timestampSchema })
  .strict();

export const installationConfigSchema = installationConfigEntriesSchema
  .extend({
    session_archive: sessionArchiveStatusSchema,
    /** Absent from an API older than this field. */
    audit_export: auditExportStatusSchema.optional(),
    /**
     * Null when the saved budget time zone already cuts months. Absent from
     * an API older than this field.
     */
    budget_time_zone_change: budgetTimeZoneChangeSchema.nullable().optional(),
    /**
     * How many conversation runtimes are there: each one that asked for a turn
     * lately or holds one now. Absent from an API older than this field.
     */
    conversation_runtimes: z.number().int().min(0).optional(),
    /**
     * How many turns those runtimes run at once, all together, each working
     * its share out from its memory. Null when no runtime is there, or none of
     * them says; absent from an API older than this field.
     */
    conversation_turns_at_once: z.number().int().min(1).nullable().optional(),
    /** When a runtime that is there last asked; null when none is. */
    conversation_turns_reported_at: timestampSchema.nullable().optional(),
    /**
     * The package download hosts, as saved, that some workspace also allows
     * its agents to reach directly; saved before saving refused that.
     * Absent from an API older than this field.
     */
    packages_redirect_overlaps: z.array(z.string()).optional(),
    /**
     * Saved allowed addresses of any workspace, public or private, that the
     * console would refuse there now, each `host:port` once with why; the
     * rows stay. Absent from an API older than this field.
     */
    allowed_address_refusals: z
      .array(
        z
          .object({
            host: z.string(),
            reason: z.enum([
              "credential_route_host",
              "packages_redirect_host",
              "resolves_to_private",
            ]),
          })
          .strict(),
      )
      .optional(),
    /**
     * The level the installation's deployment setting starts no worker below;
     * read only. Absent from an API older than this field.
     */
    lowest_isolation_level: securityLevelSchema.optional(),
    /**
     * What the check of a worker Pod last found; read only. Absent where the
     * installation runs no such check, and from an API older than this field.
     */
    worker_isolation_check: workerIsolationCheckSchema.optional(),
    /**
     * Whether this cluster was shown to keep a session with Docker apart;
     * read only. Absent where Docker is off, and from an API older than this
     * field.
     */
    docker_gate: dockerGateSchema.optional(),
  })
  .strict();

/** Only the keys to change; one transaction for all of them. */
export const updateInstallationConfigRequestSchema = z
  .object(
    byKey((key) => rule(key).optional()) as {
      [K in InstallationConfigKey]: z.ZodOptional<
        (typeof INSTALLATION_CONFIG)[K]["schema"]
      >;
    },
  )
  .extend({
    expected_packages_redirect_hosts: rule("packages_redirect_hosts")
      .optional()
      .meta({
        description: `Sent with \`packages_redirect_hosts\`. ${EXPECTED}`,
      }),
    expected_session_archiving: rule("session_archiving")
      .optional()
      .meta({
        description: `Sent with \`session_archiving\`. ${EXPECTED}`,
      }),
  })
  .strict();

export const updateInstallationConfigResponseSchema = installationConfigSchema
  .extend({
    /** Only when a saved value changed. */
    receipt_id: z.uuid().optional(),
  })
  .strict();

export type InstallationConfigEntries = z.infer<
  typeof installationConfigEntriesSchema
>;
export type SessionArchiveStatus = z.infer<typeof sessionArchiveStatusSchema>;
export type AuditExportStatus = z.infer<typeof auditExportStatusSchema>;
export type BudgetTimeZoneChange = z.infer<typeof budgetTimeZoneChangeSchema>;
export type InstallationConfig = z.infer<typeof installationConfigSchema>;
export type UpdateInstallationConfigRequest = z.infer<
  typeof updateInstallationConfigRequestSchema
>;
export type UpdateInstallationConfigResponse = z.infer<
  typeof updateInstallationConfigResponseSchema
>;
