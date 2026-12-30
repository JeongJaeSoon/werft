import type {
  DirectoryBrokenReason,
  DirectoryConnectRefusal,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type GoogleAccount,
  type LoginDirectoryStore,
  type LoginProvider,
  SessionServiceError,
} from "@werft-ai/platform";
import { z } from "zod";
import {
  finishFlow,
  type NetworkPolicy,
  OidcRejectedError,
  OidcUnavailableError,
  type ProviderRequest,
  providerRequest,
  startFlow,
  tokenIssuers,
} from "./oidc/index.ts";
import { providerRedirectUri } from "./provider-login.ts";

/** The one permission the checks use: to read the company's accounts. */
export const DIRECTORY_SCOPE =
  "https://www.googleapis.com/auth/admin.directory.user.readonly";
const USERS_URL = "https://admin.googleapis.com/admin/directory/v1/users";
const POLICY: NetworkPolicy = { plainHttp: "refuse" };

/** Google's consent connects nothing; `reason` tells an administrator why. */
export const consentRefused = (reason: DirectoryConnectRefusal) =>
  new SessionServiceError(
    "REVISION_CONFLICT",
    "Google's consent could not be used; connect again",
    undefined,
    { reason_code: reason },
  );

/** Why the accounts were not read whole; `said` is Google's word, if it gave one. */
type Unread = { unread: DirectoryBrokenReason; said: string };

type Client = { provider: LoginProvider; clientSecret: string };

const tokensSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  scope: z.string().default(""),
});

const usersSchema = z.object({
  users: z
    .array(
      z.object({
        id: z.string().min(1),
        primaryEmail: z.string(),
        aliases: z.array(z.string()).default([]),
        suspended: z.boolean().default(false),
        archived: z.boolean().default(false),
        customerId: z.string().min(1).optional(),
      }),
    )
    .default([]),
  nextPageToken: z.string().min(1).optional(),
});

const refusalSchema = z.object({
  error: z.object({
    errors: z.array(z.object({ reason: z.string() })).default([]),
  }),
});

const WAIT_REASONS = new Set([
  "quotaExceeded",
  "rateLimitExceeded",
  "userRateLimitExceeded",
]);

