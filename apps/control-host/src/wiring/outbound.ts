import { type Tracer, tracedFetch } from "@werft-ai/observability";
import { createProviderRequest } from "../api/oidc/provider-http.ts";
import { consoleOriginFrom, slackApiUrlFrom } from "../api/slack-config.ts";
import { createSlackOidcTransport } from "../api/slack-link.ts";

/**
 * What the API role's GitHub, Slack Web API and OIDC calls send through: each
 * draws a CLIENT span under the request or loop that made it. Each part is
 * what its caller takes as it stands, so the assembly only spreads it in.
 */
export function wireOutbound(
  tracer: Tracer,
  env: Record<string, string | undefined>,
) {
  const send = tracedFetch(tracer, fetch);
  const request = createProviderRequest({ fetch: send });
  const consoleOrigin = consoleOriginFrom(env);
  return {
    consoleOrigin,
    slack: { apiUrl: slackApiUrlFrom(env), fetch: send },
    github: { fetch: send },
    oidc: { consoleOrigin, request },
    slackLink: (issuer: string) => ({
      issuer,
      oidc: createSlackOidcTransport(issuer, { request }),
    }),
  };
}
