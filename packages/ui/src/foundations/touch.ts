/**
 * Makes a control drawn smaller than a fingertip pressable over 44px each way
 * on a phone and a tablet: a clear layer over its middle, no narrower than it
 * is. Two of them need room for both layers, so that neither takes the other's
 * press: TOUCH_GAP between icons in a row, 12px between stacked `sm` buttons. A field
 * and a native select hold no layer; `werft-line-field` (styles.css) makes them
 * 44px tall themselves.
 */
export const TOUCH_CLASS =
  "relative max-lg:after:absolute max-lg:after:top-1/2 max-lg:after:left-1/2 max-lg:after:h-11 max-lg:after:min-h-full max-lg:after:w-full max-lg:after:min-w-11 max-lg:after:-translate-1/2 max-lg:after:content-['']";

/** The same for a link on a line of its own, whose `::after` may stretch over a row. */
export const LINK_TOUCH_CLASS =
  "relative max-lg:before:absolute max-lg:before:top-1/2 max-lg:before:left-1/2 max-lg:before:h-11 max-lg:before:min-h-full max-lg:before:w-full max-lg:before:min-w-11 max-lg:before:-translate-1/2 max-lg:before:content-['']";

/** The room between `icon-sm` buttons side by side: a finger's 44px for each. */
export const TOUCH_GAP =
  "max-lg:gap-[calc(var(--werft-touch-size)-var(--werft-control-height-sm))]";
