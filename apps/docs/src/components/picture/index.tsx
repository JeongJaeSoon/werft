import type { ReactNode } from "react";
import { i18n, type Locale, localizeHref } from "@/lib/i18n";
import { type PartId, partIds, partOf } from "@/lib/picture/parts";
import { source } from "@/lib/source";
import { ArtSprite } from "./art";
import { FlowPicture as Flow } from "./flow-picture";
import type { Pages } from "./panel";
import "./picture.css";
import { ServerMap as Servers } from "./server-map";

export function FlowPicture({ lang }: { lang: Locale }) {
  return (
    <>
      <ArtSprite />
      <Flow lang={lang} pages={pagesOf(lang)} />
    </>
  );
}

export function ServerMap({ lang }: { lang: Locale }) {
  return (
    <>
      <ArtSprite />
      <Servers lang={lang} pages={pagesOf(lang)} />
    </>
  );
}

function pagesOf(lang: Locale): Pages {
  return Object.fromEntries(
    partIds.flatMap((id): [PartId, { href: string; title: ReactNode }][] => {
      const { to } = partOf(id);
      return to
        ? [[id, { href: localizeHref(to, lang), title: titleOf(to, lang) }]]
        : [];
    }),
  );
}

/**
 * What the place calls itself. A translation keeps the Korean anchor but may
 * list the heading under its own, so the heading is found by its place.
 */
function titleOf(to: string, lang: Locale): ReactNode {
  const [path = "", anchor] = to.split("#");
  const slugs = path.split("/").filter(Boolean);
  const headings = (locale: Locale) => {
    const data = source.getPage(slugs, locale)?.data;
    return data && "toc" in data ? data.toc : [];
  };
  const at = headings(i18n.defaultLanguage).findIndex(
    ({ url }) => url === `#${anchor}`,
  );
  return at === -1
    ? source.getPage(slugs, lang)?.data.title
    : headings(lang)[at]?.title;
}
