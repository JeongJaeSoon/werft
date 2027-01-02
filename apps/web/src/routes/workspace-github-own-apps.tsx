import { useQuery } from "@tanstack/react-query";
import { type ApiClient, isApiError, unwrap } from "@werft-ai/client";
import type { ListSettingsRepositoriesResponse } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { Button, Code, SettingRow, SettingsSection } from "@werft-ai/ui";
import { useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { useHasPermission } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { StateBadge } from "./settings-entries.tsx";
import { PrivateKeyDialog } from "./settings-transfer-todo.tsx";

const ownAppsKey = (client: ApiClient) =>
  scopedKey(client, "installation-settings", "repository");

/** What `OwnAppRepositories` draws; null while there is nothing to draw. */
export function useOwnApps() {
  const { client } = useWerft();
  const manages = useHasPermission("installation.settings.manage");
  const listed = useQuery({
    queryKey: ownAppsKey(client),
    queryFn: () =>
      unwrap(
        client.GET("/v1/installation/settings/repositories"),
      ) as Promise<ListSettingsRepositoriesResponse>,
    enabled: manages,
    retry: false,
  });
  if (!manages) return null;
  // An API from before the list has no such route.
  if (listed.isError) {
    return isApiError(listed.error, "NOT_FOUND") ? null : listed;
  }
  return listed.data?.items.length ? listed : null;
}

/**
 * The repositories that reach GitHub with an App of their own, each with the
 * way to replace its key.
 */
export function OwnAppRepositories({
  listed,
}: {
  // Not read again here: a failed read would start over as this is mounted.
  readonly listed: NonNullable<ReturnType<typeof useOwnApps>>;
}) {
  const { t } = useI18n();
  const [replacing, setReplacing] = useState<{
    readonly id: string;
    readonly action: string;
    readonly opener: HTMLElement;
  } | null>(null);
  if (listed.isError) {
    return (
      <LoadFailure error={listed.error} onRetry={() => void listed.refetch()} />
    );
  }
  const items = listed.data?.items ?? [];
  const close = () => setReplacing(null);
  return (
    <SettingsSection
      titleAs="h3"
      title={t("github.ownApps.title")}
      description={t("github.ownApps.hint")}
      rows={items.map(({ id, url, app_id, installation_id, state }) => {
        const action = t(
          state === "needs_value"
            ? "settingsTransfer.todo.enterPrivateKey"
            : "github.ownApps.replace",
        );
        return (
          <SettingRow
            key={id}
            title={
              <span className="flex flex-wrap items-center gap-2">
                <Code className="wrap-anywhere">{id}</Code>
                {state === "active" ? null : <StateBadge state={state} />}
              </span>
            }
            description={[
              url.replace(/^https:\/\//, "").replace(/\.git$/, ""),
              t("github.ownApps.app", {
                app: app_id,
                installation: installation_id,
              }),
              // Not its last four: every private key file ends the same.
              state === "needs_value" ? null : t("github.ownApps.stored"),
            ]
              .filter((part) => part !== null)
              .join(" · ")}
            actions={
              <Button
                type="button"
                variant="outline"
                aria-label={t("settingsTransfer.todo.for", { id, action })}
                onClick={(event) =>
                  setReplacing({ id, action, opener: event.currentTarget })
                }
              >
                {action}
              </Button>
            }
          />
        );
      })}
    >
      {replacing === null ? null : (
        <PrivateKeyDialog
          id={replacing.id}
          action={replacing.action}
          api={null}
          opener={replacing.opener}
          onClose={close}
          onSaved={close}
        />
      )}
    </SettingsSection>
  );
}
