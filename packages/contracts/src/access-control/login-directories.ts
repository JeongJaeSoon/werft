import { z } from "zod";
import { personSchema } from "../shared/named-person.ts";

/** Following a sign-in provider: who it turns off there is turned off here. */

/** `scim`: the provider calls Werft. `google`: Werft asks it every hour. */
export const DIRECTORY_KIND_VALUES = ["scim", "google"] as const;
export type DirectoryKind = (typeof DIRECTORY_KIND_VALUES)[number];

/**
 * `refused`: the provider no longer takes the administrator's consent.
 * `unreachable`: it has not answered for hours.
 */
export const DIRECTORY_BROKEN_REASON_VALUES = [
  "refused",
  "unreachable",
] as const;
export type DirectoryBrokenReason =
  (typeof DIRECTORY_BROKEN_REASON_VALUES)[number];

export const DIRECTORY_STATE_VALUES = [
  "on",
  "checking",
  "confirm",
  "broken",
] as const;

/**
 * Where a provider's directory calls: its id goes after this, and SCIM's own
 * paths after that.
 */
export const SCIM_BASE_PATH = "/v1/scim/v2";

export const loginDirectorySchema = z
  .object({
    state: z.enum(DIRECTORY_STATE_VALUES).meta({
      description:
        "`on` follows the provider. `checking` has yet to read its accounts for the first time. `confirm` read them, found members already off there and changes nobody until an owner agrees. `broken` could not read them: nobody is turned off until it can.",
    }),
    connected_at: z.iso.datetime(),
    account_email: z.string().nullable().meta({
      description:
        "Of a `google` directory: the administrator whose consent the checks run on.",
    }),
    heard_at: z.iso.datetime().nullable().meta({
      description:
        "The last call a `scim` provider made, or the last check of a `google` one that read every account. Null before the first.",
    }),
    broken: z
      .object({
        since: z.iso.datetime(),
        reason: z.enum(DIRECTORY_BROKEN_REASON_VALUES),
      })
      .strict()
      .nullable(),
    to_confirm: z.array(personSchema).meta({
      description:
        "While `confirm`: the members already off at the provider, by name. Empty otherwise.",
    }),
  })
  .strict();
export type LoginDirectoryView = z.infer<typeof loginDirectorySchema>;

export const loginDirectoryResponseSchema = z
  .object({
    kind: z.enum(DIRECTORY_KIND_VALUES).meta({
      description: "How this provider is followed, on or not.",
    }),
    scim_url: z.string().nullable().meta({
      description:
        "What to give a `scim` provider as the base URL. Null for a `google` one, and while CONSOLE_ORIGIN is unset.",
    }),
    directory: loginDirectorySchema.nullable().meta({
      description: "Null while the provider is not followed.",
    }),
    to_connect: z
      .array(
        personSchema
          .extend({
            email: z.string(),
            stuck: z.boolean().meta({
              description: "Nothing but this provider lets them in.",
            }),
          })
          .strict(),
      )
      .meta({
        description:
          "The members who have to connect an account at another sign-in provider themselves once this one is deleted: none is taken for theirs by its email. Members who are disabled are left out.",
      }),
  })
  .strict();
export type LoginDirectoryResponse = z.infer<
  typeof loginDirectoryResponseSchema
>;

export const createDirectoryTokenResponseSchema = loginDirectoryResponseSchema
  .extend({
    token: z.string().meta({
      description:
        "What the provider sends as a bearer token. Shown this once: only its hash is stored.",
    }),
  })
  .strict();
export type CreateDirectoryTokenResponse = z.infer<
  typeof createDirectoryTokenResponseSchema
>;

export const finishDirectoryConnectRequestSchema = z
  .object({
    state: z.string().min(1).max(512),
    code: z.string().min(1).max(4096),
    iss: z.string().max(2048).optional(),
  })
  .strict();
export type FinishDirectoryConnectRequest = z.infer<
  typeof finishDirectoryConnectRequestSchema
>;

/**
 * `details.reason_code` of a finish that connected nothing: what came back is
 * not of the consent this session asked for, the consent left the permission
 * out, no lasting consent came back, the account may not read the company's
 * accounts, or the Admin SDK API is off in the client's Google Cloud project.
 */
export const DIRECTORY_CONNECT_REFUSAL_VALUES = [
  "consent_not_proven",
  "permission_missing",
  "consent_not_lasting",
  "not_an_administrator",
  "admin_api_off",
] as const;
export type DirectoryConnectRefusal =
  (typeof DIRECTORY_CONNECT_REFUSAL_VALUES)[number];

export const confirmDirectoryRequestSchema = z
  .object({
    user_ids: z.array(z.uuid()).meta({
      description:
        "Everyone the owner was shown. Refused when somebody else is off by now.",
    }),
  })
  .strict();
export type ConfirmDirectoryRequest = z.infer<
  typeof confirmDirectoryRequestSchema
>;

/** `details.reason_code` of a confirm whose people are not the ones off now. */
export const DIRECTORY_PEOPLE_CHANGED = "directory_people_changed";
