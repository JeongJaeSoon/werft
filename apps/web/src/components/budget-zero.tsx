import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Agent } from "@werft-ai/contracts";
import { useSession, useWerft } from "@werft-ai/react";
import type { SessionActionProps } from "@werft-ai/react/blocks";
import {
  Alert,
  AlertDescription,
  Button,
  Link as TextLink,
} from "@werft-ai/ui";
import { type ReactNode, useEffect } from "react";
import { agentQuery } from "../api/queries.ts";
import { useHasPermission, useMe } from "../auth/guard.tsx";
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
 * else ask one. Null while it has a budget, and until it is read which of
 * those two is reading: a caller that blocks on the budget looks at
 * `awaiting_budget`, not at this. When that cannot be read, the words are
 * anyone else's, which hold for the agent's admin too.
 */
export function useBudgetZeroReason(
  agent: Agent | null | undefined,
): string | null {
  const { t, locale } = useI18n();
  const sets = useHasPermission("agent.budget.manage");
  const awaiting = agent?.awaiting_budget ?? null;
  const own = useAgentAdmin(agent ?? NO_AGENT, awaiting !== null && !sets);
  // An API key signed in is no one's admin, so nothing is waited for.
  const person = Boolean(useMe()?.user);
  if (awaiting === null) return null;
  if (sets) return t("budgetZero.admin");
  if (own === "pending" && person) return null;
  return withAdminNames(
    t(own === "admin" ? "budgetZero.agentAdmin" : "budgetZero.member"),
    adminNames(t, locale, awaiting),
  );
}

/**
 * The session's banner and its withheld actions while its agent has no
 * budget: the server refuses a message and a resume. The agent is the read
 * the session's head makes for its link, never asked for again here; a viewer
 * who may not read it has the session's own word on why its last turn stopped.
 */
export function useBudgetZeroOnSession(id: string): {
  readonly notice: ReactNode;
  readonly unavailable: SessionActionProps["unavailable"];
  readonly link: ReactNode;
  readonly sets: boolean;
  /** The banner and the composer's line say it, so the session does not. */
  readonly said: boolean;
} {
  const { t } = useI18n();
  const sets = useHasPermission("agent.budget.manage");
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const session = useSession(id).data;
  const agentId = session?.agent?.id;
  const agent = useQuery({
    ...agentQuery(client, agentId ?? ""),
    enabled: false,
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
    return { notice: null, unavailable: {}, link, sets, said: false };
  const why = t("budgetZero.session");
  return {
    notice: <BudgetZeroBanner agent={agent} />,
    unavailable: { send: why, resume: why },
    link,
    sets,
    said: true,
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
    <Alert variant="amber" icon={null} role="status" data-status="budget-zero">
      {/* The button ends the line; where the words keep no 240px it goes under them. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <AlertDescription className="min-w-0 grow basis-60">
          {reason}
        </AlertDescription>
        {sets && !here ? (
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
        ) : null}
      </div>
    </Alert>
  );
}
