import { buttonVariants } from "@werft-ai/ui/primitives";
import type { Metadata } from "next";
import face from "@/images/werft-face-64.webp";
import { i18n, messages } from "@/lib/i18n";
import { notFoundScript } from "@/lib/not-found-script";
import { appName, withBasePath } from "@/lib/shared";
import { siteMetadata } from "@/lib/site-metadata";
import "./global.css";

export const metadata: Metadata = {
  ...siteMetadata,
  title: `404 | ${appName}`,
};

// Every language is in the HTML; global.css leaves the one that the script
// puts on <html>. Without JavaScript all of them show.
export default function NotFound() {
  return (
    <main
      data-not-found
      className="mx-auto flex min-h-screen max-w-md flex-col items-start justify-center gap-6 p-8"
    >
      {/* biome-ignore lint/security/noDangerouslySetInnerHtml: built from constants, no user input */}
      <script dangerouslySetInnerHTML={{ __html: notFoundScript }} />
      <p className="flex items-center gap-2 text-xl font-medium">
        <img
          src={face.src}
          alt=""
          width={40}
          height={40}
          className="rounded-md"
        />
        {appName}
      </p>
      {i18n.languages.map((lang) => (
        // Korean breaks between words, not inside them.
        <div
          key={lang}
          lang={lang}
          className={`flex flex-col items-start gap-4 ${lang === "ko" ? "break-keep" : ""}`}
        >
          <h1 className="text-2xl font-medium md:text-3xl">
            {messages[lang].notFoundTitle}
          </h1>
          <p className="text-fd-muted-foreground">
            {messages[lang].notFoundLead}
          </p>
          {/* A plain link: the home page has a root layout of its own. */}
          <a href={withBasePath(`/${lang}/`)} className={buttonVariants()}>
            {messages[lang].notFoundHome}
          </a>
        </div>
      ))}
    </main>
  );
}
