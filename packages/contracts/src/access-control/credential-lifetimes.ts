import { z } from "zod";

import { receiptIdSchema } from "../shared/index.ts";

// How long a sign-in or an API key may live at most, for the whole
// installation and by kind. Null is no maximum: that kind behaves as it did
// before the setting existed.

export const CREDENTIAL_LIFETIME_MIN_DAYS = 1;
export const CREDENTIAL_LIFETIME_MAX_DAYS = 365;
/** What an installation has until an admin changes it. */
export const CREDENTIAL_LIFETIME_DEFAULT_DAYS = {
  web_session_max_days: 90,
  personal_key_max_days: 365,
  agent_key_max_days: 365,
  operator_key_max_days: 365,
  org_admin_key_max_days: 90,
} as const;
/** The expiry a key issued without one gets, when its kind's maximum allows. */
export const API_KEY_BLANK_EXPIRY_DAYS = 90;

const lifetimeDaysSchema = z
  .number()
  .int()
  .min(CREDENTIAL_LIFETIME_MIN_DAYS)
  .max(CREDENTIAL_LIFETIME_MAX_DAYS);

const credentialLifetimeFields = {
  /** Counted from the sign-in, whatever the session's sliding expiry says. */
  web_session_max_days: lifetimeDaysSchema.nullable(),
  personal_key_max_days: lifetimeDaysSchema.nullable(),
  agent_key_max_days: lifetimeDaysSchema.nullable(),
  /** Keys the key CLI issues outside any workspace. */
  operator_key_max_days: lifetimeDaysSchema.nullable(),
  /**
   * Never null: a key that calls the admin API on no person's behalf always
   * ends.
   */
  org_admin_key_max_days: lifetimeDaysSchema,
};

export const credentialLifetimesSchema = z
  .object(credentialLifetimeFields)
  .strict();

export const credentialLifetimesResponseSchema = z
  .object({ lifetimes: credentialLifetimesSchema })
  .strict();

/** The kinds named change; the rest stay as they are. */
export const updateCredentialLifetimesRequestSchema = z
  .object(credentialLifetimeFields)
  .partial()
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: "Name at least one lifetime to change",
  });

export const updateCredentialLifetimesResponseSchema = z
  .object({ lifetimes: credentialLifetimesSchema, receipt_id: receiptIdSchema })
  .strict();

export type CredentialLifetimes = z.infer<typeof credentialLifetimesSchema>;
export type CredentialLifetimesResponse = z.infer<
  typeof credentialLifetimesResponseSchema
>;
export type UpdateCredentialLifetimesRequest = z.infer<
  typeof updateCredentialLifetimesRequestSchema
>;
export type UpdateCredentialLifetimesResponse = z.infer<
  typeof updateCredentialLifetimesResponseSchema
>;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The expiry a key issued at `now` gets. With no maximum the expiry asked for
 * stands, a blank one included. Otherwise a blank one is filled with
 * API_KEY_BLANK_EXPIRY_DAYS, or the maximum when that is shorter, and one
 * past the maximum is refused: `beyondMaxDays` is that maximum.
 */
export function apiKeyExpiry(input: {
  requested: Date | null;
  maxDays: number | null;
  now: Date;
}): { expiresAt: Date | null } | { beyondMaxDays: number } {
  const { requested, maxDays, now } = input;
  if (maxDays === null) return { expiresAt: requested };
  if (requested === null) {
    const days = Math.min(API_KEY_BLANK_EXPIRY_DAYS, maxDays);
    return { expiresAt: new Date(now.getTime() + days * DAY_MS) };
  }
  return requested.getTime() > now.getTime() + maxDays * DAY_MS
    ? { beyondMaxDays: maxDays }
    : { expiresAt: requested };
}
