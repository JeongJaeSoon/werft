import { type Locale, messages } from "../lib/i18n";
import { type Move, movedHref } from "../lib/redirects";

function hrefs(anchors: Move["anchors"], lang: Locale) {
  return Object.fromEntries(
    Object.entries(anchors).map(([id, target]) => [
      id,
      movedHref(target, lang),
    ]),
  );
}

/** Reads `data` into `names`, then runs `body` with the old fragment as `id`. */
function FragmentScript(props: { names: string; data: object; body: string }) {
  // `<` is escaped so no value can close the script element.
  const data = JSON.stringify(props.data).replace(/</g, "\\u003c");
  const script = `(() => {
  const ${props.names} = ${data};
  let id = location.hash.slice(1);
  try { id = decodeURIComponent(id); } catch {}
  ${props.body}
})();`;
  // biome-ignore lint/security/noDangerouslySetInnerHtml: built above from redirects.json, no user input
  return <script dangerouslySetInnerHTML={{ __html: script }} />;
}

/** The old page of a moved one: the script follows the old fragment's own target. */
export function MovedRedirect({
  move,
  lang,
}: {
  move: Move & { to: string };
  lang: Locale;
}) {
  const to = movedHref(move.to, lang);
  return (
    <main className="mx-auto flex max-w-md flex-col gap-3 p-8">
      <FragmentScript
        names="{ to, anchors }"
        data={{ to, anchors: hrefs(move.anchors, lang) }}
        body={`location.replace(anchors[id] ?? (to.includes("#") ? to : to + location.hash));`}
      />
      <p>{messages[lang].moved}</p>
      <a href={to} className="text-fd-primary underline">
        {to}
      </a>
    </main>
  );
}

/** On a page that stays: sends only the fragments it gave away. */
export function AnchorRedirect({ move, lang }: { move: Move; lang: Locale }) {
  return (
    <FragmentScript
      names="{ anchors }"
      data={{ anchors: hrefs(move.anchors, lang) }}
      body="if (Object.hasOwn(anchors, id)) location.replace(anchors[id]);"
    />
  );
}
