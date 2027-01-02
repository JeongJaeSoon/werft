import { useLocation } from "@tanstack/react-router";
import {
  Alert,
  APP_NAV_BESIDE,
  Button,
  cn,
  RefusalNote,
  Text,
  useMediaQuery,
} from "@werft-ai/ui";
import { type ReactNode, useRef, useState } from "react";
import { ChoiceWindow } from "./choice-window.tsx";

/**
 * A standing note above every screen. On a phone it is one line, and a press
 * opens all it says, with its link, in a window.
 */
export function ShellNotice({
  slot,
  short,
  wide,
  close,
  error,
  children,
}: {
  readonly slot: string;
  /** The line on a phone, and its window's title. */
  readonly short: string;
  /** The one sentence on a wide screen that the two on a phone are made of. */
  readonly wide?: string;
  /** Left out where only what it tells of can end it. */
  readonly close?: {
    readonly label: string;
    readonly press: () => void;
    readonly busy?: boolean;
  };
  readonly error?: ReactNode;
  readonly children: ReactNode;
}) {
  const phone = !useMediaQuery(APP_NAV_BESIDE, true);
  const here = useLocation({ select: ({ href }) => href });
  // Kept with the address it was opened at: the window's link closes it.
  const [openedAt, setOpenedAt] = useState<string>();
  const line = useRef<HTMLButtonElement>(null);
  const closing = close ? (
    <Button
      type="button"
      size="sm"
      variant={phone ? "ghost" : "outline"}
      className="max-md:relative max-md:-me-2 max-md:px-2"
      disabled={close.busy}
      once={true}
      onClick={close.press}
    >
      {close.label}
    </Button>
  ) : null;
  return (
    <Alert
      variant="amber"
      data-slot={slot}
      // The icon centres on the row, and starts on the page's left line.
      className="items-center rounded-none border-x-0 border-t-0 max-md:min-h-12 max-md:py-1 md:px-[var(--werft-gutter)]"
    >
      <div
        className={cn(
          "flex items-center justify-between gap-x-4 gap-y-2",
          phone ? "relative" : "flex-wrap",
        )}
      >
        {phone ? (
          <button
            ref={line}
            type="button"
            aria-haspopup="dialog"
            className="min-w-0 flex-1 truncate text-start font-medium text-control text-foreground after:absolute after:-inset-y-1.5 after:inset-x-0"
            onClick={() => setOpenedAt(here)}
          >
            {short}
          </button>
        ) : (
          <Text className="text-foreground wrap-anywhere">
            {wide ?? children}
          </Text>
        )}
        {closing}
      </div>
      {error ? <RefusalNote>{error}</RefusalNote> : null}
      {phone ? (
        <ChoiceWindow
          open={openedAt === here}
          onClose={() => setOpenedAt(undefined)}
          opener={line.current}
          title={short}
        >
          <Text className="text-foreground wrap-anywhere">{children}</Text>
        </ChoiceWindow>
      ) : null}
    </Alert>
  );
}
