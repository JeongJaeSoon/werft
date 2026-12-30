import { Alert, AlertDescription, Link as TextLink } from "@werft-ai/ui";
import { useMe } from "../auth/guard.tsx";
import { docsSiteUrl } from "../docs-site.ts";
import { useI18n } from "../i18n/i18n.tsx";

/** What the server operator is to do about the primary owner, and where it says how. */
export function PrimaryOwnerNotice({
  text,
  link,
}: {
  readonly text: string;
  readonly link: string;
}) {
  const { t, locale } = useI18n();
  return (
    <Alert variant="amber">
      <AlertDescription>
        {text}{" "}
        <TextLink
          underline="always"
          href={`${docsSiteUrl(locale)}run-server/self-hosting/recover/`}
          target="_blank"
          newTabLabel={t("shell.docsNewTab")}
        >
          {link}
        </TextLink>
      </AlertDescription>
    </Alert>
  );
}

/** Tells an owner how to name a primary owner while the workspace has none. */
export function NoPrimaryOwner() {
  const { t } = useI18n();
  if (useMe()?.workspace_primary_owner !== null) return null;
  return (
    <PrimaryOwnerNotice
      text={t("members.noPrimaryOwner")}
      link={t("workspace.transfer.docs")}
    />
  );
}
