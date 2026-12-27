import { i18n, messages } from "./i18n";
import { pickLanguageScript } from "./locale-script";
import { appName, basePath } from "./shared";

const titles = Object.fromEntries(
  i18n.languages.map((lang) => [
    lang,
    `${messages[lang].notFoundTitle} | ${appName}`,
  ]),
);

/**
 * Pages answers every unknown address with the one `404.html`, so the browser
 * picks the language: the address's own, else as for any address without one.
 * The theme follows the reader's choice on the other pages (next-themes).
 */
export const notFoundScript = `(() => {
  ${pickLanguageScript}
  const first = location.pathname.slice(${JSON.stringify(basePath)}.length).split("/")[1];
  if (languages.includes(first)) lang = first;
  const root = document.documentElement;
  root.lang = lang;
  const title = ${JSON.stringify(titles)}[lang];
  // React writes the page's own title again when it hydrates.
  const keep = () => {
    if (document.title !== title) document.title = title;
  };
  keep();
  new MutationObserver(keep).observe(document.head, { subtree: true, childList: true, characterData: true });
  try {
    const theme = localStorage.getItem("theme");
    if (theme === "light" || theme === "dark") {
      root.dataset.theme = theme;
      root.classList.add(theme);
    }
  } catch {}
})();`;
