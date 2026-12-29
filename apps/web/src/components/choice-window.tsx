import {
  Alert,
  AlertDescription,
  Button,
  cn,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  focusBack,
} from "@werft-ai/ui";
import type { ReactNode } from "react";
import { useI18n } from "../i18n/i18n.tsx";

/**
 * A window that is no form of its own: choices to pick from, steps to follow,
 * or what a row opens. Its buttons come after the one that closes it.
 */
export function ChoiceWindow({
  open,
  onClose,
  opener,
  title,
  description,
  error = null,
  busy = false,
  wide = false,
  closeLabel,
  actions,
  children,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  /** The button that opened it, which gets the keyboard back on close. */
  readonly opener: HTMLElement | null;
  readonly title: string;
  readonly description?: ReactNode;
  readonly error?: string | null;
  /** A write is under way: the window stays until it is answered. */
  readonly busy?: boolean;
  readonly wide?: boolean;
  /** "Close" unless the window gives something up, as a cancel does. */
  readonly closeLabel?: string;
  readonly actions?: ReactNode;
  readonly children?: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
    >
      <DialogContent
        className={cn(
          "max-h-[calc(100dvh-var(--werft-space-8))] overflow-y-auto",
          wide && "sm:max-w-160",
        )}
        onCloseAutoFocus={focusBack(opener)}
        {...(description ? {} : { "aria-describedby": undefined })}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? (
            <DialogDescription>{description}</DialogDescription>
          ) : null}
        </DialogHeader>
        {error === null ? null : (
          <Alert variant="red" role="alert">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {children}
        <DialogFooter>
          <DialogClose asChild>
            <Button
              type="button"
              variant="outline"
              aria-disabled={busy || undefined}
            >
              {closeLabel ?? t("common.close")}
            </Button>
          </DialogClose>
          {actions}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
