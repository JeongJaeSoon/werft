import { type Tracer, tracedFetch } from "@werft-ai/observability";
import { createProviderRequest } from "../api/oidc/provider-http.ts";

/**
 * What the API role's GitHub, Slack Web API and OIDC calls send through: each
 * draws a CLIENT span under the request or loop that made it.
 */
export function wireOutbound(tracer: Tracer, slackApiUrl: string) {
  const send = tracedFetch(tracer, fetch);
  return {
    fetch: send,
    slack: { apiUrl: slackApiUrl, fetch: send },
    oidc: { request: createProviderRequest({ fetch: send }) },
  };
}
