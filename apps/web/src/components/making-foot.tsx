import { Text } from "@werft-ai/ui";
import type { ReactNode } from "react";

/**
 * The last row of a page that makes something: the way back, then the way on,
 * at the right. On a phone it stays at the screen's foot in the tab line's
 * place (styles.css), each button as wide as the other.
 */
export function MakingFoot({
  reason,
  reasonId,
  children,
}: {
  /** Why nothing can be made here at all, such as a missing permission. */
  readonly reason?: ReactNode;
  readonly reasonId?: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <div
      data-slot="making-foot"
      className="flex flex-col gap-2 max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:z-20 max-md:border-t max-md:bg-background max-md:px-4 max-md:pt-3 max-md:pb-4 md:items-end"
    >
      {reason ? (
        <Text as="p" id={reasonId} variant="sub">
          {reason}
        </Text>
      ) : null}
      <div className="flex flex-wrap gap-2 max-md:[&>*]:h-11! max-md:[&>*]:flex-1">
        {children}
      </div>
    </div>
  );
}

/** What a press found blank or wrong is marked by now: the first one gets the keyboard. */
export function focusFirstInvalid(form: HTMLElement) {
  requestAnimationFrame(() => {
    const first = form.querySelector<HTMLElement>('[aria-invalid="true"]');
    first?.focus({ preventScroll: true });
    first?.scrollIntoView({ block: "center" });
  });
}
