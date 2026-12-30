import { Link } from "@tanstack/react-router";
import type { ListRepositoryUpdatesResponse } from "@werft-ai/contracts/package-security";
import { githubPermissionsMissing } from "@werft-ai/core";
import { Text, Link as TextLink } from "@werft-ai/ui";
import type { ReactNode } from "react";
import { useI18n } from "../i18n/i18n.tsx";
import {
  namedConnections,
  permissionsUrl,
  unapproved,
} from "./github-permission-table.ts";
import { OutsideLink } from "./package-security-windows.tsx";
import { useGitHubSettings } from "./workspace-github-access.tsx";

const NEED = { vulnerability_alerts: "read" } as const;

/** Why the list may lack what Dependabot found, a line each, and what to do. */
export function DependabotNotes({
  reads,
}: {
  readonly reads: ListRepositoryUpdatesResponse["dependabot"];
}) {
  const { t } = useI18n();
  return (
    <>
      {reads.not_permitted_count > 0 ? (
        <NotPermitted count={reads.not_permitted_count} />
      ) : null}
      {reads.failed_count > 0 ? (
        <Text variant="sub">
          {t("packageSecurity.dependabot.failed", {
            count: reads.failed_count,
          })}
        </Text>
      ) : null}
      {reads.unread_count > 0 ? (
        <Text variant="sub">
          {t("packageSecurity.dependabot.unread", {
            count: reads.unread_count,
          })}
        </Text>
      ) : null}
    </>
  );
}

/**
 * The App lacks the permission, or has it and an account did not approve it
 * yet. Where neither is known to be so, that it could not be confirmed.
 */
function NotPermitted({ count }: { readonly count: number }) {
  const { t } = useI18n();
  const settings = useGitHubSettings();
  if (settings.isPending) return null;
  const toSettings = (
    <TextLink asChild className="font-normal">
      <Link to="/settings/workspace/integrations/github">
        {t("packageSecurity.dependabot.settings")}
      </Link>
    </TextLink>
  );
  const apps = (settings.data ? namedConnections(settings.data) : []).filter(
    ({ role }) => role === "author",
  );
  if (apps.length === 0 || apps.some(({ permissions }) => !permissions))
    return (
      <Line text={t("packageSecurity.dependabot.permission")}>
        {toSettings}
      </Line>
    );
  const lines = apps.flatMap((app) =>
    githubPermissionsMissing(app.permissions ?? {}, NEED).length > 0 ? (
      <Line
        key={app.app_id}
        text={t("packageSecurity.dependabot.missing", { name: app.name })}
      >
        <OutsideLink href={permissionsUrl(app) ?? app.html_url}>
          {t("packageSecurity.dependabot.add")}
        </OutsideLink>
      </Line>
    ) : (
      app.installations
        .filter((installation) => unapproved(installation, NEED).length > 0)
        .map(({ account, detail }) => (
          <Line
            key={`${app.app_id} ${account}`}
            text={t("packageSecurity.dependabot.pending", { account })}
          >
            {detail?.html_url ? (
              <OutsideLink href={detail.html_url}>
                {t("github.table.approve")}
              </OutsideLink>
            ) : null}
          </Line>
        ))
    ),
  );
  return lines.length > 0 ? (
    lines
  ) : (
    <Line text={t("packageSecurity.dependabot.unconfirmed", { count })}>
      {toSettings}
    </Line>
  );
}

function Line({
  text,
  children,
}: {
  readonly text: string;
  readonly children: ReactNode;
}) {
  return (
    <Text variant="sub">
      {text} {children}
    </Text>
  );
}
