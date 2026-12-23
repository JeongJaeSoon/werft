import { Button } from "@werft-ai/ui/primitives";
import Link from "next/link";
import mascot from "@/images/werft-mascot-480.webp";
import { type Locale, localizeHref, messages } from "@/lib/i18n";

export function HomeHero({ lang }: { lang: Locale }) {
  return (
    <div
      lang={lang}
      className="not-prose mb-10 flex items-center gap-8 border-b pb-10 max-md:relative"
    >
      <div className="flex flex-1 flex-col items-start gap-4">
        <h1 className="text-3xl font-medium">Werft</h1>
        <p className="text-lg text-fd-muted-foreground">
          {messages[lang].homeLead}
        </p>
        <div className="flex flex-wrap gap-3">
          <Button asChild>
            <Link href={localizeHref("/getting-started/quickstart", lang)}>
              Quickstart
            </Link>
          </Button>
          <Button asChild variant="outline">
            <Link href={localizeHref("/sdk", lang)}>TypeScript SDK</Link>
          </Button>
        </div>
      </div>
      {/* On a phone it stands in the empty end of the title's line. */}
      <img
        src={mascot.src}
        alt=""
        width={mascot.width}
        height={mascot.height}
        className="size-60 shrink-0 max-md:absolute max-md:-top-6 max-md:right-0 max-md:size-16"
      />
    </div>
  );
}
