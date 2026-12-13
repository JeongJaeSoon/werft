import { describe, expect, test } from "bun:test";
import { API_ERROR_DEFINITIONS } from "@werft-ai/contracts/errors";
import {
  callerFor,
  createAuthorizationPolicy,
} from "../../access-control/policy.ts";
import { SessionServiceError } from "../../access-control/service-errors.ts";
import type { GitHubAppStore } from "../ports/github-app-store.ts";
import type { GitHubOAuthStore } from "../ports/github-settings.ts";
import {
  createGitHubAccountLinkService,
  type GitHubAccountLinkService,
} from "./github-account-link-service.ts";

const WORKSPACE = crypto.randomUUID();
const CONNECTION = crypto.randomUUID();
const RECEIPT = crypto.randomUUID();

const caller = callerFor(
  {
    kind: "user",
    id: crypto.randomUUID(),
    workspace_id: WORKSPACE,
    role: "admin",
    scopes: ["sessions:read", "sessions:write"],
  },
  { kind: "web" },
  crypto.randomUUID(),
);

describe("each store outcome keeps its code, words, status and receipt byte for byte", () => {
  const error = (
    code: string,
    message: string,
    status: number,
    details: unknown = null,
  ) => ({ code, message, status, retry: undefined, details });
  const NOT_FOUND = error("NOT_FOUND", "Resource not found", 404);
  const INACTIVE = error(
    "FORBIDDEN",
    "This principal is no longer a member of the workspace",
    403,
  );
  const OUTRANKED = error(
    "FORBIDDEN",
    "The caller no longer holds this right",
    403,
    { reason_code: "role" },
  );

  const ROWS: ["secret" | "link", Record<string, unknown>, unknown][] = [
    ["secret", { outcome: "stored" }, RECEIPT],
    [
      "secret",
      { outcome: "no_author_app" },
      error(
        "GITHUB_LINK_NOT_CONFIGURED",
        "Register the author GitHub App before its client secret",
        409,
        { reason_code: "no_author_app" },
      ),
    ],
    [
      "secret",
      { outcome: "client_changed" },
      error(
        "REVISION_CONFLICT",
        "The author GitHub App changed since its client id was read",
        409,
        { reason_code: "github_app_changed" },
      ),
    ],
    ["secret", { outcome: "actor_inactive" }, INACTIVE],
    ["secret", { outcome: "outranked" }, OUTRANKED],
    ["secret", { outcome: "workspace_not_found" }, NOT_FOUND],
    ["link", { outcome: "stored", before: null, changed: true }, RECEIPT],
    ["link", { outcome: "stored", before: CONNECTION, changed: false }, null],
    [
      "link",
      { outcome: "role_mismatch" },
      error(
        "BAD_REQUEST",
        "People link their accounts with an author App only",
        400,
        { reason_code: "role_mismatch" },
      ),
    ],
    ["link", { outcome: "not_found" }, NOT_FOUND],
    ["link", { outcome: "actor_inactive" }, INACTIVE],
    ["link", { outcome: "outranked" }, OUTRANKED],
    ["link", { outcome: "workspace_not_found" }, NOT_FOUND],
    // A kind no write answers, or a name every object inherits, is not found.
    ...(["secret", "link"] as const).flatMap(
      (method): ["secret" | "link", Record<string, unknown>, unknown][] =>
        ["somewhere_else", "toString", "constructor", "__proto__"].map(
          (outcome) => [method, { outcome }, NOT_FOUND],
        ),
    ),
  ];

  for (const [method, result, expected] of ROWS) {
    test(`${method} → ${result.outcome}${result.changed === false ? " (unchanged)" : ""}`, async () => {
      const oauth = {
        async status() {
          return {
            authorApp: true,
            connectionId: CONNECTION,
            clientId: "Iv1.client",
            clientSecretSet: true,
          };
        },
        putClientSecret: async () => result,
      } as unknown as GitHubOAuthStore;
      const apps = {
        setUserLink: async () => result,
      } as unknown as GitHubAppStore;
      const service: GitHubAccountLinkService = createGitHubAccountLinkService({
        authorization: createAuthorizationPolicy(),
        oauth,
        callbackUrl: null,
        secretsOn: true,
        apps,
        newId: () => RECEIPT,
      });
      let seen: unknown;
      try {
        seen = (
          method === "secret"
            ? await service.putOAuthClientSecret(
                caller,
                WORKSPACE,
                async () => ({
                  client_id: "Iv1.client",
                  client_secret: "client-secret-value",
                }),
              )
            : await service.putUserLinkApp(caller, WORKSPACE, async () => ({
                connection_id: CONNECTION,
              }))
        ).receipt_id;
      } catch (thrown) {
        if (!(thrown instanceof SessionServiceError)) throw thrown;
        seen = {
          code: thrown.code,
          message: thrown.message,
          status: API_ERROR_DEFINITIONS[thrown.code].status,
          retry: thrown.retry,
          details: thrown.details,
        };
      }
      expect(seen).toEqual(expected);
    });
  }
});
