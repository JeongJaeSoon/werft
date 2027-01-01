import {
  API_KEY_APPLY_GRACE_DAYS,
  applyCredentialLifetimesResponseSchema,
  CREDENTIAL_LIFETIME_DEFAULT_DAYS,
  credentialLifetimeApplyPreviewSchema,
  credentialLifetimesResponseSchema,
  loginSettingsResponseSchema,
  updateCredentialLifetimesRequestSchema,
  updateCredentialLifetimesResponseSchema,
  updateLoginSettingsRequestSchema,
  updateLoginSettingsResponseSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { LOGIN_PROVIDER_MANAGERS, SETTINGS_MANAGERS } from "../shared.ts";

const LOGIN_SETTINGS_EXAMPLE = {
  password_login: "on",
  emergency_login: { ready: true },
  enabled_providers: 1,
};

export const loginSettingsApi = defineApi({
  getLoginSettings: {
    method: "get",
    path: "/v1/login-settings",
    tag: "Auth",
    summary: "Who may sign in with a password",
    description: `${LOGIN_PROVIDER_MANAGERS} \`password_login\` is \`on\` (everyone with a password) or \`emergency_only\` (the primary owner alone; everyone else comes in through a provider). \`emergency_login.ready\` says whether the primary owner has a password to do so with; without one, PATCH refuses to close password sign-in. It is also \`false\` on an installation upgraded with password sign-in closed whose primary owner had no password: whoever could sign in with one then still can, until the primary owner sets one (POST /v1/auth/me/reauth/start, \`create_password\`).`,
    auth: "session",
    success: {
      status: 200,
      schema: loginSettingsResponseSchema,
      description:
        "The password switch, whether the primary owner has a password, and how many providers are on.",
      example: { settings: LOGIN_SETTINGS_EXAMPLE },
    },
    errors: [401, 403, 503],
  },
  updateLoginSettings: {
    method: "patch",
    path: "/v1/login-settings",
    tag: "Auth",
    summary: "Close or open password sign-in",
    description: `${LOGIN_PROVIDER_MANAGERS} One transaction and one receipt. Closing password sign-in (\`emergency_only\`) ends, in that transaction, every password session but the primary owner's; from then on a password sign-in, a password invite acceptance and an owner-issued reset link are refused for everyone else. Transferring the primary owner role while it is closed moves this sign-in with the role. A value that is already set answers 200 with \`sessions_revoked: 0\` and leaves no receipt.`,
    auth: "session",
    body: updateLoginSettingsRequestSchema,
    requestExample: { password_login: "emergency_only" },
    success: {
      status: 200,
      schema: updateLoginSettingsResponseSchema,
      description:
        "The settings after the change, and how many sessions ended.",
      example: {
        settings: {
          ...LOGIN_SETTINGS_EXAMPLE,
          password_login: "emergency_only",
        },
        sessions_revoked: 4,
      },
    },
    errors: [400, 401, 403, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "`details.reason_code` says why closing was refused: `no_provider` (no provider is on), `no_password` (the primary owner has no password; set one first with POST /v1/auth/me/reauth/start, `create_password`).",
    },
    idempotent: false,
  },
  getCredentialLifetimes: {
    method: "get",
    path: "/v1/credential-lifetimes",
    tag: "Installation settings",
    summary: "How long a sign-in and each kind of API key may live at most",
    description: `${SETTINGS_MANAGERS} Days by kind, for the whole installation: a sign-in (\`web_session_max_days\`), a member's personal key and an agent's key. \`null\` is no maximum. An installation starts at 90 days for a sign-in and 365 for each kind of key.`,
    auth: "session",
    success: {
      status: 200,
      schema: credentialLifetimesResponseSchema,
      description: "Every kind's maximum, in days.",
      example: { lifetimes: CREDENTIAL_LIFETIME_DEFAULT_DAYS },
    },
    errors: [401, 403, 503],
  },
  updateCredentialLifetimes: {
    method: "patch",
    path: "/v1/credential-lifetimes",
    tag: "Installation settings",
    summary: "Change how long a sign-in or a kind of API key may live",
    description: `${SETTINGS_MANAGERS} Names the kinds to change; the rest stay. Each takes 1 to 365 days, or \`null\` for no maximum. A sign-in is judged from when it was made, against the value as it stands: lowering \`web_session_max_days\` holds at the next request of every session, and one already older signs in again. A key's maximum is put on keys issued from then on: no key that exists is changed, whatever expiry it has or lacks, until an owner applies the lifetimes to the keys with none (POST /v1/credential-lifetimes/existing-keys/apply). One transaction and one \`set_credential_lifetimes\` receipt holding every kind's days \`before\` and \`after\`; saving the values already stored writes one too.`,
    auth: "session",
    body: updateCredentialLifetimesRequestSchema,
    requestExample: { web_session_max_days: 30, agent_key_max_days: null },
    success: {
      status: 200,
      schema: updateCredentialLifetimesResponseSchema,
      description: "Every kind's maximum after the change, and the receipt.",
      example: {
        lifetimes: {
          ...CREDENTIAL_LIFETIME_DEFAULT_DAYS,
          web_session_max_days: 30,
          agent_key_max_days: null,
        },
        receipt_id: "0d6f0f6e-3a7b-4c1d-9e2f-5a6b7c8d9e0f",
      },
    },
    errors: [400, 401, 403, 503],
    idempotent: false,
  },
  previewCredentialLifetimeApply: {
    method: "get",
    path: "/v1/credential-lifetimes/existing-keys",
    tag: "Installation settings",
    summary: "The keys with no expiry that applying the lifetimes would move",
    description: `${SETTINGS_MANAGERS} Counts the live keys of the owner's workspace that have no expiry, by kind, with the latest recorded use among them: what POST /v1/credential-lifetimes/existing-keys/apply would give an expiry now. A kind whose maximum is \`null\` is \`null\`, as apply leaves its keys alone. It changes nothing.`,
    auth: "session",
    success: {
      status: 200,
      schema: credentialLifetimeApplyPreviewSchema,
      description: "The keys with no expiry, by kind.",
      example: {
        personal: { count: 3, last_used_at: "2026-12-15T08:30:00.000Z" },
        agent: { count: 1, last_used_at: null },
      },
    },
    errors: [401, 403, 503],
  },
  applyCredentialLifetimes: {
    method: "post",
    path: "/v1/credential-lifetimes/existing-keys/apply",
    tag: "Installation settings",
    summary: "Give the keys with no expiry one 30 days out",
    description: `${SETTINGS_MANAGERS} Every live personal and agent key of the owner's workspace that has no expiry gets one ${API_KEY_APPLY_GRACE_DAYS} days from now, for each kind whose maximum is not \`null\`, so no key ends on the day this is pressed. Keys with an expiry, however far, and revoked keys stay as they are. Each key moved carries \`lifetime_applied_at\`, from which its owner's key list tells them: a personal key's issuer, an agent key's managers. Nothing is sent outside the console. One transaction and one \`apply_credential_lifetimes\` receipt with how many keys of each kind moved and their \`expires_at\`; when none had to move nothing is written and \`receipt_id\` is null.`,
    auth: "session",
    success: {
      status: 200,
      schema: applyCredentialLifetimesResponseSchema,
      description: "How many keys of each kind moved, and their expiry.",
      example: {
        personal: 3,
        agent: 1,
        expires_at: "2027-01-16T03:00:00.000Z",
        receipt_id: "0d6f0f6e-3a7b-4c1d-9e2f-5a6b7c8d9e0f",
      },
    },
    errors: [401, 403, 503],
    errorNotes: {
      FORBIDDEN:
        "The caller is not a signed-in owner: a member, or an API key whatever it holds.",
    },
    idempotent: false,
  },
});
