import Link from "fumadocs-core/link";
import { flattenTree, type Root } from "fumadocs-core/page-tree";
import { Callout } from "fumadocs-ui/components/callout";
import {
  DocsBody,
  DocsDescription,
  DocsPage,
  DocsTitle,
  MarkdownCopyButton,
} from "fumadocs-ui/layouts/notebook/page";
import { createRelativeLink } from "fumadocs-ui/mdx";
import { UserCheck } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { ComponentType } from "react";
import { AccessPicker } from "@/components/access-picker";
import { OpenAPIPage } from "@/components/api-page";
import { ArtCard } from "@/components/art-card";
import { IsolationLevels } from "@/components/isolation-levels";
import { LocaleRedirect } from "@/components/locale-redirect";
import { getMDXComponents } from "@/components/mdx";
import { AnchorRedirect, MovedRedirect } from "@/components/moved-redirect";
import { FlowPicture, ServerMap } from "@/components/picture";
import mascot from "@/images/werft-mascot-480.webp";
import {
  i18n,
  isLocale,
  type Locale,
  localizeHref,
  messages,
} from "@/lib/i18n";
import { pageRoles } from "@/lib/page-roles";
import { checkMoves, moveAt, moves, slugsOf } from "@/lib/redirects";
import { getPageMarkdownUrl } from "@/lib/shared";
import { isUntranslated, source } from "@/lib/source";

interface Props {
  params: Promise<{ lang: string; slug?: string[] }>;
}

export default async function Page(props: Props) {
  const { lang, slug = [] } = await props.params;
  if (!isLocale(lang)) return <LocaleRedirect path={legacyPath(lang, slug)} />;
  const page = source.getPage(slug, lang);
  const move = moveAt(slug);
  if (!page) {
    if (move?.to)
      return <MovedRedirect move={{ ...move, to: move.to }} lang={lang} />;
    notFound();
  }

  // The generated reference is English in every language: the spec is.
  if (page.type === "openapi") {
    return (
      // The browser's tree has no operations until it loads them; the server's has.
      <DocsPage
        full
        footer={{ items: neighbours(source.getPageTree(lang), page.url) }}
      >
        <DocsTitle lang="en" className="font-medium">
          {page.data.title}
        </DocsTitle>
        {/* The operation repeats its description, rendered as Markdown. */}
        <DocsBody lang="en">
          <OpenAPIPage {...page.data.getOpenAPIPageProps()} />
        </DocsBody>
      </DocsPage>
    );
  }

  // A fallback page shows Korean text; screen readers need to know.
  const fallback = isUntranslated(page);
  const contentLang = fallback ? i18n.defaultLanguage : lang;
  const toc = fallback
    ? page.data.toc.map((item) => ({
        ...item,
        title: <span lang={contentLang}>{item.title}</span>,
      }))
    : page.data.toc;

  const MDX = page.data.body;
  const isHome = page.slugs.length === 0;
  const roles = pageRoles[page.slugs.join("/")];
  return (
    <DocsPage
      toc={toc}
      full={page.data.full ?? isHome}
      footer={{ items: neighbours(source.getPageTree(lang), page.url) }}
    >
      {isHome ? null : (
        <>
          <DocsTitle lang={contentLang} className="font-medium">
            {page.data.title}
          </DocsTitle>
          <DocsDescription className="mb-0" lang={contentLang}>
            {page.data.description}
          </DocsDescription>
          {roles ? (
            <p className="page-roles">
              <UserCheck aria-hidden />
              <span>
                {roles[lang]}{" "}
                <Link href={localizeHref("/roles-and-permissions", lang)}>
                  {source.getPage(["roles-and-permissions"], lang)?.data.title}
                </Link>
              </span>
            </p>
          ) : null}
          <div className="flex flex-row items-center gap-2 border-b pb-6">
            <MarkdownCopyButton markdownUrl={getPageMarkdownUrl(page).url} />
          </div>
        </>
      )}
      <DocsBody>
        {move ? <AnchorRedirect move={move} lang={lang} /> : null}
        {fallback ? (
          <Callout type="info">{messages[lang].untranslated}</Callout>
        ) : null}
        {isHome ? (
          // On a phone it stands in the empty end of the title's line.
          <img
            src={mascot.src}
            alt=""
            width={mascot.width}
            height={mascot.height}
            className="not-prose float-right ml-4 size-36 max-md:-mt-2 max-md:ml-2 max-md:size-12"
          />
        ) : null}
        <div lang={contentLang}>
          <MDX
            components={getMDXComponents({
              a: createRelativeLink(source, page, localized(Link, lang)),
              Card: localized(ArtCard, lang),
              AccessPicker: inLanguage(AccessPicker, lang),
              FlowPicture: inLanguage(FlowPicture, lang),
              IsolationLevels: inLanguage(IsolationLevels, lang),
              ServerMap: inLanguage(ServerMap, lang),
            })}
          />
        </div>
      </DocsBody>
    </DocsPage>
  );
}

function localized<P extends { href?: string }>(
  Component: ComponentType<P>,
  lang: Locale,
) {
  return function Localized(props: P) {
    return (
      <Component
        {...props}
        href={props.href && localizeHref(props.href, lang)}
      />
    );
  };
}

function inLanguage(Component: ComponentType<{ lang: Locale }>, lang: Locale) {
  return function InLanguage() {
    return <Component lang={lang} />;
  };
}

/**
 * Previous and next pages over the whole tree. External links such as the
 * Scalar reference are not pages, so they are skipped.
 */
function neighbours(tree: Root, url: string) {
  const items = flattenTree(tree.children).filter((item) => !item.external);
  const index = items.findIndex((item) => item.url === url);
  if (index === -1) return {};
  return { previous: items[index - 1], next: items[index + 1] };
}

/** `/sessions/start/` as it was before languages, from its `[lang]` and slug. */
function legacyPath(first: string, rest: string[]): string {
  return `/${[first, ...rest].join("/")}/`;
}

export function generateStaticParams() {
  checkMoves((slugs) => {
    if (!source.getPage(slugs, i18n.defaultLanguage)) return undefined;
    return i18n.languages.flatMap((lang) => {
      const data = source.getPage(slugs, lang)?.data;
      return data && "toc" in data
        ? data.toc.map((item) => item.url.slice(1))
        : [];
    });
  });
  // An entry without `to` is a page that stays; it is generated as one.
  const moved = [...moves]
    .filter(([, move]) => move.to !== undefined)
    .map(([from]) => slugsOf(from));
  const legacy = [
    ...source.getPages(i18n.defaultLanguage).map((page) => page.slugs),
    ...moved,
  ]
    .filter((slugs) => slugs.length > 0)
    .map(([first, ...rest]) => ({ lang: first, slug: rest }));
  return [
    ...source.generateParams(),
    ...i18n.languages.flatMap((lang) => moved.map((slug) => ({ lang, slug }))),
    ...legacy,
  ];
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { lang, slug } = await props.params;
  if (!isLocale(lang)) return { robots: { index: false } };
  const page = source.getPage(slug, lang);
  if (!page) {
    if (moveAt(slug ?? []))
      return { title: messages[lang].moved, robots: { index: false } };
    notFound();
  }
  return { title: page.data.title, description: page.data.description };
}
