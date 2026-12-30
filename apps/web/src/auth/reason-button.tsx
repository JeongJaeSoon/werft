import { DisabledReason, holdRepeats, iconFirst } from "@werft-ai/ui";
import type { ButtonHTMLAttributes, ReactNode } from "react";

export interface ReasonButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Why the action is unavailable; the button is inert while it is set. */
  readonly reason: ReactNode | undefined;
}

/**
 * The shape every withheld action takes: still on the page at its own width,
 * focusable, and saying why on hover, focus or a tap (DisabledReason's
 * control mode, which keeps the same button as the reason comes and goes).
 */
export function ReasonButton({
  reason,
  className = "werft-button",
  type = "button",
  children,
  ...rest
}: ReasonButtonProps) {
  return (
    <DisabledReason mode="control" reason={reason} {...rest}>
      <button
        type={type}
        className={className}
        {...holdRepeats}
        // Sized with the shared buttons around it (styles.css).
        data-werft-button=""
        data-icon-first={iconFirst(children)}
      >
        {children}
      </button>
    </DisabledReason>
  );
}
