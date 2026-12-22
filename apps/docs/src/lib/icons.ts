import face16 from "@branding/favicon/werft-face-16.png";
import face32 from "@branding/favicon/werft-face-32.png";
import face180 from "@branding/favicon/werft-face-180.png";
import type { Metadata } from "next";

export const icons: Metadata["icons"] = {
  icon: [face16, face32].map(({ src, width }) => ({
    url: src,
    sizes: `${width}x${width}`,
    type: "image/png",
  })),
  apple: face180.src,
};
