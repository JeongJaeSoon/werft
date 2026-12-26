/**
 * Makes a control drawn smaller than a thumb pressable over 44px of height on
 * a phone: a clear layer over it, as wide as it is, so two side by side never
 * overlap. Stacked ones need the usual 8px between them. A field and a native
 * select draw no layer; they are 44px tall themselves.
 */
export const TOUCH_CLASS =
  "relative max-md:after:absolute max-md:after:inset-x-0 max-md:after:top-1/2 max-md:after:h-11 max-md:after:min-h-full max-md:after:-translate-y-1/2 max-md:after:content-['']";
