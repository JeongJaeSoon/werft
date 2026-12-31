import { createContext, type JSX, type ReactNode, useContext } from "react";
import { createPortal } from "react-dom";

/**
 * Where a phone's frame takes what a page has: its title and its actions on the
 * line on top, its tabs right under that line. Null from md, where the page
 * draws them itself. So the title and the tabs stand at one height on every
 * page, whatever else the page says.
 */
export interface PhonePlaces {
  /** Null while the line says the title by itself. */
  readonly title: HTMLElement | null;
  /** A quiet line under the title, still on that line. */
  readonly under: HTMLElement | null;
  readonly actions: HTMLElement | null;
  readonly tabs: HTMLElement | null;
}

const PhonePlacesContext = createContext<PhonePlaces | null>(null);

export const PhonePlacesProvider = PhonePlacesContext.Provider;

export function usePhonePlaces(): PhonePlaces | null {
  return useContext(PhonePlacesContext);
}

/** What a window holds is the window's, not the page's under it. */
export function OwnPlaces({
  children,
}: {
  readonly children?: ReactNode;
}): JSX.Element {
  return (
    <PhonePlacesContext.Provider value={null}>
      {children}
    </PhonePlacesContext.Provider>
  );
}

/** A page's row of tabs: under the phone's line on top, else where it stands. */
export function PageTabs({
  own = false,
  children,
}: {
  /** The row chooses between a page's parts, not between its tabs. */
  readonly own?: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const place = usePhonePlaces()?.tabs;
  return place && !own ? createPortal(children, place) : children;
}
