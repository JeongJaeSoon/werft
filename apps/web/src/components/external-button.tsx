import { Button, Link } from "@werft-ai/ui";
import { ArrowUpRight } from "lucide-react";
import { useI18n } from "../i18n/i18n.tsx";

/** A button to a page outside Werft. */
export function ExternalButton({
  href,
  text,
}: {
  readonly href: string;
  readonly text: string;
}) {
  const { t } = useI18n();
  return (
    <Button asChild variant="outline" size="sm">
      <Link
        href={href}
        target="_blank"
        newTabLabel={t("github.newTab")}
        className="text-foreground hover:no-underline"
      >
        {text}
        <ArrowUpRight aria-hidden="true" className="size-3.5" />
      </Link>
    </Button>
  );
}
