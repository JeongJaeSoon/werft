import { Button } from "@werft-ai/ui";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { useI18n } from "../i18n/i18n.tsx";

/**
 * "끝난 것 3", closed at first, under a list of what is still open. Its
 * children mount, and so read, only once it is opened.
 */
export function EndedFold({
  count,
  children,
}: {
  readonly count: number;
  readonly children: ReactNode;
}) {
  const { t } = useI18n();
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Button
        type="button"
        variant="link"
        className="h-auto w-fit gap-1 px-0 py-0 text-foreground"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((was) => !was)}
      >
        <ChevronRight
          aria-hidden="true"
          data-open={open}
          className="size-4 text-muted-foreground transition-transform data-[open=true]:rotate-90 motion-reduce:transition-none"
        />
        {t("waits.ended")}
        <span className="text-subtle-foreground tabular-nums">{count}</span>
      </Button>
      {open ? <div id={id}>{children}</div> : null}
    </div>
  );
}
