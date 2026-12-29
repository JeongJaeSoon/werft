import { createContext, type ReactNode, useContext } from "react";

/**
 * The words the page's own title, or its open tab, already says. A section of
 * that very title keeps it for screen readers alone.
 */
export const PageSaysContext = createContext<string | null>(null);

export const usePageSays = (title: ReactNode): boolean => {
  const said = useContext(PageSaysContext);
  return said !== null && said === title;
};
