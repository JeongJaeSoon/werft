import { useQuery } from "@tanstack/react-query";
import { Link, Navigate } from "@tanstack/react-router";
import { useWerft } from "@werft-ai/react";
import { buttonVariants, Page } from "@werft-ai/ui";
import { assistantQuery } from "../../api/assistant.ts";
import { useHasPermission } from "../../auth/guard.tsx";
import { StatusScreen } from "../../components/status-screen.tsx";
import { useI18n } from "../../i18n/i18n.tsx";

/**
 * Also what a member outside the agent's managing team gets: to them it does
 * not exist. Where `id` is the assistant's, which is no agent of the list,
 * whoever sets it goes on to its own settings.
 */
export function AgentNotFound({ id }: { readonly id?: string }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const manages = useHasPermission("workspace.manage");
  const assistant = useQuery({
    ...assistantQuery(client),
    enabled: manages && id !== undefined,
  });
  if (assistant.isLoading) return <StatusScreen kind="loading" />;
  if (manages && id !== undefined && assistant.data?.assistant?.id === id)
    return <Navigate to="/agents/assistant" hash={true} state={true} replace />;
  return (
    <Page
      title={t("agent.notFound.title")}
      description={t("agent.notFound.body")}
    >
      <Link
        className={buttonVariants({
          variant: "outline",
          className: "self-start",
        })}
        to="/agents"
      >
        {t("agent.notFound.back")}
      </Link>
    </Page>
  );
}
