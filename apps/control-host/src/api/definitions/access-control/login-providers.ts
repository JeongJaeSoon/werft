import {
  createLoginProviderRequestSchema,
  disableLoginProviderResponseSchema,
  discoverLoginProviderRequestSchema,
  discoverLoginProviderResponseSchema,
  listLoginProvidersResponseSchema,
  loginProviderParamsSchema,
  loginProviderResponseSchema,
  setLoginJoinRequestSchema,
  setLoginProviderSecretRequestSchema,
  startProviderLoginResponseSchema,
  updateLoginProviderRequestSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { LOGIN_PROVIDER_EXAMPLE, LOGIN_PROVIDER_MANAGERS } from "../shared.ts";

export const loginProvidersApi = defineApi({
  listLoginProviders: {
    method: "get",
    path: "/v1/login-providers",
    tag: "Auth",
    summary: "List the sign-in providers and where each stands",
    description: `${LOGIN_PROVIDER_MANAGERS} Every provider, on or off, with the redirect URI to register at it, the endpoints discovery named, and \`state\`: \`draft\` (no client ID or secret yet), \`needs_test\`, \`ready\`, \`enabled\`, or \`enabled_secret_pending\` (on, with a new secret waiting for a test sign-in). A client secret is never returned, only its last four characters.`,
    auth: "session",
    success: {
      status: 200,
      schema: listLoginProvidersResponseSchema,
      description:
        "`console_origin_configured: false` means no provider can be made until `CONSOLE_ORIGIN` is set; `redirect_uri` is null then.",
      example: {
        providers: [LOGIN_PROVIDER_EXAMPLE],
        console_origin_configured: true,
      },
    },
    errors: [401, 403, 503],
  },
  discoverLoginProvider: {
    method: "post",
    path: "/v1/login-providers/discover",
    tag: "Auth",
    summary: "Check an issuer's discovery document without saving anything",
    description: `${LOGIN_PROVIDER_MANAGERS} Reads \`<issuer>/.well-known/openid-configuration\` now and says whether this server can sign people in with it. A document that cannot be used answers 200 with \`outcome: "failed"\` and the problem; the provider's response body is never returned.`,
    auth: "session",
    body: discoverLoginProviderRequestSchema,
    requestExample: { issuer: "https://idp.example.com/realms/acme" },
    success: {
      status: 200,
      schema: discoverLoginProviderResponseSchema,
      description:
        "`ok` with the hosts this server would send requests to, or `failed` with the problem.",
      example: {
        outcome: "ok",
        endpoint_hosts: ["idp.example.com"],
        signing_algs: ["RS256"],
        token_auth_methods: ["client_secret_basic", "client_secret_post"],
        pkce_advertised: true,
      },
    },
    errors: [400, 401, 403, 503],
    errorNotes: {
      BACKEND_UNAVAILABLE: "Also when `CONSOLE_ORIGIN` is not set.",
    },
    idempotent: false,
  },
  createLoginProvider: {
    method: "post",
    path: "/v1/login-providers",
    tag: "Auth",
    summary: "Make a sign-in provider from its issuer; it starts off",
    description: `${LOGIN_PROVIDER_MANAGERS} Checks the issuer's discovery document and, when it can be used, keeps the endpoints it names. The provider is made off, with no client ID and no secret: register the returned \`redirect_uri\` at the provider first.`,
    auth: "session",
    body: createLoginProviderRequestSchema,
    requestExample: {
      display_name: "Keycloak",
      issuer: "https://idp.example.com/realms/acme",
    },
    success: {
      status: 201,
      schema: loginProviderResponseSchema,
      description: "The new provider, in state `draft`.",
      example: {
        provider: {
          ...LOGIN_PROVIDER_EXAMPLE,
          client_id: null,
          client_secret: null,
          state: "draft",
          tested_at: null,
          revision: 1,
        },
      },
    },
    errors: [400, 401, 403, 409, 503],
    errorCodes: { 409: ["ALREADY_EXISTS"] },
    errorNotes: {
      BAD_REQUEST:
        "Also when the discovery document cannot be used; `details.problem` names why.",
      ALREADY_EXISTS: "A provider with this issuer exists already.",
      BACKEND_UNAVAILABLE: "Also when `CONSOLE_ORIGIN` is not set.",
    },
    idempotent: false,
  },
  setLoginJoin: {
    method: "put",
    path: "/v1/login-providers/join",
    tag: "Auth",
    summary: "Say who may join through the sign-in providers",
    description: `${LOGIN_PROVIDER_MANAGERS} Changes every provider in one transaction. \`invited\` sets \`jit_role\` to null on all of them, so only an address with an invite comes in for the first time. \`open\` sets it to \`member\` on each provider that has \`allowed_domains\`, so anyone in those domains joins as a member; a provider without domains is left as it is. Send every provider with the \`revision\` you read: if one was added, removed or changed since, nothing is written. People who already have an account keep signing in either way. Each provider that changes writes an \`update_login_provider\` receipt.`,
    auth: "session",
    body: setLoginJoinRequestSchema,
    requestExample: {
      join: "invited",
      providers: [
        {
          id: LOGIN_PROVIDER_EXAMPLE.id,
          revision: LOGIN_PROVIDER_EXAMPLE.revision,
        },
      ],
    },
    success: {
      status: 200,
      schema: listLoginProvidersResponseSchema,
      description: "Every provider after the change.",
      example: {
        providers: [LOGIN_PROVIDER_EXAMPLE],
        console_origin_configured: true,
      },
    },
    errors: [400, 401, 403, 412, 503],
    errorCodes: { 412: ["VERSION_MISMATCH"] },
    errorNotes: {
      VERSION_MISMATCH:
        "`providers` is not every provider at its current `revision`. Read `GET /v1/login-providers` again.",
    },
    idempotent: false,
  },
  updateLoginProvider: {
    method: "patch",
    path: "/v1/login-providers/{id}",
    params: loginProviderParamsSchema,
    tag: "Auth",
    summary: "Change a sign-in provider's settings",
    description: `${LOGIN_PROVIDER_MANAGERS} Name only the fields to change, with \`If-Match: <revision>\`. Anything but \`display_name\` makes the settings a new revision, so a provider that is off has to pass a test sign-in again before it can be turned on. On a provider that is on, \`client_id\` and \`token_auth_method\` cannot change: turn it off first. A request naming \`jit_role\` or \`allowed_domains\` that would leave a \`jit_role\` with no \`allowed_domains\` is refused with 400 and \`details.problem: jit_requires_domains\`, whatever the issuer; a provider saved that way before keeps its other fields editable. For Google (\`https://accounts.google.com\`), where anyone can make an account, \`require_verified_email: false\` is refused too (\`verified_email_required\`).`,
    auth: "session",
    body: updateLoginProviderRequestSchema,
    requestExample: { client_id: "werft-console" },
    ifMatch: "revision",
    success: {
      status: 200,
      schema: loginProviderResponseSchema,
      description: "The provider after the change.",
      example: { provider: LOGIN_PROVIDER_EXAMPLE },
    },
    errors: [400, 401, 403, 404, 409, 412, 428, 503],
    errorCodes: {
      409: ["REVISION_CONFLICT"],
      412: ["VERSION_MISMATCH"],
      428: ["PRECONDITION_REQUIRED"],
    },
    errorNotes: {
      REVISION_CONFLICT:
        "The provider is on and the change names its client ID or client authentication (`details.reason_code: provider_enabled`).",
      VERSION_MISMATCH:
        "The provider changed since `revision` was read; `details.current_version` is the one to send.",
    },
    idempotent: false,
  },
  refreshLoginProviderDiscovery: {
    method: "post",
    path: "/v1/login-providers/{id}/refresh-discovery",
    params: loginProviderParamsSchema,
    tag: "Auth",
    summary: "Read the provider's discovery document again",
    description: `${LOGIN_PROVIDER_MANAGERS} Replaces the kept endpoints with what the issuer names now. Only on a provider that is off; the settings become a new revision.`,
    auth: "session",
    success: {
      status: 200,
      schema: loginProviderResponseSchema,
      description: "The provider with the endpoints discovery names now.",
      example: { provider: { ...LOGIN_PROVIDER_EXAMPLE, state: "needs_test" } },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      BAD_REQUEST:
        "The discovery document cannot be used; `details.problem` names why.",
      REVISION_CONFLICT:
        "The provider is on (`details.reason_code: provider_enabled`).",
      BACKEND_UNAVAILABLE: "Also when `CONSOLE_ORIGIN` is not set.",
    },
    idempotent: false,
  },
  setLoginProviderSecret: {
    method: "put",
    path: "/v1/login-providers/{id}/client-secret",
    params: loginProviderParamsSchema,
    tag: "Auth",
    summary: "Set the provider's client secret",
    description: `${LOGIN_PROVIDER_MANAGERS} Write-only. On a provider that is off the value becomes its secret and the settings a new revision. On a provider that is on the value waits as a replacement: sign-ins keep the secret they have until a test sign-in passes with the new one. The value a provider that is off already has, or the one that already waits (on with none waiting: the one in use), changes nothing: no revision, no receipt, and a test that passed stands. The value in use, sent while another waits, withdraws the one that waits.`,
    auth: "session",
    body: setLoginProviderSecretRequestSchema,
    requestExample: { value: "example-client-secret" },
    success: {
      status: 200,
      schema: loginProviderResponseSchema,
      description:
        "The provider; the secret shows as its last four characters only.",
      example: { provider: { ...LOGIN_PROVIDER_EXAMPLE, state: "needs_test" } },
    },
    errors: [400, 401, 403, 404, 503],
    idempotent: false,
  },
  startLoginProviderTest: {
    method: "post",
    path: "/v1/login-providers/{id}/test/start",
    params: loginProviderParamsSchema,
    tag: "Auth",
    summary: "Begin a test sign-in with the provider as it is set now",
    description: `${LOGIN_PROVIDER_MANAGERS} Works on a provider that is off. Sets the flow cookie and answers the provider's URL to open; the browser comes back to the redirect URI and POST /v1/auth/oidc/callback answers \`outcome: "tested"\`. A test makes no account and no session. A pass is written down only if the settings and the secret are still the ones the test started with.`,
    auth: "session",
    success: {
      status: 200,
      schema: startProviderLoginResponseSchema,
      description:
        "The test has started; the response sets the flow cookie. Send the browser to `authorization_url`.",
      example: {
        authorization_url:
          "https://idp.example.com/oauth2/authorize?response_type=code&client_id=werft-console&state=example",
      },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      BAD_REQUEST:
        "The provider's authorization endpoint is plain http outside a local stack.",
      REVISION_CONFLICT:
        "The provider has no client ID or no client secret yet (`details.reason_code: not_tested`).",
      BACKEND_UNAVAILABLE: "Also when `CONSOLE_ORIGIN` is not set.",
    },
    idempotent: false,
  },
  enableLoginProvider: {
    method: "post",
    path: "/v1/login-providers/{id}/enable",
    params: loginProviderParamsSchema,
    tag: "Auth",
    summary: "Turn a sign-in provider on",
    description: `${LOGIN_PROVIDER_MANAGERS} Only when a test sign-in passed with the settings as they are now. The provider then shows on the login page.`,
    auth: "session",
    success: {
      status: 200,
      schema: loginProviderResponseSchema,
      description: "The provider, on.",
      example: { provider: LOGIN_PROVIDER_EXAMPLE },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "No test sign-in passed with the settings as they are now, or the client ID or secret is missing (`details.reason_code: not_tested`).",
    },
    idempotent: false,
  },
  disableLoginProvider: {
    method: "post",
    path: "/v1/login-providers/{id}/disable",
    params: loginProviderParamsSchema,
    tag: "Auth",
    summary: "Turn a sign-in provider off and end its sessions",
    description: `${LOGIN_PROVIDER_MANAGERS} In one transaction the provider goes off and every live session made through it ends, the caller's own included when they signed in with it. A replacement secret that was waiting is dropped.`,
    auth: "session",
    success: {
      status: 200,
      schema: disableLoginProviderResponseSchema,
      description: "The provider, off, and how many sessions ended.",
      example: {
        provider: { ...LOGIN_PROVIDER_EXAMPLE, state: "ready" },
        sessions_revoked: 3,
      },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "Password sign-in is closed and this is the last provider that is on (`details.reason_code: last_provider`): open password sign-in first.",
    },
    idempotent: false,
  },
  deleteLoginProvider: {
    method: "delete",
    path: "/v1/login-providers/{id}",
    params: loginProviderParamsSchema,
    tag: "Auth",
    summary: "Delete a sign-in provider that is off",
    description: `${LOGIN_PROVIDER_MANAGERS} Its client secret goes with it. The login methods people made through it stay, so they sign in as the same users if a provider with the same issuer is made again.`,
    auth: "session",
    success: { status: 204, description: "The provider is deleted." },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "The provider is on (`details.reason_code: provider_enabled`).",
    },
    idempotent: false,
  },
});
