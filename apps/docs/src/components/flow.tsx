import type { ReactNode } from "react";

/** An ordered list drawn as steps, with an arrow from each to the next. */
export function Flow({ children }: { children: ReactNode }) {
  return <div className="flow">{children}</div>;
}
