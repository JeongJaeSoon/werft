import { createContext, useContext } from "react";

/**
 * Where a screen puts its own button on the phone's header line, before the
 * shell's: the element to portal into, null where there is no such line.
 */
const PhoneHeaderSlot = createContext<HTMLElement | null>(null);

export const PhoneHeaderSlotProvider = PhoneHeaderSlot.Provider;

export function usePhoneHeaderSlot(): HTMLElement | null {
  return useContext(PhoneHeaderSlot);
}
