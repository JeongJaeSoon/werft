import { type ProxyRefusal, proxyRefusalText } from "@werft-ai/platform";

// The page's anchors are its Korean headings in every language.
const UPGRADE_ORDER_DOC =
  "https://jeongjaesoon.github.io/werft/en/run-server/self-hosting/upgrade-compose/#2-control-host--egress-proxy--worker-%EC%88%9C%EC%84%9C";

/** The proxy refusal's line, pointing at the order the components are upgraded in. */
export function proxyRefusalNotice(refusal: ProxyRefusal): string {
  return `${proxyRefusalText(refusal)} See ${UPGRADE_ORDER_DOC}`;
}
