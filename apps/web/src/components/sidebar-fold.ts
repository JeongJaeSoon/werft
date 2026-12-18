import { APP_NAV_BESIDE, APP_NAV_ROOMY, useMediaQuery } from "@werft-ai/ui";
import { useSyncExternalStore } from "react";

export const SIDEBAR_FOLD_STORAGE_KEY = "ap.sidebar";

const listeners = new Set<() => void>();
// Set only while storage refuses the write, so the button still folds this
// page. It goes before what is stored: a refused write leaves the old choice
// there.
let unsaved: boolean | undefined;

function chosen(): boolean {
  if (unsaved !== undefined) return unsaved;
  try {
    return (
      globalThis.localStorage?.getItem(SIDEBAR_FOLD_STORAGE_KEY) === "folded"
    );
  } catch {
    // Storage can be blocked for reading too; the sidebar then starts open.
    return false;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function choose(folded: boolean) {
  try {
    globalThis.localStorage?.setItem(
      SIDEBAR_FOLD_STORAGE_KEY,
      folded ? "folded" : "open",
    );
    unsaved = undefined;
  } catch {
    unsaved = folded;
  }
  for (const listener of listeners) listener();
}

/**
 * Whether the sidebar is folded to its icons. Where the open sidebar fits it
 * is the person's choice, kept in this browser. Narrower, beside the page, it
 * is folded with no way to open it (`onCollapsedChange` left out draws no fold
 * button). Where it is not beside the page it is the menu under its button
 * and never folds.
 */
export function useSidebarFold(): {
  readonly collapsed: boolean;
  readonly onCollapsedChange: ((collapsed: boolean) => void) | undefined;
} {
  const beside = useMediaQuery(APP_NAV_BESIDE, true);
  const roomy = useMediaQuery(APP_NAV_ROOMY, true);
  const folded = useSyncExternalStore(subscribe, chosen, () => false);
  return {
    collapsed: beside && (!roomy || folded),
    onCollapsedChange: roomy ? choose : undefined,
  };
}
