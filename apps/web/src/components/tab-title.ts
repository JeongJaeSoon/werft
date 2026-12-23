import { useEffect } from "react";
import { useI18n } from "../i18n/i18n.tsx";

/**
 * Names the browser tab after the screen's h1, or after its `data-page-name`
 * part where the h1 holds more than the name. `fallback` stands in while the
 * screen has no h1 yet; without one the tab keeps its name until there is one.
 */
export function useTabTitle(fallback?: string) {
  const { t } = useI18n();
  const app = t("common.appName");
  useEffect(() => {
    const apply = () => {
      const heading = document.querySelector("h1");
      const name = heading
        ? (heading.querySelector("[data-page-name]") ?? heading).textContent
        : fallback;
      if (name) document.title = `${name} · ${app}`;
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => observer.disconnect();
  }, [app, fallback]);
}
