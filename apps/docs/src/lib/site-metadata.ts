import type { Metadata } from "next";
import { icons } from "./icons";
import { appName, withBasePath } from "./shared";

/**
 * What every page has in its head. Next fills the preview's title and
 * description from each page's own.
 */
export const siteMetadata = {
  // A preview image needs its full address.
  metadataBase: new URL("https://jeongjaesoon.github.io"),
  icons,
  openGraph: {
    type: "website",
    siteName: appName,
    images: [
      {
        // In `public`, so that its address stays the same: the API reference
        // (apps/control-host/scripts/generate-api-reference.ts) names it too.
        url: withBasePath("/werft-banner-1200x400.jpg"),
        width: 1200,
        height: 400,
        alt: appName,
      },
    ],
  },
  twitter: { card: "summary_large_image" },
} satisfies Metadata;
