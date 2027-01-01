import type { JSX } from "react";

import type { BrandMarkProps } from "../brand-marks.tsx";

/** anthropic.com/press-kit: the symbol, Slate on light and Ivory on dark. */
export function AnthropicModelMark({ className }: BrandMarkProps): JSX.Element {
  return (
    <svg
      viewBox="0 0 92 64"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M66.4915 0H52.5029L78.0115 64H92.0001L66.4915 0Z"
        style={{ fill: "light-dark(#141413, #faf9f5)" }}
      />
      <path
        d="M26.08 0L0.571472 64H14.8343L20.0512 50.56H46.7374L51.9543 64H66.2172L40.7086 0H26.08ZM24.6647 38.6743L33.3943 16.1829L42.1239 38.6743H24.6647Z"
        style={{ fill: "light-dark(#141413, #faf9f5)" }}
      />
    </svg>
  );
}
