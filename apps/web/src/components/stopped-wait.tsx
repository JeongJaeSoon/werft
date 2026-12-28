import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ApiClient } from "@werft-ai/client";
import type { StoppedWaitItem } from "@werft-ai/contracts";
import { answerablePendingRequestsQuery } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import { Button, formatTableDateTime } from "@werft-ai/ui";
import { ArrowRight } from "lucide-react";
import { knownCodeLabel, useI18n } from "../i18n/i18n.tsx";
import { BudgetStopHelp } from "../routes/agent-detail/budget.tsx";
import { waitSubject } from "./watched-wait.tsx";

/** Takes a row out of the lists, by its own route. */
export function useSeen(mark: (client: ApiClient) => Promise<unknown>) {
  const { client } = useWerft();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => mark(client),
    onSettled: () =>
      queryClient.invalidateQueries(answerablePendingRequestsQuery(client)),
  });
}

export function OpenSession({
  sessionId,
  onOpen,
}: {
  readonly sessionId: string;
  readonly onOpen: () => void;
}) {
  const { t } = useI18n();
  return (
    <div data-window-answers>
      <Button asChild size="sm">
        <Link to="/sessions/$id" params={{ id: sessionId }} onClick={onOpen}>
          {t("inbox.stopped.open")}
          <ArrowRight aria-hidden="true" />
        </Link>
      </Button>
    </div>
  );
}

/** The reasons told in other words of a wait that was for a time. */
const TIME_REASONS: readonly string[] = [
  "expired",
  "needs_person",
  "same_failure",
];

/**
 * Why the work stopped and what to do about it. It leaves the lists once its
 * session is opened from here, not when it is drawn: the first row is drawn
 * unasked.
 */
export function StoppedWait({ wait }: { readonly wait: StoppedWaitItem }) {
  const { t, locale } = useI18n();
  const seen = useSeen((client) =>
    client.POST("/v1/waits/{wait_id}/seen", {
      params: { path: { wait_id: wait.wait_id } },
    }),
  );
  const pr = waitSubject(wait);
  const { due_at: due, reason } = wait;
  return (
    <>
      <p className="m-0 [overflow-wrap:anywhere]">
        {knownCodeLabel(
          t,
          "inbox.stopped",
          due && !wait.held_cause && TIME_REASONS.includes(reason)
            ? `${reason}_time`
            : pr === null && reason === "expired"
              ? "not_opened"
              : wait.held_cause
                ? `refused_${wait.held_cause}`
                : reason,
          {
            repository: wait.repository,
            what: due
              ? t("inbox.stopped.time")
              : `${wait.repository} ${pr ?? t("inbox.stopped.newPr")}`,
            due: due
              ? formatTableDateTime(due, locale, { now: Date.now() })
              : "",
          },
        )}
      </p>
      {wait.reason === "budget" && wait.agent_id !== null ? (
        <BudgetStopHelp agentId={wait.agent_id} />
      ) : null}
      <OpenSession sessionId={wait.session_id} onOpen={() => seen.mutate()} />
    </>
  );
}
