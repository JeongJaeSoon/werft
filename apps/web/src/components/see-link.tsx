import type { ReactNode } from "react";
import { useI18n } from "../i18n/i18n.tsx";

/** A link as a sentence of its own, where more words follow on its line. */
export function SeeLink({ children }: { readonly children: ReactNode }) {
  const [before, after] = useI18n().t("common.see").split("{link}");
  return (
    <>
      {before}
      {children}
      {after}
    </>
  );
}
