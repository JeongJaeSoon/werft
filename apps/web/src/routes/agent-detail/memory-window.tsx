import {
  APP_NAV_BESIDE,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  Sheet,
  SheetContent,
  useMediaQuery,
} from "@werft-ai/ui";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { useI18n } from "../../i18n/i18n.tsx";

/** A window over the memory page: a dialog, or a sheet on a phone. */
export function MemoryWindow({
  title,
  closable,
  sheetCloses = false,
  onClose,
  returnFocus,
  children,
}: {
  readonly title: string;
  /** Off while something asked for in it is being done. */
  readonly closable: boolean;
  /** For a window with no cancel button of its own. */
  readonly sheetCloses?: boolean;
  readonly onClose: () => void;
  readonly returnFocus?: (event: Event) => void;
  readonly children: ReactNode;
}) {
  const { t } = useI18n();
  const phone = !useMediaQuery(APP_NAV_BESIDE, true);
  const onOpenChange = (open: boolean) => {
    if (!open && closable) onClose();
  };
  if (phone) {
    return (
      <Sheet open onOpenChange={onOpenChange}>
        <SheetContent
          title={title}
          closeLabel={t("common.close")}
          closeButton={sheetCloses}
          onCloseAutoFocus={returnFocus}
        >
          {children}
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        onCloseAutoFocus={returnFocus}
        className="max-h-[calc(100dvh-var(--werft-space-10))] gap-3 overflow-y-auto p-6 sm:max-w-160"
      >
        <div className="flex min-w-0 items-start justify-between gap-3">
          <DialogTitle className="min-w-0 wrap-anywhere">{title}</DialogTitle>
          <DialogClose asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="-my-1.5 -mr-1.5"
              aria-label={t("common.close")}
            >
              <X aria-hidden="true" />
            </Button>
          </DialogClose>
        </div>
        {children}
      </DialogContent>
    </Dialog>
  );
}
