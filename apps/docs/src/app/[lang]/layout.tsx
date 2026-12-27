import type { Metadata } from "next";
import type { ReactNode } from "react";
import { SiteDocsLayout } from "@/components/docs-layout";
import { Provider } from "@/components/provider";
import { isLocale, messages } from "@/lib/i18n";
import { appName } from "@/lib/shared";
import { siteMetadata } from "@/lib/site-metadata";
import "../global.css";

interface Props {
  children: ReactNode;
  params: Promise<{ lang: string }>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { lang } = await params;
  const { siteTitle, siteDescription } = messages[isLocale(lang) ? lang : "ko"];
  return {
    ...siteMetadata,
    title: { template: `%s | ${appName}`, default: siteTitle },
    description: siteDescription,
  };
}

export default async function Layout({ children, params }: Props) {
  const { lang } = await params;
  // A pre-i18n URL such as /sessions/start: the page only redirects.
  if (!isLocale(lang)) {
    return (
      <html lang="ko">
        <body>{children}</body>
      </html>
    );
  }

  return (
    <html lang={lang} suppressHydrationWarning>
      <body className="flex min-h-screen flex-col">
        <Provider lang={lang}>
          <SiteDocsLayout lang={lang}>{children}</SiteDocsLayout>
        </Provider>
      </body>
    </html>
  );
}
