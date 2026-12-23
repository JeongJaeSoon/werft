import type { Metadata } from "next";
import { LocaleRedirect } from "@/components/locale-redirect";
import { icons } from "@/lib/icons";
import { appName } from "@/lib/shared";

export const metadata: Metadata = {
  title: appName,
  icons,
};

export default function Page() {
  return <LocaleRedirect path="/" />;
}
