import { z } from "zod";

import { workspaceRoleSchema } from "./authorization.ts";

// Who someone is, how they prove it and how they are invited. A module of its
// own, so a form that only asks for these does not carry the settings.

export const emailSchema = z.email().max(254);
/** Where the address is of an account whose own went to a newer one. */
export const FORMER_EMAIL_DOMAIN = "former.invalid";
/** Whether it is such an address, which nobody has and nobody can be given. */
export const isFormerEmail = (email: string): boolean =>
  email.trim().toLowerCase().endsWith(`@${FORMER_EMAIL_DOMAIN}`);
/** An address an account is to be made or opened with. */
export const newEmailSchema = emailSchema.refine(
  (email) => !isFormerEmail(email),
  `must not be at ${FORMER_EMAIL_DOMAIN}`,
);
/** Emails are compared lower-cased; store what this returns. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export const DISPLAY_NAME_MAX = 64;
/** What a stored name reads as; a name written before the trim rule stays readable. */
export const displayNameSchema = z.string().min(1).max(DISPLAY_NAME_MAX);
const NAME_BREAKS = /[\p{Cc}\p{Zl}\p{Zp}]+/gu;
// The two joiners stay: emoji and several scripts are written with them.
const NAME_HIDDEN = /(?![\u200C\u200D])[\p{Cf}\p{Cs}]/gu;
const NAME_VISIBLE = /[^\p{Default_Ignorable_Code_Point}\p{White_Space}]/u;
/**
 * Whether a name reads as it is stored: no control character, line break or
 * character that reorders or hides text, so it cannot pass for another name
 * or add a line of its own where it is shown.
 */
export const isPlainDisplayName = (name: string): boolean =>
  name.search(NAME_BREAKS) < 0 &&
  name.search(NAME_HIDDEN) < 0 &&
  NAME_VISIBLE.test(name);
/**
 * A name a client sends: the ends trimmed, then refused unless
 * `isPlainDisplayName` holds.
 */
export const displayNameInputSchema = z
  .string()
  .trim()
  .min(1)
  .max(DISPLAY_NAME_MAX)
  .refine(isPlainDisplayName, "must be visible text on one line");
/**
 * A name derived from a provider's claim or an email address, made to fit
 * what `displayNameInputSchema` takes: hidden characters dropped, line breaks
 * and control characters turned into spaces, trimmed, and cut to
 * `DISPLAY_NAME_MAX` without splitting a surrogate pair. Empty when nothing
 * visible is left.
 */
export function clampDisplayName(name: string): string {
  const cut = name
    .replace(NAME_BREAKS, " ")
    .replace(NAME_HIDDEN, "")
    .trim()
    .slice(0, DISPLAY_NAME_MAX);
  const whole = /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
  return NAME_VISIBLE.test(whole) ? whole.trimEnd() : "";
}

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_BYTES = 1024;
const utf8 = new TextEncoder();

/**
 * A password crosses this boundary exactly twice — login and the two places
 * that set one. It is argon2id-hashed on arrival and appears in no stored,
 * response or projection schema.
 */
export const passwordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH)
  .refine(
    (value) => utf8.encode(value).length <= PASSWORD_MAX_BYTES,
    `Password exceeds ${PASSWORD_MAX_BYTES} UTF-8 bytes`,
  );

export const inviteTokenSchema = z.string().min(32).max(256);
export const createInviteRequestSchema = z
  .object({ email: newEmailSchema, role: workspaceRoleSchema })
  .strict();

/**
 * Redeeming an invite. It never touches an existing account's password: a known
 * email proves it and joins the workspace, an unknown one gets an account with
 * it.
 */
export const acceptInviteRequestSchema = z
  .object({
    /** In the body, never the URL, for the same reason as a reset token. */
    token: inviteTokenSchema,
    password: passwordSchema,
    /** Whitespace alone counts as absent: the email's local part is used. */
    display_name: z
      .string()
      .trim()
      .max(DISPLAY_NAME_MAX)
      .refine(
        (name) => name === "" || isPlainDisplayName(name),
        "must be visible text on one line",
      )
      .transform((name) => name || undefined)
      .optional(),
  })
  .strict();
