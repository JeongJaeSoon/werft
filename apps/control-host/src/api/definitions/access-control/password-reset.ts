import {
  passwordResetCheckRequestSchema,
  passwordResetCheckResponseSchema,
  passwordResetRequestSchema,
  passwordResetResponseSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { TOKEN_REQUESTS_LIMITED } from "../shared.ts";

export const passwordResetApi = defineApi({
  checkPasswordReset: {
    method: "post",
    path: "/v1/auth/password-reset/check",
    tag: "Auth",
    summary: "Whether a one-time reset link can still be used",
    description:
      "The console asks this before it shows the form that sets a new password. A link works once, for 60 minutes, and a newer link for the same person replaces it. Does not spend the link. A link that can be used says whether it is for the primary owner, whose password also signs them in while password sign-in is closed; one that cannot says nothing of whom it was for. Whether the person may still set a password is checked when the link is used.",
    auth: "public",
    body: passwordResetCheckRequestSchema,
    requestExample: { token: "one-time-token-from-the-reset-link" },
    success: {
      status: 200,
      schema: passwordResetCheckResponseSchema,
      description: "The link can still be used.",
      example: { primary_owner: false },
    },
    errors: [400, 401, 413, 429, 503],
    errorNotes: {
      UNAUTHORIZED: "The link is unknown, expired, replaced or already used.",
      RATE_LIMITED: TOKEN_REQUESTS_LIMITED,
    },
    idempotent: false,
  },
  resetPassword: {
    method: "post",
    path: "/v1/auth/password-reset",
    tag: "Auth",
    summary: "Set a new password with a one-time reset link",
    description:
      "Spends the token, sets the password, revokes every live web session of the user and writes a `reset_password` receipt. There is no failure window: the token cannot be guessed, and a shared one would let anyone lock recovery out; only the per-network request limit applies (429). While password sign-in is closed, a link an owner issued answers 401 like a spent one, whoever it is for. A link from the operator's recovery command is taken either way, for an owner with or without a password. While password sign-in is closed, an owner who is not the primary owner confirms it is them with that password and still cannot sign in with it, and their link answers 401 while their sign-in is blocked. A link an owner issued that would otherwise be taken is checked again as it is used: when its issuer is no longer a live owner of the link's workspace, or the user has since become someone that issuer could not issue a link for (an owner of another workspace), it answers 403 and is revoked then, so it stays refused even if the issuer becomes an owner again. Losing the power revokes nothing ahead of use: the link is judged as things are when it is used. A spent, expired or revoked link, and one closed password sign-in refuses, answers 401 before this check and is left as it is.",
    auth: "public",
    body: passwordResetRequestSchema,
    success: { status: 200, schema: passwordResetResponseSchema },
    errors: [400, 401, 403, 413, 429, 503],
    errorNotes: {
      FORBIDDEN:
        "`details.reason_code` is `reset_link_withdrawn`: the link was withdrawn as it was used. A new link comes only from an owner who may issue one, and no owner may issue one for someone who administers a workspace other than the link's. With no such owner, the operator's `reset-password` recovery command issues one for a user whose oldest live membership is an owner.",
      RATE_LIMITED: `${TOKEN_REQUESTS_LIMITED} Or too many passwords are being hashed at once (\`Retry-After: 1\`).`,
    },
    idempotent: false,
  },
});
