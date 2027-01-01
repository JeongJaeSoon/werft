import { useLocation } from "@tanstack/react-router";
import { createContext, type ReactNode, useContext, useState } from "react";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The address of the list a thread was opened from. */
    readonly listBefore?: string;
  }
}

/** The pages that list sessions, one of them under each agent. */
const LISTS =
  /^\/(?:inbox|my-sessions|sessions(?:\/(?:hidden|cleanups))?|agents\/[^/]+(?:\/routines\/[^/]+)?)\/?$/;

/** What is open over a list, which a way back to the list leaves closed. */
const OVER_A_LIST = ["session", "panel"];

/** Exported for its test. */
export function listAt(href: string): string | null {
  const { pathname, searchParams } = new URL(href, "http://list");
  if (!LISTS.test(pathname)) return null;
  for (const name of OVER_A_LIST) searchParams.delete(name);
  const search = searchParams.toString();
  return search === "" ? pathname : `${pathname}?${search}`;
}

const Before = createContext<string | null>(null);

/** Knows the page shown before this one, for a session's address to say where it was opened from. */
export function ListBeforeProvider({
  children,
}: {
  readonly children: ReactNode;
}) {
  const href = useLocation({ select: (location) => location.href });
  const [trail, setTrail] = useState({ here: href, before: "" });
  if (trail.here !== href) setTrail({ here: href, before: trail.here });
  return (
    <Before.Provider value={trail.before === "" ? null : listAt(trail.before)}>
      {children}
    </Before.Provider>
  );
}

/** The list this page was opened from; null when it was opened otherwise. */
export const useListBefore = (): string | null => useContext(Before);
