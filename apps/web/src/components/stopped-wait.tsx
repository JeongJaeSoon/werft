import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { StoppedWaitItem } from "@werft-ai/contracts";
import { answerablePendingRequestsQuery } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import { Button } from "@werft-ai/ui";
import { ArrowRight } from "lucide-react";
import { knownCodeLabel, useI18n } from "../i18n/i18n.tsx";
import { BudgetStopHelp } from "../routes/agent-detail/budget.tsx";

/**
 * Why the work stopped and what to do about it. It leaves the lists once its
 * session is opened from here, not when it is drawn: the first row is drawn
 * unasked.
 */
export function StoppedWait({ wait }: { readonly wait: StoppedWaitItem }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const seen = useMutation({
    mutationFn: () =>
      client.POST("/v1/waits/{wait_id}/seen", {
        params: { path: { wait_id: wait.wait_id } },
      }),
    onSettled: () =>
      queryClient.invalidateQueries(answerablePendingRequestsQuery(client)),
  });
  const number = wait.pull_request_number;
  return (
    <>
      <p className="m-0 [overflow-wrap:anywhere]">
        {knownCodeLabel(
          t,
          "inbox.stopped",
          number === null && wait.reason === "expired"
            ? "not_opened"
            : wait.held_cause
              ? `refused_${wait.held_cause}`
              : wait.reason,
          {
            repository: wait.repository,
            pr:
              number === null
                ? t("inbox.stopped.newPr")
                : t("inbox.stopped.pr", { number }),
          },
        )}
      </p>
      {wait.reason === "budget" && wait.agent_id !== null ? (
        <BudgetStopHelp agentId={wait.agent_id} />
      ) : null}
      <div>
        <Button asChild size="sm">
          <Link
            to="/sessions/$id"
            params={{ id: wait.session_id }}
            onClick={() => seen.mutate()}
          >
            {t("inbox.stopped.open")}
            <ArrowRight aria-hidden="true" />
          </Link>
        </Button>
      </div>
    </>
  );
}
