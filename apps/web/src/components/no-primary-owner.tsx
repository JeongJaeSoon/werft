import { Alert, AlertDescription, Link as TextLink } from "@werft-ai/ui";
import { useMe } from "../auth/guard.tsx";
import { docsSiteUrl } from "../docs-site.ts";
import { useI18n } from "../i18n/i18n.tsx";

/** Tells an admin how to name a primary owner while the workspace has none. */
export function NoPrimaryOwner() {
  const { t, locale } = useI18n();
  if (useMe()?.workspace_primary_owner !== null) return null;
  return (
    <Alert variant="amber">
      <AlertDescription>
        {t("members.noPrimaryOwner")}{" "}
        <TextLink
          underline="always"
          href={`${docsSiteUrl(locale)}run-server/self-hosting/recover/`}
          target="_blank"
          newTabLabel={t("shell.docsNewTab")}
        >
          {t("workspace.transfer.docs")}
        </TextLink>
      </AlertDescription>
    </Alert>
  );
}
