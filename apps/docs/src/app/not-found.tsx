import type { Metadata } from "next";
import { NotFoundContent } from "@/components/not-found-content";
import { appName } from "@/lib/shared";
import { siteMetadata } from "@/lib/site-metadata";
import "./global.css";

export const metadata: Metadata = {
  ...siteMetadata,
  title: `404 | ${appName}`,
};

// Every page's payload carries this boundary. A client component keeps that to
// a reference instead of the markup of all three languages.
export default function NotFound() {
  return <NotFoundContent />;
}
