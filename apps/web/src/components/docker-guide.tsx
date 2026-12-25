import { Link } from "@werft-ai/ui";
import { docsSiteUrl } from "../docs-site.ts";
import { useI18n } from "../i18n/i18n.tsx";

/** To what the tools of a session with Docker can read. */
export function DockerGuide() {
  const { t, locale } = useI18n();
  return (
    <Link
      underline="always"
      href={`${docsSiteUrl(locale)}run-server/self-hosting/explanation/isolation/#docker-session`}
      target="_blank"
      newTabLabel={t("shell.docsNewTab")}
    >
      {t("isolationChecks.guide")}
    </Link>
  );
}
