import { i18n, localeStorageKey } from "./i18n";

/**
 * Inline-script statements that leave `lang` set for an address without a
 * language: the stored choice, then the browser's languages, then Korean. A
 * static export has no server to read Accept-Language.
 */
export const pickLanguageScript = `const languages = ${JSON.stringify(i18n.languages)};
  let lang;
  try {
    lang = localStorage.getItem(${JSON.stringify(localeStorageKey)});
  } catch {}
  if (!languages.includes(lang)) {
    const preferred = navigator.languages?.length ? navigator.languages : [navigator.language ?? ""];
    lang = preferred.map((tag) => tag.toLowerCase().split("-")[0]).find((tag) => languages.includes(tag)) ?? ${JSON.stringify(i18n.defaultLanguage)};
  }`;
