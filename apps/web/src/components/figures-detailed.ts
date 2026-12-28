import { useState } from "react";

export const FIGURES_DETAILED_STORAGE_KEY = "ap.modelCallFigures";

function stored(): boolean {
  try {
    return (
      globalThis.localStorage?.getItem(FIGURES_DETAILED_STORAGE_KEY) ===
      "detailed"
    );
  } catch {
    // Storage can be blocked for reading; the figures then start as one line.
    return false;
  }
}

/** Whether the model calls' figures show what they are made of, kept in this browser. */
export function useFiguresDetailed(): [boolean, (detailed: boolean) => void] {
  const [detailed, setDetailed] = useState(stored);
  return [
    detailed,
    (next) => {
      setDetailed(next);
      try {
        globalThis.localStorage?.setItem(
          FIGURES_DETAILED_STORAGE_KEY,
          next ? "detailed" : "simple",
        );
      } catch {
        // A refused write leaves the choice to this page.
      }
    },
  ];
}
