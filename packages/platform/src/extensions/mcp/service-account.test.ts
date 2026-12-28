import { expect, test } from "bun:test";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import type { WorkspaceMcpOAuthPin } from "../ports/workspace-mcp-store.ts";
import { WorkspaceMcpRemoteError } from "./remote.ts";
import { serviceAccountTokens } from "./service-account.ts";

const ASKED = "drive.read drive.write";
const PIN: WorkspaceMcpOAuthPin = {
  issuer: "https://auth.example.com",
  authorizationEndpoint: "https://auth.example.com/authorize",
  tokenEndpoint: "https://auth.example.com/token",
  revocationEndpoint: null,
  registrationEndpoint: null,
  resource: "https://mcp.example.com/mcp",
  scope: ASKED,
  issParameterSupported: false,
  tokenEndpointAuthMethods: ["client_secret_post"],
  client: null,
};

/** The scope of the token, or why there is none, when the server says `scope`. */
async function granted(scope: string | undefined): Promise<string | null> {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const answer = {
    access_token: randomUUID(),
    token_type: "Bearer",
    expires_in: 3600,
    refresh_token: randomUUID(),
    ...(scope === undefined ? {} : { scope }),
  };
  try {
    const tokens = await serviceAccountTokens(
      {
        http: async () => ({
          status: 200,
          headers: new Headers({ "content-type": "application/json" }),
          text: JSON.stringify(answer),
        }),
        allowsUrl: () => true,
      },
      {
        pin: PIN,
        key: {
          email: "robot@example.com",
          keyId: randomUUID(),
          privateKey: String(
            privateKey.export({ type: "pkcs8", format: "pem" }),
          ),
        },
        now: new Date(),
      },
    );
    expect(tokens.refreshToken).toBeNull();
    return tokens.scope;
  } catch (error) {
    if (error instanceof WorkspaceMcpRemoteError) return error.reason;
    throw error;
  }
}

test("a token is taken for the scope asked for or less, and refused for more", async () => {
  expect(await granted(undefined)).toBe(ASKED);
  expect(await granted(ASKED)).toBe(ASKED);
  expect(await granted("drive.read")).toBe("drive.read");
  expect(await granted(`${ASKED} mail.read`)).toBe("scope_widened");
});
