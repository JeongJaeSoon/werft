import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";

export const EGO_LITE = "/Applications/ego lite.app/Contents/MacOS/ego lite";

// The browser executable a script should launch: the path it was given, else
// ego lite when installed, else undefined, which means Playwright's own
// chromium (what CI has). No branch reaches an installed Chrome.
export function pickBrowserPath(given, exists = existsSync) {
  if (given) return given;
  return exists(EGO_LITE) ? EGO_LITE : undefined;
}

// The argument every launch passes: ego lite registers a service under this
// name, and two that share one are in each other's way, the person's own
// browser included. Chromium ignores a switch it does not know.
export const egoServerName = () => `--ego-server-name=werft-${randomUUID()}`;

// For a caller that spawns the binary itself and so needs a concrete path.
export async function browserToSpawn(given) {
  const picked = pickBrowserPath(given);
  if (picked) return picked;
  const { chromium } = await import("playwright-core");
  return chromium.executablePath();
}
