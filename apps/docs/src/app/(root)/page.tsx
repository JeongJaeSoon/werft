import type { Metadata } from "next";
import { LocaleRedirect } from "@/components/locale-redirect";
import { i18n, messages } from "@/lib/i18n";
import { appName } from "@/lib/shared";
import { siteMetadata } from "@/lib/site-metadata";

// An app that previews a link reads this page: it does not follow the script.
export const metadata: Metadata = {
  ...siteMetadata,
  title: appName,
  description: messages[i18n.defaultLanguage].siteDescription,
};

export default function Page() {
  return <LocaleRedirect path="/" />;
}
