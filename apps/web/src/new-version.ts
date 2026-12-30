import type { WEB_BUILD_META_NAME } from "@werft-ai/contracts";

// Spelled again because the web takes only types from contracts.
const metaName: typeof WEB_BUILD_META_NAME = "werft-build";

/** The build this page was loaded from; null outside a built console. */
export const ownBuild = () =>
  document.querySelector(`meta[name="${metaName}"]`)?.getAttribute("content") ??
  null;

/**
 * Whether a server's console is a later one than this page. While an upgrade
 * is under way old and new servers answer in turn, so a different build alone
 * does not say which of the two is new. The same console built twice has two
 * times and one digest.
 */
export function isLaterBuild(theirs: string, own: string): boolean {
  const [at, digest] = theirs.split("-");
  const [ownAt, ownDigest] = own.split("-");
  return digest !== ownDigest && Number(at) > Number(ownAt);
}

const REFRESHED_AT = "werft.refreshedAt";
/** An upgrade is over by then. */
const QUIET_MS = 5 * 60_000;

/** Whether this tab was just refreshed: an old server may have answered it. */
export function justRefreshed(): boolean {
  try {
    const at = Number(sessionStorage.getItem(REFRESHED_AT));
    return Date.now() - at < QUIET_MS;
  } catch {
    return false;
  }
}

export function refresh(): void {
  try {
    sessionStorage.setItem(REFRESHED_AT, String(Date.now()));
  } catch {
    // Storage off: the line may show once more during an upgrade.
  }
  window.location.reload();
}
