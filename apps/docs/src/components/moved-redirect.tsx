import { type Locale, messages } from "@/lib/i18n";
import { type Move, movedHref } from "@/lib/redirects";

/** The old page of a moved one: the script follows the old fragment's own target. */
export function MovedRedirect({ move, lang }: { move: Move; lang: Locale }) {
  const to = movedHref(move.to, lang);
  const anchors = Object.fromEntries(
    Object.entries(move.anchors).map(([id, target]) => [
      id,
      movedHref(target, lang),
    ]),
  );
  // `<` is escaped so no value can close the script element.
  const data = JSON.stringify({ to, anchors }).replace(/</g, "\\u003c");
  const script = `(() => {
  const { to, anchors } = ${data};
  let id = location.hash.slice(1);
  try { id = decodeURIComponent(id); } catch {}
  location.replace(anchors[id] ?? (to.includes("#") ? to : to + location.hash));
})();`;
  return (
    <main className="mx-auto flex max-w-md flex-col gap-3 p-8">
      {/* biome-ignore lint/security/noDangerouslySetInnerHtml: built above from redirects.json, no user input */}
      <script dangerouslySetInnerHTML={{ __html: script }} />
      <p>{messages[lang].moved}</p>
      <a href={to} className="text-fd-primary underline">
        {to}
      </a>
    </main>
  );
}
