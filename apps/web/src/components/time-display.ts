import type { TimeDisplay } from "@werft-ai/ui";
import { useSyncExternalStore } from "react";

export const TIME_DISPLAYS = ["relative", "absolute"] as const;
export const TIME_DISPLAY_STORAGE_KEY = "ap.time-display";
const DEFAULT: TimeDisplay = "relative";

// Set only while storage is blocked: the choice then lasts for this page.
let unsaved: TimeDisplay | undefined;
const listeners = new Set<() => void>();

function chosen(): TimeDisplay {
  if (unsaved) return unsaved;
  try {
    const stored = globalThis.localStorage?.getItem(TIME_DISPLAY_STORAGE_KEY);
    return TIME_DISPLAYS.find((value) => value === stored) ?? DEFAULT;
  } catch {
    return DEFAULT;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** How this browser shows the times in tables and lists. */
export function useTimeDisplay(): TimeDisplay {
  return useSyncExternalStore(subscribe, chosen, () => DEFAULT);
}

export function chooseTimeDisplay(value: TimeDisplay) {
  try {
    globalThis.localStorage.setItem(TIME_DISPLAY_STORAGE_KEY, value);
    unsaved = undefined;
  } catch {
    unsaved = value;
  }
  for (const listener of listeners) listener();
}
