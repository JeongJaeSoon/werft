import { i18n, localeNames } from "@/lib/i18n";
import { pickLanguageScript } from "@/lib/locale-script";
import { appName, basePath } from "@/lib/shared";

// A path without a language picks one in the browser and keeps the rest of the
// path, query and hash.
const script = `(() => {
  ${pickLanguageScript}
  const base = ${JSON.stringify(basePath)};
  const rest = location.pathname.slice(base.length);
  location.replace(base + "/" + lang + rest + location.search + location.hash);
})();`;

/** Without JavaScript the script never runs; the links still lead on. */
export function LocaleRedirect({ path }: { path: string }) {
  return (
    <main className="mx-auto flex max-w-md flex-col gap-3 p-8">
      {/* biome-ignore lint/security/noDangerouslySetInnerHtml: a constant built above, no user input */}
      <script dangerouslySetInnerHTML={{ __html: script }} />
      <p className="font-medium">{appName}</p>
      {i18n.languages.map((lang) => (
        <a
          key={lang}
          href={`${basePath}/${lang}${path}`}
          lang={lang}
          className="text-fd-primary underline"
        >
          {localeNames[lang]}
        </a>
      ))}
    </main>
  );
}
