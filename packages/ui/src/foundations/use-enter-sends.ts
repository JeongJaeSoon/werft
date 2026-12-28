import { PHONE_QUERY } from "./phone-window.ts";
import { useMediaQuery } from "./use-media-query.ts";

/** A wider screen that is still typed on with a thumb. */
const THUMB_QUERY = "(hover: none) and (pointer: coarse)";

/**
 * Whether Enter sends what is typed, with Shift+Enter for a new line. On a
 * phone Enter is the new line and a button sends, and there is no key to
 * tell of.
 */
export function useEnterSends(): boolean {
  const phone = useMediaQuery(PHONE_QUERY, false);
  const thumb = useMediaQuery(THUMB_QUERY, false);
  return !phone && !thumb;
}
