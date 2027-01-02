import { z } from "zod";

/**
 * Why the installation's own addresses cannot be told, as far as the API saw:
 * the database function that reads the database server's addresses is
 * refused or its answer unreadable, a component name does not resolve, the
 * list passes its limit, an egress proxy does not say its addresses (an
 * image from before), or a component answers with an address no process
 * reported.
 */
export const INSTALLATION_HOSTS_PENDING_CAUSES = [
  "database_function_refused",
  "database_addresses_unreadable",
  "component_unresolved",
  "too_many_hosts",
  "egress_proxy_silent",
  "address_unreported",
] as const;
export type InstallationHostsPendingCause =
  (typeof INSTALLATION_HOSTS_PENDING_CAUSES)[number];

/** Why the outside key service did not open or wrap the key of a stored value. */
export const KEY_SERVICE_REASONS = [
  "no_answer",
  "no_credentials",
  "key_disabled",
  "key_missing",
  "no_permission",
  "refused",
] as const;
export type KeyServiceReason = (typeof KEY_SERVICE_REASONS)[number];

/** What the console tells owners about the installation itself. */
export const installationStatusSchema = z.object({
  /** INSTALLATION_PROFILE: `test` trades production guarantees for a trial. */
  profile: z.enum(["production", "test"]),
  /**
   * EXECUTION_WORKSPACE_QUOTA=off: worker workspaces have no kernel quota and
   * only the workers' measurement holds them.
   */
  no_disk_quota: z.boolean(),
  /**
   * Whether the installation's own addresses can be told now. While they
   * cannot, no public model call, model list read or workspace server
   * request goes out (503 `installation_hosts_pending`), so a model failure
   * is this and not the provider; `cause` says what to fix, null when no
   * cause was told. Absent from an API that does not watch them.
   */
  installation_hosts: z
    .discriminatedUnion("state", [
      z.object({ state: z.literal("known") }),
      z.object({
        state: z.literal("pending"),
        reason_code: z.literal("installation_hosts_pending"),
        cause: z.enum(INSTALLATION_HOSTS_PENDING_CAUSES).nullable(),
        /** When the list was first not told, ISO 8601. */
        since: z.string(),
      }),
    ])
    .optional(),
  /**
   * What keeps stored credentials from being opened or kept now, in an
   * installation whose key is an outside key service's. Absent while nothing
   * does, and from an API that does not say.
   */
  key_service_trouble: z
    .object({
      reason: z.enum(KEY_SERVICE_REASONS),
      /** When it was first seen, ISO 8601. */
      since: z.string(),
    })
    .optional(),
  /**
   * How much is left of the disk the sessions' workspaces are on. `unmeasured`
   * says nothing of how much that is: `cluster` is a Kubernetes installation,
   * whose storage Werft does not measure, and `unreadable` a measurement that
   * failed. Absent from an API that does not say.
   */
  workspace_disk: z
    .discriminatedUnion("state", [
      z.object({
        state: z.enum(["enough", "low"]),
        free_bytes: z.number(),
        total_bytes: z.number(),
        /** `low` is less left than this. */
        low_below_bytes: z.number(),
      }),
      z.object({
        state: z.literal("unmeasured"),
        reason: z.enum(["cluster", "unreadable"]),
      }),
    ])
    .optional(),
});
export type InstallationStatus = z.infer<typeof installationStatusSchema>;
