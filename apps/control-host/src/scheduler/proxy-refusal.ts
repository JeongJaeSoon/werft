import { type ProxyRefusal, proxyRefusalText } from "@werft-ai/platform";

const GATEWAY_PORT_DOC =
  "https://jeongjaesoon.github.io/werft/en/run-server/self-hosting/upgrade-compose/#the-release-that-moves-the-worker-gateway-to-port-3200";

/** The proxy refusal's line, pointing at the upgrade that moved the gateway port. */
export function proxyRefusalNotice(refusal: ProxyRefusal): string {
  return `${proxyRefusalText(refusal)} See ${GATEWAY_PORT_DOC}`;
}
