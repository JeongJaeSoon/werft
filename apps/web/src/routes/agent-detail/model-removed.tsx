import { useQuery } from "@tanstack/react-query";
import type { SavedSettings } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { Alert, AlertDescription, AlertTitle } from "@werft-ai/ui";
import { connectionsQuery } from "../../api/queries.ts";
import { runsModel } from "../../components/connection-options.tsx";
import { useI18n } from "../../i18n/i18n.tsx";

/**
 * Says so when the model the active settings run is no longer on its
 * connection's model list: which model, and what to do. Nothing while the
 * connection list loads or does not name the connection.
 */
export function ModelRemovedAlert({
  settings,
}: {
  readonly settings: SavedSettings | null;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const connections = useQuery(connectionsQuery(client));
  const model = settings?.runtime_config_snapshot.model;
  const connection = connections.data?.items.find(
    (listed) => listed.id === settings?.connection_id,
  );
  if (
    settings === null ||
    typeof model !== "string" ||
    connection === undefined ||
    runsModel(connection, model)
  ) {
    return null;
  }
  return (
    <Alert variant="amber" className="border-0">
      <AlertTitle>
        {t("agent.modelRemoved.title", { model, connection: connection.id })}
      </AlertTitle>
      <AlertDescription>{t("agent.modelRemoved.text")}</AlertDescription>
    </Alert>
  );
}
