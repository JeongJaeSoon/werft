import {
  startProviderLoginResponseSchema,
  startReauthRequestSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";

export const reauthApi = defineApi({
  startReauth: {
    method: "post",
    path: "/v1/auth/me/reauth/start",
    tag: "Auth",
    summary:
      "Begin signing in again to confirm one action; answers the provider's URL to open",
    description:
      'For an account without a password, to do something a session alone may not. Sets the flow cookie, bound to this user, this session and this action. The provider is the one the session was signed in with, and it is asked to sign the person in again (`prompt=login`, `max_age=0`; Google is sent `max_age=0` alone). The browser comes back to the redirect URI, and POST /v1/auth/oidc/callback checks the sign-in, does the action and answers `outcome: "reauthenticated"`. `link_login_method` links one more way to sign in: like a link by password, it starts only from a session made within the last ten minutes, and the callback answers `outcome: "link_started"` with the next URL to open. `create_password` gives the account of an owner of the workspace its first password: send it as `new_password`, and it is set when the person has signed in again. Starting again replaces the earlier flow of the same browser.',
    auth: "session",
    body: startReauthRequestSchema,
    requestExample: {
      action: {
        kind: "transfer_primary_owner",
        user_id: "7b0c3f1a-2d4e-4f8a-9c1b-5e6d7a8b9c0d",
      },
    },
    success: {
      status: 200,
      schema: startProviderLoginResponseSchema,
      description:
        "The flow has started; the response sets the flow cookie. Send the browser to `authorization_url`.",
      example: {
        authorization_url:
          "https://idp.example.com/oauth2/authorize?response_type=code&client_id=werft-console&state=example&prompt=login&max_age=0",
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      FORBIDDEN:
        "The caller is not a cookie session, or may not do this action (`create_password` is for owners). `details.reason_code` is `session_too_old` for a link from a session older than ten minutes, and `method_unconfirmed` when the session's way to sign in was linked without being confirmed, which confirms nothing but another link.",
      NOT_FOUND:
        "The provider the session was signed in with is gone or turned off.",
      REVISION_CONFLICT:
        "The account has a password, which confirms the action instead (`details.reason_code: password_required`), or which `create_password` would have made (`has_password`).",
      BACKEND_UNAVAILABLE:
        "`CONSOLE_ORIGIN` is not set, the provider has no client ID or client secret, or its authorization endpoint is plain http outside a local stack.",
    },
    idempotent: false,
  },
});
