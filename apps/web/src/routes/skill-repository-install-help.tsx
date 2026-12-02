import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import { Button, Text, Link as TextLink } from "@werft-ai/ui";
import { ArrowUpRight } from "lucide-react";
import { scopedKey } from "../api/queries.ts";
import { useMe } from "../auth/guard.tsx";
import { useI18n } from "../i18n/i18n.tsx";

/**
 * What lets the workspace's App read a repository: installing it on GitHub,
 * from the oldest author App's page, and the GitHub settings that show its
 * installations and permissions.
 */
export function RepositoryInstallHelp() {
  const { t } = useI18n();
  const { client } = useWerft();
  const workspaceId = useMe()?.workspace?.id ?? "";
  const apps = useQuery({
    // The GitHub settings page's key: one read serves both.
    queryKey: scopedKey(client, "workspace", workspaceId, "github-apps"),
    queryFn: () =>
      unwrap(
        client.GET("/v1/workspaces/{id}/github-apps", {
          params: { path: { id: workspaceId } },
        }),
      ),
    enabled: workspaceId !== "",
  });
  // Author connections come first, the oldest first.
  const author = apps.data?.github_apps.find(
    (one) => (one.role ?? "author") === "author",
  );
  return (
    <div className="flex flex-col gap-2">
      {author === undefined ? null : (
        <Text as="span" variant="meta" className="wrap-anywhere">
          {t("skills.repos.install.app", { name: author.name })}
        </Text>
      )}
      <div className="flex flex-wrap gap-2">
        {author === undefined ? null : (
          <Button asChild variant="outline" size="sm">
            <TextLink
              href={`${author.html_url}/installations/new`}
              target="_blank"
              newTabLabel={t("github.newTab")}
              className="text-foreground hover:no-underline"
            >
              {t("skills.repos.install.open")}
              <ArrowUpRight aria-hidden="true" className="size-3.5" />
            </TextLink>
          </Button>
        )}
        <Button asChild variant="outline" size="sm">
          <Link to="/settings/workspace/integrations/github">
            {t("skills.repos.install.settings")}
          </Link>
        </Button>
      </div>
    </div>
  );
}
