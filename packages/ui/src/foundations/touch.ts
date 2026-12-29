/**
 * Makes a control drawn smaller than a thumb pressable over 44px each way on a
 * phone: a clear layer over its middle, no narrower than it is. Two of them
 * need room for both layers: 8px between stacked ones, and between two 36px
 * icons side by side. A field and a native select draw no layer; they are 44px
 * tall themselves.
 */
export const TOUCH_CLASS =
  "relative max-md:after:absolute max-md:after:top-1/2 max-md:after:left-1/2 max-md:after:h-11 max-md:after:min-h-full max-md:after:w-full max-md:after:min-w-11 max-md:after:-translate-1/2 max-md:after:content-['']";

/** The same for a link on a line of its own, whose `::after` may stretch over a row. */
export const LINK_TOUCH_CLASS =
  "relative max-md:before:absolute max-md:before:top-1/2 max-md:before:left-1/2 max-md:before:h-11 max-md:before:min-h-full max-md:before:w-full max-md:before:min-w-11 max-md:before:-translate-1/2 max-md:before:content-['']";
