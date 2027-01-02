import { useMutation } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import { Button, RowMenu, RowMenuItem } from "@werft-ai/ui";
import { Plus } from "lucide-react";
import { refusalText, useMe, useRole } from "../auth/guard.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import type { NamedConnection } from "./github-permission-table.ts";
import { GITHUB_WEB, githubNavigation } from "./workspace-github-new-app.tsx";
import type { OnOutcome } from "./workspace-settings.tsx";

/**
 * "조직 추가": the App's install page on GitHub, through a state the console
 * keeps so it can say who connected the installation. With several Apps,
 * a menu picks which one is installed.
 */
export function AddAccount({
  connections,
  onOutcome,
  first = false,
}: {
  readonly connections: readonly NamedConnection[];
  readonly onOutcome: OnOutcome;
  /** The step of the first setup, not one more account. */
  readonly first?: boolean;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const workspaceId = useMe()?.workspace?.id ?? "";
  const start = useMutation<{ install_url: string }, ApiError, string>({
    mutationFn: (connectionId) =>
      unwrap(
        client.POST(
          "/v1/workspaces/{id}/github-apps/{connectionId}/installations/start",
          { params: { path: { id: workspaceId, connectionId } } },
        ),
      ),
    onMutate: () => onOutcome(null),
    onSuccess: ({ install_url }) => {
      if (install_url.startsWith(GITHUB_WEB)) {
        githubNavigation.assign(install_url);
      }
    },
    onError: (error) =>
      onOutcome({
        kind: "error",
        text: refusalText(t, error, "workspace.manage", role),
      }),
  });
  const label = t(first ? "github.steps.install" : "github.card.addAccount");
  const text = first ? (
    t("steps.install")
  ) : (
    <>
      <Plus aria-hidden="true" />
      {label}
    </>
  );
  const only = connections.length === 1 ? connections[0] : undefined;
  if (only) {
    return (
      <Button
        type="button"
        variant={first ? "default" : "outline"}
        aria-label={first ? label : undefined}
        aria-disabled={start.isPending || undefined}
        once={true}
        onClick={() => {
          if (!start.isPending) start.mutate(only.connection_id);
        }}
      >
        {text}
      </Button>
    );
  }
  return (
    <RowMenu label={label} text={text}>
      {(close) =>
        connections.map((connection) => (
          <RowMenuItem
            key={connection.connection_id}
            onSelect={() => {
              close();
              if (!start.isPending) start.mutate(connection.connection_id);
            }}
          >
            {t("github.card.install", { name: connection.name })}
          </RowMenuItem>
        ))
      }
    </RowMenu>
  );
}