function read<T>(schema: z.ZodType<T>, text: string): T | null {
  try {
    return schema.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}

const ok = (status: number) => status >= 200 && status < 300;

const endpointsOf = (provider: LoginProvider) => ({
  issuer: provider.issuer,
  authorizationEndpoint: provider.authorizationEndpoint,
  tokenEndpoint: provider.tokenEndpoint,
  jwksUri: provider.jwksUri,
  userinfoEndpoint: provider.userinfoEndpoint,
  signingAlgs: provider.signingAlgs,
  tokenAuthMethods: [provider.tokenAuthMethod],
  issParameterRequired: provider.issParameterRequired,
  pkceAdvertised: true,
});

export function createGoogleDirectory(deps: {
  /** The console's origin; the redirect URI is the sign-in's, built on it. */
  consoleOrigin: string | null;
  request?: ProviderRequest;
}) {
  const request = deps.request ?? providerRequest;

  const clientOf = ({ provider, clientSecret }: Client) => ({
    clientId: provider.clientId ?? "",
    clientSecret,
    tokenAuthMethod: provider.tokenAuthMethod,
    redirectUri: providerRedirectUri(deps.consoleOrigin ?? "", provider.id),
  });

  /** One page of accounts, or why Google did not give it. */
  async function page(accessToken: string, query: Record<string, string>) {
    const { status, text } = await request(
      `${USERS_URL}?${new URLSearchParams({ customer: "my_customer", ...query })}`,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: "application/json",
        },
      },
      POLICY,
    );
    if (!ok(status)) {
      const [said] = read(refusalSchema, text)?.error.errors ?? [];
      return { status, said: said?.reason ?? `status_${status}` };
    }
    return read(usersSchema, text) ?? { status, said: "malformed" };
  }

  async function accessTokenOf(
    client: Client,
    refreshToken: string,
  ): Promise<string | Unread> {
    const { provider, clientSecret } = client;
    const { status, text } = await request(
      provider.tokenEndpoint,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: refreshToken,
          client_id: provider.clientId ?? "",
          client_secret: clientSecret,
        }).toString(),
      },
      POLICY,
    );
    const token = ok(status) ? read(tokensSchema, text)?.access_token : null;
    if (token) return token;
    return {
      unread: [400, 401, 403].includes(status) ? "refused" : "unreachable",
      said: `token_status_${status}`,
    };
  }

  return {
    /** The request for an administrator's consent, apart from any sign-in. */
    askConsent: (client: Client) =>
      startFlow({
        endpoints: endpointsOf(client.provider),
        client: clientOf(client),
        extraParams: {
          scope: `openid email ${DIRECTORY_SCOPE}`,
          access_type: "offline",
          // Without it Google gives a lasting token only the first time.
          prompt: "consent",
        },
      }),

    /**
     * Whose consent it is, of which company, and the token it lasts by, once it was seen to read
     * the accounts. Throws `consentRefused` or OidcUnavailableError.
     */
    async takeConsent(
      client: Client,
      answer: {
        code: string;
        responseIssuer: string | undefined;
        nonce: string;
        verifier: string;
      },
    ): Promise<{
      companyId: string;
      accountEmail: string;
      refreshToken: string;
    }> {
      const { provider } = client;
      // A sign-in has no use for the tokens beside the id_token, so they are
      // read off the exchange here.
      let exchanged = "";
      const { responseIssuer, ...proof } = answer;
      const { email } = await finishFlow({
        ...proof,
        endpoints: endpointsOf(provider),
        client: clientOf(client),
        issuers: tokenIssuers(provider.issuer),
        ...(responseIssuer === undefined ? {} : { responseIssuer }),
        requireVerifiedEmail: true,
        policy: POLICY,
        now: Date.now,
        request: async (url, init, policy) => {
          const response = await request(url, init, policy);
          if (url === provider.tokenEndpoint) exchanged = response.text;
          return response;
        },
      }).catch((error) => {
        throw error instanceof OidcRejectedError
          ? consentRefused("consent_not_proven")
          : error;
      });
      const tokens = read(tokensSchema, exchanged);
      if (!tokens?.scope.split(" ").includes(DIRECTORY_SCOPE)) {
        throw consentRefused("permission_missing");
      }
      if (email === null || tokens.refresh_token === undefined) {
        throw consentRefused("consent_not_lasting");
      }
      const first = await page(tokens.access_token, { maxResults: "1" });
      if ("said" in first) {
        if (first.status !== 403 || WAIT_REASONS.has(first.said)) {
          throw new OidcUnavailableError("unreachable", first.said);
        }
        throw consentRefused(
          first.said === "accessNotConfigured"
            ? "admin_api_off"
            : "not_an_administrator",
        );
      }
      const companyId = first.users[0]?.customerId;
      if (companyId === undefined) {
        throw new OidcUnavailableError("unreachable", "no_customer_id");
      }
      return {
        companyId,
        accountEmail: email,
        refreshToken: tokens.refresh_token,
      };
    },

    /** Every account, those deleted lately too, or why not all were read. */
    async accounts(
      client: Client,
      refreshToken: string,
    ): Promise<GoogleAccount[] | Unread> {
      const accessToken = await accessTokenOf(client, refreshToken);
      if (typeof accessToken !== "string") return accessToken;
      const all: GoogleAccount[] = [];
      for (const deleted of [false, true]) {
        let pageToken: string | undefined;
        do {
          const answer = await page(accessToken, {
            maxResults: "500",
            showDeleted: String(deleted),
            fields:
              "nextPageToken,users(id,primaryEmail,aliases,suspended,archived)",
            ...(pageToken && { pageToken }),
          });
          if ("said" in answer) {
            const refused =
              [401, 403].includes(answer.status) &&
              !WAIT_REASONS.has(answer.said);
            return {
              unread: refused ? "refused" : "unreachable",
              said: answer.said,
            };
          }
          for (const user of answer.users) {
            all.push({
              id: user.id,
              addresses: [user.primaryEmail, ...user.aliases].map((address) =>
                address.toLowerCase(),
              ),
              active: !(deleted || user.suspended || user.archived),
              deleted,
            });
          }
          pageToken = answer.nextPageToken;
        } while (pageToken !== undefined);
      }
      return all;
    },
  };
}
export type GoogleDirectory = ReturnType<typeof createGoogleDirectory>;

/**
 * Asks Google about the accounts of every directory whose check is due, and
 * acts on what is still to be acted on of any provider's. One that could not
 * be read whole says nothing of anybody.
 */
export async function checkDirectories(deps: {
  store: Pick<
    LoginDirectoryStore,
    "claimCheck" | "heardAccounts" | "checkFailed" | "actOnNews"
  >;
  google: Pick<GoogleDirectory, "accounts">;
  logger: StructuredLogger;
}): Promise<void> {
  const { store, google, logger } = deps;
  // What goes wrong with one person or provider stops no other.
  const goOn = (providerId?: string) => (error: unknown) =>
    logger.warn("Sign-in providers' accounts were not followed", {
      ...(providerId && { provider_id: providerId }),
      error: String(error),
    });
  await store.actOnNews().catch(goOn());
  for (;;) {
    const due = await store.claimCheck().catch((error) => {
      goOn()(error);
      return null;
    });
    if (due === null) return;
    const { provider, companyId, clientSecret, refreshToken } = due;
    const heard =
      clientSecret === null || refreshToken === null
        ? ({ unread: "refused", said: "secret_unopened" } as const)
        : await google
            .accounts({ provider, clientSecret }, refreshToken)
            .catch((error) => ({
              unread: "unreachable" as const,
              said: String(error),
            }));
    if ("unread" in heard) {
      logger.warn("Google's accounts were not read", {
        provider_id: provider.id,
        reason: heard.said,
      });
      await store
        .checkFailed(provider.id, companyId, heard.unread)
        .catch(goOn(provider.id));
    } else {
      await store
        .heardAccounts(provider.id, companyId, heard)
        .catch(goOn(provider.id));
    }
  }
}
