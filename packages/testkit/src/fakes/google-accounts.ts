import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  randomUUID,
  verify,
} from "node:crypto";
import { createFakeGoogleMcp, type FakeGoogleService } from "./google-mcp.ts";

const SCOPE = "https://www.googleapis.com/auth/drive";
const ISSUER = "https://accounts.google.com";
const TOKEN = "https://oauth2.googleapis.com/token";
const SERVICES: Record<string, FakeGoogleService> = {
  "drivemcp.googleapis.com": "drive",
  "docsmcp.googleapis.com": "docs",
  "sheetsmcp.googleapis.com": "sheets",
  "slidesmcp.googleapis.com": "slides",
};

type Grant = { account: string; until: number };

const claimsOf = (part: string | undefined) =>
  JSON.parse(Buffer.from(part ?? "", "base64url").toString()) as Record<
    string,
    unknown
  >;

/**
 * Google's sign-in, token endpoint and MCP servers together, as Werft meets
 * them: a person's sign-in gives a refresh token only when asked for one, a
 * service account signs its own requests, and an access token stands for an
 * hour of `now`. `fetch` answers every request, whatever host it names.
 */
export function createFakeGoogle({
  clientId,
  clientSecret,
  now = () => new Date(),
}: {
  clientId: string;
  clientSecret: string;
  now?: () => Date;
}) {
  const access = new Map<string, Grant>();
  const refresh = new Map<string, string>();
  const codes = new Map<string, { account: string; asked: URLSearchParams }>();
  const serviceAccounts = new Map<string, { kid: string; key: KeyObject }>();
  /** Accounts whose calls are refused, though the sign-in works. */
  const barred = new Set<string>();
  const tokenRequests: URLSearchParams[] = [];

  const accountOf = (bearer: string) => {
    const grant = access.get(bearer);
    return grant !== undefined && grant.until > now().getTime()
      ? grant.account
      : undefined;
  };
  const mcp = createFakeGoogleMcp({
    accepts: (bearer) => {
      const account = accountOf(bearer);
      return account !== undefined && !barred.has(account);
    },
    accountOf,
  });

  const refused = (error: string) => Response.json({ error }, { status: 400 });
  const issue = (account: string, more: Record<string, unknown> = {}) => {
    const issued = randomUUID();
    access.set(issued, { account, until: now().getTime() + 3_600_000 });
    return Response.json({
      access_token: issued,
      token_type: "Bearer",
      expires_in: 3600,
      ...more,
    });
  };

  const byAssertion = (assertion: string) => {
    const [head, body, signature] = assertion.split(".");
    const claims = claimsOf(body);
    const account = serviceAccounts.get(String(claims.iss));
    const at = Math.floor(now().getTime() / 1000);
    const good =
      account !== undefined &&
      claimsOf(head).kid === account.kid &&
      verify(
        "RSA-SHA256",
        Buffer.from(`${head}.${body}`),
        account.key,
        Buffer.from(signature ?? "", "base64url"),
      ) &&
      claims.aud === TOKEN &&
      claims.scope === SCOPE &&
      claims.sub === undefined &&
      Number(claims.iat) <= at &&
      Number(claims.exp) > at &&
      Number(claims.exp) - Number(claims.iat) <= 3600;
    return good ? issue(String(claims.iss)) : refused("invalid_grant");
  };

  const token = (form: URLSearchParams, basic: string | null) => {
    tokenRequests.push(form);
    const named = basic?.startsWith("Basic ")
      ? Buffer.from(basic.slice(6), "base64").toString()
      : `${form.get("client_id")}:${form.get("client_secret")}`;
    const grant = form.get("grant_type");
    if (grant === "urn:ietf:params:oauth:grant-type:jwt-bearer") {
      return byAssertion(form.get("assertion") ?? "");
    }
    if (named !== `${clientId}:${clientSecret}`) {
      return refused("invalid_client");
    }
    if (grant === "refresh_token") {
      const account = refresh.get(form.get("refresh_token") ?? "");
      return account === undefined
        ? refused("invalid_grant")
        : issue(account, { scope: SCOPE });
    }
    const code = codes.get(form.get("code") ?? "");
    codes.delete(form.get("code") ?? "");
    const challenge = createHash("sha256")
      .update(form.get("code_verifier") ?? "")
      .digest("base64url");
    if (
      code === undefined ||
      code.asked.get("code_challenge") !== challenge ||
      code.asked.get("redirect_uri") !== form.get("redirect_uri")
    ) {
      return refused("invalid_grant");
    }
    const offline =
      code.asked.get("access_type") === "offline" &&
      code.asked.get("prompt") === "consent";
    const renews = randomUUID();
    if (offline) refresh.set(renews, code.account);
    return issue(code.account, {
      scope: SCOPE,
      ...(offline ? { refresh_token: renews } : {}),
    });
  };

  return {
    ...mcp,
    tokenRequests,
    barred,
    /** What the browser comes back with once `account` agreed. */
    consent(authorizationUrl: string, account: string) {
      const { searchParams: asked } = new URL(authorizationUrl);
      if (asked.get("client_id") !== clientId || asked.get("scope") !== SCOPE) {
        throw new Error("Google would not show its consent screen");
      }
      const code = randomUUID();
      codes.set(code, { account, asked });
      return { code, state: asked.get("state") ?? "", iss: ISSUER };
    },
    /** A new service account; the text of the key file Google hands out. */
    serviceAccount(email: string): string {
      const { privateKey } = generateKeyPairSync("rsa", {
        modulusLength: 2048,
      });
      const kid = randomUUID();
      serviceAccounts.set(email, { kid, key: createPublicKey(privateKey) });
      return JSON.stringify({
        type: "service_account",
        project_id: "example",
        private_key_id: kid,
        private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
        client_email: email,
        token_uri: "https://elsewhere.example.com/token",
      });
    },
    /** Whether a sign-in of the account still renews itself. */
    standing: (account: string) => [...refresh.values()].includes(account),
    /** Ends what an account's sign-ins and keys gave, as its owner may. */
    revoke(account: string) {
      serviceAccounts.delete(account);
      for (const [value, { account: held }] of access) {
        if (held === account) access.delete(value);
      }
      for (const [value, held] of refresh) {
        if (held === account) refresh.delete(value);
      }
    },
    async fetch(request: Request): Promise<Response> {
      const url = new URL(request.url);
      const service = SERVICES[url.host];
      if (service !== undefined) {
        if (url.pathname === "/.well-known/oauth-protected-resource/mcp/v1") {
          return Response.json({
            resource: `${url.origin}/mcp/v1`,
            authorization_servers: [`${ISSUER}/`],
            scopes_supported: [SCOPE],
          });
        }
        if (url.pathname === "/mcp/v1") return mcp.handle(service, request);
      }
      if (url.href === `${ISSUER}/.well-known/oauth-authorization-server`) {
        return Response.json({
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}/o/oauth2/v2/auth`,
          token_endpoint: TOKEN,
          revocation_endpoint: "https://oauth2.googleapis.com/revoke",
          code_challenge_methods_supported: ["plain", "S256"],
          token_endpoint_auth_methods_supported: [
            "client_secret_post",
            "client_secret_basic",
          ],
          authorization_response_iss_parameter_supported: true,
        });
      }
      if (url.href === TOKEN) {
        return token(
          new URLSearchParams(await request.text()),
          request.headers.get("authorization"),
        );
      }
      if (url.href === "https://oauth2.googleapis.com/revoke") {
        const ended = new URLSearchParams(await request.text()).get("token");
        access.delete(ended ?? "");
        refresh.delete(ended ?? "");
        return Response.json({});
      }
      return new Response(null, { status: 404 });
    },
  };
}
