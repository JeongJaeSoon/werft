import { createContext, type ReactNode, useContext } from "react";
import { createPortal } from "react-dom";
import { usePhoneHeaderSlot } from "./phone-header-slot.tsx";

const Slot = createContext<HTMLElement | null>(null);

export const UsageClockProvider = Slot.Provider;

/**
 * When a usage tab's figures are of, in one place for every tab: the end of
 * the title's line, which on a phone is the header's.
 */
export function UsageClock({ children }: { readonly children: ReactNode }) {
  const wide = useContext(Slot);
  const slot = usePhoneHeaderSlot() ?? wide;
  return slot
    ? createPortal(
        <span
          data-slot="usage-clock"
          className="whitespace-nowrap text-caption text-subtle-foreground max-md:mr-2"
        >
          {children}
        </span>,
        slot,
      )
    : null;
}
