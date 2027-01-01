import {
  confirmDirectoryRequestSchema,
  createDirectoryTokenResponseSchema,
  finishDirectoryConnectRequestSchema,
  loginDirectoryResponseSchema,
  loginProviderParamsSchema,
  SCIM_BASE_PATH,
  startProviderLoginResponseSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import {
  EXAMPLE_USER_ID,
  LOGIN_PROVIDER_EXAMPLE,
  LOGIN_PROVIDER_MANAGERS,
} from "../shared.ts";

const LOGIN_DIRECTORY_EXAMPLE = {
  kind: "scim",
  scim_url: `https://console.example.com${SCIM_BASE_PATH}/${LOGIN_PROVIDER_EXAMPLE.id}`,
  directory: {
    state: "on",
    connected_at: "2026-10-18T09:20:00Z",
    account_email: null,
    heard_at: "2026-10-18T10:02:00Z",
    broken: null,
    to_confirm: [],
  },
  to_connect: [],
};

const GOOGLE_DIRECTORY_EXAMPLE = {
  kind: "google",
  scim_url: null,
  directory: {
    ...LOGIN_DIRECTORY_EXAMPLE.directory,
    state: "confirm",
    account_email: "admin@example.com",
    to_confirm: [{ user_id: EXAMPLE_USER_ID, display_name: "Dana" }],
  },
  to_connect: [],
};

export const loginDirectoriesApi = defineApi({
  getLoginDirectory: {
    method: "get",
    path: "/v1/login-providers/{id}/directory",
    params: loginProviderParamsSchema,
    tag: "Auth",
    summary:
      "Whether people turned off at a sign-in provider are turned off here",
    description: `${LOGIN_PROVIDER_MANAGERS} \`kind\` says how the provider is followed: \`scim\`, it calls \`scim_url\` with its token; \`google\`, this server reads the company's accounts every hour with an administrator's consent. \`directory\` is null until one is set up, and nobody is turned off by the provider then.`,
    auth: "session",
    success: {
      status: 200,
      schema: loginDirectoryResponseSchema,
      description: "How the provider is followed, and what was last heard.",
      example: LOGIN_DIRECTORY_EXAMPLE,
    },
    errors: [401, 403, 404, 503],
  },
  createLoginDirectoryToken: {
    method: "post",
    path: "/v1/login-providers/{id}/directory/scim-token",
    params: loginProviderParamsSchema,
    tag: "Auth",
    summary: "Follow a sign-in provider over SCIM, or give it a new token",
    description: `${LOGIN_PROVIDER_MANAGERS} Give the provider \`scim_url\` as the base URL and \`token\` as the bearer token. The token does not expire and is in this response only; a token made before stops working at once. The provider keeps its own list of accounts there: an account it turns off or deletes turns the member off here, and one it turns on again brings back a member turned off this way.`,
    auth: "session",
    success: {
      status: 201,
      schema: createDirectoryTokenResponseSchema,
      description: "The token, this once, and how the provider is followed.",
      example: { ...LOGIN_DIRECTORY_EXAMPLE, token: "wdt_…" },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      BAD_REQUEST: "Also for a Google provider, which is not followed so.",
      REVISION_CONFLICT:
        "The provider is off (`details.reason_code: provider_off`).",
    },
    idempotent: false,
  },
  startLoginDirectoryConnect: {
    method: "post",
    path: "/v1/login-providers/{id}/directory/google/start",
    params: loginProviderParamsSchema,
    tag: "Auth",
    summary: "Ask a Google administrator's consent to read account states",
    description: `${LOGIN_PROVIDER_MANAGERS} Sets a flow cookie and answers Google's URL to open. It asks for \`admin.directory.user.readonly\` beside who the administrator is; signing in asks for nothing more than before. The browser comes back to the provider's redirect URI, and what it brings goes to \`POST …/directory/google/finish\`.`,
    auth: "session",
    success: {
      status: 200,
      schema: startProviderLoginResponseSchema,
      description:
        "Send the browser to `authorization_url`; the response sets the flow cookie.",
      example: {
        authorization_url:
          "https://accounts.google.com/o/oauth2/v2/auth?response_type=code&client_id=example&state=example",
      },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      BAD_REQUEST: "Also for a provider that is not Google.",
      REVISION_CONFLICT:
        "The provider is off (`details.reason_code: provider_off`).",
      BACKEND_UNAVAILABLE:
        "Also when `CONSOLE_ORIGIN` is not set or the client secret does not open.",
    },
    idempotent: false,
  },
  finishLoginDirectoryConnect: {
    method: "post",
    path: "/v1/login-providers/{id}/directory/google/finish",
    params: loginProviderParamsSchema,
    tag: "Auth",
    summary: "Follow Google with the consent it came back with",
    description: `${LOGIN_PROVIDER_MANAGERS} Only from the session that started it. The first check runs at once: \`state\` is \`checking\` until it has read every account. Members it finds off already are listed under \`confirm\`, and nobody is turned off until \`POST …/directory/confirm\`. Connecting again keeps what was agreed before.`,
    auth: "session",
    body: finishDirectoryConnectRequestSchema,
    requestExample: { state: "example", code: "example" },
    success: {
      status: 200,
      schema: loginDirectoryResponseSchema,
      description: "Google is followed.",
      example: {
        ...GOOGLE_DIRECTORY_EXAMPLE,
        directory: {
          ...GOOGLE_DIRECTORY_EXAMPLE.directory,
          state: "checking",
          heard_at: null,
          to_confirm: [],
        },
      },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "Nothing was connected. `details.reason_code`: `provider_off`; `consent_not_proven`, this session did not start it, it ran out or Google refused the code; `permission_missing`, the consent left the permission out; `consent_not_lasting`, Google gave no lasting consent; `not_an_administrator`, the account may not read the company's accounts; `admin_api_off`, the Admin SDK API is off in the client's Google Cloud project.",
      BACKEND_UNAVAILABLE: "Also when Google did not answer.",
    },
    idempotent: false,
  },
  confirmLoginDirectory: {
    method: "post",
    path: "/v1/login-providers/{id}/directory/confirm",
    params: loginProviderParamsSchema,
    tag: "Auth",
    summary: "Turn off the members a first check found off already",
    description: `${LOGIN_PROVIDER_MANAGERS} Send everyone listed in \`to_confirm\`. They are turned off, and from then on whoever Google turns off is turned off without asking.`,
    auth: "session",
    body: confirmDirectoryRequestSchema,
    requestExample: { user_ids: [EXAMPLE_USER_ID] },
    success: {
      status: 200,
      schema: loginDirectoryResponseSchema,
      description: "The provider is followed from now on.",
      example: {
        ...GOOGLE_DIRECTORY_EXAMPLE,
        directory: {
          ...GOOGLE_DIRECTORY_EXAMPLE.directory,
          state: "on",
          to_confirm: [],
        },
      },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "Nobody was turned off. Somebody else is off by now or the first check has not ended (`details.reason_code: directory_people_changed`): read them again. Or the provider is off (`provider_off`).",
    },
    idempotent: false,
  },
  disconnectLoginDirectory: {
    method: "delete",
    path: "/v1/login-providers/{id}/directory",
    params: loginProviderParamsSchema,
    tag: "Auth",
    summary: "Stop following a sign-in provider's accounts",
    description: `${LOGIN_PROVIDER_MANAGERS} Its token or Google's consent is deleted here. Nobody's access changes: who is off stays off, and an owner can turn them on again.`,
    auth: "session",
    success: { status: 204, description: "The provider is not followed." },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
});
