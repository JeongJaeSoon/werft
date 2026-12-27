import { useEffect, useState } from "react";

const SEEN_KEY = "ap.session-seen";
const AWAY_MS = 60 * 60 * 1000;
const STILL_HERE_MS = 60 * 1000;
/** The sessions kept: the ones looked at last. */
const SEEN_KEPT = 200;

/**
 * Whether this browser had not shown the session for an hour, or ever, and
 * that it shows it now. Blocked storage reads as never.
 */
function lookedAt(id: string): boolean {
  const now = Date.now();
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "{}");
    const seen = new Map<string, unknown>(
      Object.entries(typeof stored === "object" && stored ? stored : {}),
    );
    const last = seen.get(id);
    seen.delete(id);
    seen.set(id, now);
    localStorage.setItem(
      SEEN_KEY,
      JSON.stringify(Object.fromEntries([...seen].slice(-SEEN_KEPT))),
    );
    return typeof last !== "number" || now - last > AWAY_MS;
  } catch {
    return true;
  }
}

/** Whether the viewer came back to the session after long away from it. */
export function useBackAfterLong(id: string): boolean {
  const [back, setBack] = useState<string | null>(null);
  useEffect(() => {
    const look = () => {
      if (document.visibilityState === "visible" && lookedAt(id)) setBack(id);
    };
    look();
    const timer = setInterval(look, STILL_HERE_MS);
    document.addEventListener("visibilitychange", look);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", look);
    };
  }, [id]);
  return back === id;
}
