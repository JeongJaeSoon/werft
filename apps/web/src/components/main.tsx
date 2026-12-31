import type { ReactNode } from "react";

export const MAIN_CONTENT_ID = "main";

export function Main({
  className,
  phoneTitled = false,
  children,
}: {
  readonly className: string;
  /** The phone's top line says the page's title (styles.css). */
  readonly phoneTitled?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <main
      id={MAIN_CONTENT_ID}
      data-phone-titled={phoneTitled || undefined}
      className={className}
      tabIndex={-1}
    >
      {children}
    </main>
  );
}
