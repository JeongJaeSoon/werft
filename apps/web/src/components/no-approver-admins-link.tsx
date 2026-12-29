import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Agent } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { Link as TextLink } from "@werft-ai/ui";
import { agentQuery } from "../api/queries.ts";
import { useI18n } from "../i18n/i18n.tsx";
import { useAgentAccess } from "./agent-access.tsx";

/**
 * After the notice of a request no one may answer: the way to the agent's
 * permissions tab, only for a viewer who may name a manager there. Nothing while
 * the agent cannot be read or the viewer only reads it.
 */
export function NoApproverAdminsLink({
  agentId,
}: {
  readonly agentId: string;
}) {
  const { client } = useWerft();
  const detail = useQuery(agentQuery(client, agentId));
  const agent = detail.data?.agent;
  return agent === undefined ? null : <AdminsLink agent={agent} />;
}

function AdminsLink({ agent }: { readonly agent: Agent }) {
  const { t } = useI18n();
  if (useAgentAccess(agent) !== "manage") return null;
  return (
    <>
      {" "}
      <TextLink asChild underline="always">
        <Link
          to="/agents/$id"
          params={{ id: agent.id }}
          search={{ tab: "permissions" }}
        >
          {t("agent.noApprover.toAdmins")}
        </Link>
      </TextLink>
    </>
  );
}
