import { logUncaught, shownText } from "@werft-ai/system/log-record";
import { DEFAULT_CREDENTIAL_PORT } from "./credential.ts";
import { proxyStderrLogger } from "./logger.ts";
import { DEFAULT_PROXY_PORT } from "./proxy.ts";

export type HealthVerdict =
  | { healthy: true }
  | { healthy: false; reason: string };

/**
 * The compose healthcheck: the proxy answers. With credential routes
 * configured, their listener has to answer too: workers reach their provider
 * and repository only through it.
 */
export async function checkHealth(options: {
  url: string;
  credentialUrl?: string;
}): Promise<HealthVerdict> {
  const proxy = await probe(options.url, "/healthz");
  if (!proxy.ok) return { healthy: false, reason: proxy.reason };
  if (options.credentialUrl !== undefined) {
    const credential = await probe(
      options.credentialUrl,
      "credential /healthz",
    );
    if (!credential.ok) return { healthy: false, reason: credential.reason };
  }
  return { healthy: true };
}

async function probe(
  url: string,
  label: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
    if (!response.ok) {
      return { ok: false, reason: `${label} answered ${response.status}` };
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: `${label} failed: ${String(error)}` };
  }
}

if (import.meta.main) {
  logUncaught(proxyStderrLogger(process.env).error);
  const port = process.env.EGRESS_PROXY_PORT ?? String(DEFAULT_PROXY_PORT);
  const credentialPort =
    process.env.EGRESS_CREDENTIAL_PORT ?? String(DEFAULT_CREDENTIAL_PORT);
  const verdict = await checkHealth({
    url: `http://127.0.0.1:${port}/healthz`,
    // The same switch main.ts uses to start the credential routes.
    ...(process.env.EGRESS_AUTHORIZER_URL
      ? { credentialUrl: `http://127.0.0.1:${credentialPort}/healthz` }
      : {}),
  });
  if (!verdict.healthy) {
    console.error(shownText(verdict.reason));
    process.exit(1);
  }
}
