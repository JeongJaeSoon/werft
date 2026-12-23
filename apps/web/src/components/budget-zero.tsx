import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Agent } from "@werft-ai/contracts";
import { useSession, useWerft } from "@werft-ai/react";
import type { SessionActionProps } from "@werft-ai/react/blocks";
import {
  Alert,
  AlertActions,
  AlertDescription,
  Button,
  Link as TextLink,
} from "@werft-ai/ui";
import { type ReactNode, useEffect } from "react";
import { agentQuery } from "../api/queries.ts";
import { useHasPermission } from "../auth/guard.tsx";
import { type Locale, type Translate, useI18n } from "../i18n/i18n.tsx";
import { useAgentAdmin } from "./agent-access.tsx";

type NamedAdmins = NonNullable<Agent["awaiting_budget"]>;
// Stands in for an agent not read yet; nothing is asked about it.
const NO_AGENT = { id: "", managing_team_id: "" };
// Sessions that take no message whatever the budget.
const ENDED = new Set(["stopping", "stopped", "closing", "closed"]);

/** The admins to ask, two by name and the rest counted; "" for none. */
export function adminNames(
  t: Translate,
  locale: Locale,
  { admins, more_admins }: NamedAdmins,
): string {
  const names = admins.join(locale === "ja" ? "、" : ", ");
  return names === "" || more_admins === 0
    ? names
    : t("budgetZero.moreAdmins", { names, count: more_admins });
}

/** `text` with its bracketed `{admins}` filled in, or left out for "". */
export function withAdminNames(text: string, names: string): string {
  return names === ""
    ? text.replace(/ ?[(（]\{admins\}[)）]/, "")
    : text.replace("{admins}", () => names);
}

/** For a refusal the server answered before this screen knew: no one is named. */
export const budgetZeroRefusal = (t: Translate) =>
  withAdminNames(t("budgetZero.member"), "");

/**
 * Why an agent with a monthly budget of 0 does not run, in the words of who
 * is reading: a workspace admin sets it, the agent's own admin and anyone
 * else ask one. Null while it has a budget.
 */
export function useBudgetZeroReason(
  agent: Agent | null | undefined,
): string | null {
  const { t, locale } = useI18n();
  const sets = useHasPermission("agent.budget.manage");
  const awaiting = agent?.awaiting_budget ?? null;
  const administers =
    useAgentAdmin(agent ?? NO_AGENT, awaiting !== null && !sets) === "admin";
  if (awaiting === null) return null;
  if (sets) return t("budgetZero.admin");
  return withAdminNames(
    t(administers ? "budgetZero.agentAdmin" : "budgetZero.member"),
    adminNames(t, locale, awaiting),
  );
}

/**
 * The session's banner and its withheld actions while its agent has no
 * budget: the server refuses a message and a resume. The agent is the read
 * the page already makes for its link; a viewer who may not read it has the
 * session's own word on why its last turn stopped.
 */
export function useBudgetZeroOnSession(id: string): {
  readonly notice: ReactNode;
  readonly unavailable: SessionActionProps["unavailable"];
  readonly link: ReactNode;
  readonly sets: boolean;
} {
  const { t } = useI18n();
  const sets = useHasPermission("agent.budget.manage");
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const session = useSession(id).data;
  const agentId = session?.agent?.id;
  const agent = useQuery({
    ...agentQuery(client, agentId ?? ""),
    enabled: agentId !== undefined,
  }).data?.agent;
  // A turn just stopped on it: the agent read may be from before.
  const attention = session?.attention;
  const stopped =
    attention?.code === "BUDGET_EXCEEDED" && attention.budget_zero === true;
  useEffect(() => {
    if (stopped && agentId !== undefined)
      void queryClient.invalidateQueries(agentQuery(client, agentId));
  }, [stopped, agentId, client, queryClient]);
  const link =
    agentId === undefined ? null : <AgentBudgetLink agentId={agentId} />;
  if (!session || !agent?.awaiting_budget || ENDED.has(session.admission_state))
    return { notice: null, unavailable: {}, link, sets };
  const why = t("budgetZero.session");
  return {
    notice: <BudgetZeroBanner agent={agent} />,
    unavailable: { send: why, resume: why },
    link,
    sets,
  };
}

/** To an agent's monthly budget, which its own admin may only look at. */
export function AgentBudgetLink({ agentId }: { readonly agentId: string }) {
  const { t } = useI18n();
  const sets = useHasPermission("agent.budget.manage");
  return (
    <TextLink asChild>
      <Link
        to="/agents/$id"
        params={{ id: agentId }}
        search={{ tab: "settings" }}
        hash="set-budget"
      >
        {t(sets ? "budgetZero.change" : "budgetZero.view")}
      </Link>
    </TextLink>
  );
}

/** Over an agent's screens while its budget is 0; `here` on the screen that sets it. */
export function BudgetZeroBanner({
  agent,
  here = false,
}: {
  readonly agent: Agent | null | undefined;
  readonly here?: boolean;
}) {
  const { t } = useI18n();
  const sets = useHasPermission("agent.budget.manage");
  const reason = useBudgetZeroReason(agent);
  if (!agent || reason === null || agent.status === "archived") return null;
  return (
    <Alert variant="amber" role="status" data-status="budget-zero">
      <AlertDescription className="[overflow-wrap:anywhere]">
        {reason}
      </AlertDescription>
      {sets && !here ? (
        <AlertActions>
          <Button asChild variant="outline" size="sm">
            <Link
              to="/agents/$id"
              params={{ id: agent.id }}
              search={{ tab: "settings" }}
              hash="set-budget"
            >
              {t("budgetZero.set")}
            </Link>
          </Button>
        </AlertActions>
      ) : null}
    </Alert>
  );
}
