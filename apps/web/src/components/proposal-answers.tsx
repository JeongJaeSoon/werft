import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link as RouterLink } from "@tanstack/react-router";
import { isApiError, unwrap } from "@werft-ai/client";
import type {
  StartTaskProposalResponse,
  TaskProposalStartResult,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { Button, Link, RefusalNote, Text } from "@werft-ai/ui";
import { type ReactNode, useId, useState } from "react";
import { linkedAccountsQuery, queryKeysOf, scopedKey } from "../api/queries.ts";
import {
  errorKey,
  type MessageKey,
  type Translate,
  useI18n,
} from "../i18n/i18n.tsx";
import { inboxProposalsKey, proposalsKey } from "./inbox-proposals.ts";
import { reasonKey } from "./refusal.ts";
import { useSentPress } from "./sent-press.ts";

const START_RESULT_LABEL = {
  started: "agent.conversations.proposal.start.started",
  already_started: "agent.conversations.proposal.start.already_started",
  expired: "agent.conversations.proposal.start.expired",
  refused: "agent.conversations.proposal.start.refused",
  unavailable: "agent.conversations.proposal.start.unavailable",
} as const satisfies Record<TaskProposalStartResult, MessageKey>;

/** A start result as people say it; one a later release added, as named. */
function startResultText(t: Translate, result: string): string {
  return Object.hasOwn(START_RESULT_LABEL, result)
    ? t(START_RESULT_LABEL[result as TaskProposalStartResult])
    : result;
}

const START_REFUSAL = {
  conversation_withheld: "agent.conversations.proposal.start.withheld",
} as const satisfies Record<string, MessageKey>;

/**
 * Whether the person has no Slack account linked in the proposal's team, as
 * the server asks of a press; undefined while that is not known.
 */
function useUnlinked(teamId: string | undefined): boolean | undefined {
  const { client } = useWerft();
  const accounts = useQuery(linkedAccountsQuery(client)).data;
  if (accounts === undefined || teamId === undefined) return undefined;
  return !accounts.items.some(
    (account) =>
      account.provider === "slack" &&
      account.status === "active" &&
      account.external_tenant === teamId,
  );
}

/**
 * A proposal's [Start], pressed here as the person's linked Slack account
 * presses it in its thread, and its [Skip]. What is known to stand in the way
 * is said before a press. The buttons keep their place and size whatever the
 * answer is: what it came to is said beside them, and stays once the proposal
 * is read again as started. A press that failed can be made again, so a note
 * says that.
 */
export function ProposalAnswers({
  agentId,
  proposalId,
  teamId,
  open,
  skippable = false,
  beside,
  onPressed,
  onSkipped,
}: {
  readonly agentId: string;
  readonly proposalId: string;
  /** The Slack team of the proposal's thread, when it is told. */
  readonly teamId: string | undefined;
  readonly open: boolean;
  readonly skippable?: boolean;
  /** What follows the buttons on their line. */
  readonly beside?: ReactNode;
  /** The press is answered, before anything is read again; null when it failed. */
  readonly onPressed?: (said: StartTaskProposalResponse | null) => void;
  readonly onSkipped?: () => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const noteId = useId();
  const unlinked = useUnlinked(teamId);
  const [busy, setBusy] = useState<"start" | "skip" | null>(null);
  const [said, setSaid] = useState<StartTaskProposalResponse | null>(null);
  const [failed, setFailed] = useState<MessageKey | null>(null);
  // Someone who has to link their account presses again after.
  const ended = said !== null && said.reason !== "unlinked";

  const sent = useSentPress();
  const send = async (which: "start" | "skip", press: () => Promise<void>) => {
    const refused = sent();
    setBusy(which);
    setSaid(null);
    setFailed(null);
    try {
      await press();
    } catch (error) {
      const why = isApiError(error)
        ? (reasonKey(error, START_REFUSAL) ?? errorKey(error.code))
        : "error.UNKNOWN";
      if (refused(t(why))) setFailed(why);
    }
    setBusy(null);
  };
  const readAgain = () =>
    Promise.all(
      [
        scopedKey(client, "agent-conversation-turn", agentId),
        proposalsKey(client, agentId),
        inboxProposalsKey(client),
      ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
    );
  const start = async () => {
    let answer: StartTaskProposalResponse | null = null;
    await send("start", async () => {
      answer = await unwrap(
        client.POST("/v1/agents/{id}/task-proposals/{proposal_id}/start", {
          params: { path: { id: agentId, proposal_id: proposalId } },
        }),
      );
      setSaid(answer);
      // The link went away after it was read here.
      if (answer.reason === "unlinked")
        void queryClient.invalidateQueries({
          queryKey: queryKeysOf(client).linkedAccounts,
        });
    });
    onPressed?.(answer);
    await readAgain();
  };
  const skip = () =>
    send("skip", async () => {
      await unwrap(
        client.POST("/v1/task-proposals/{proposal_id}/skip", {
          params: { path: { proposal_id: proposalId } },
        }),
      );
      onSkipped?.();
      await readAgain();
    });

  const note: { role?: "status"; text: ReactNode } | null = ended
    ? { role: "status", text: startResultText(t, said.result) }
    : open && (unlinked || said)
      ? {
          ...(said && { role: "status" as const }),
          text: (
            <>
              {t("agent.conversations.proposal.start.unlinked")}{" "}
              <Link asChild underline="always">
                <RouterLink to="/account" hash="linked-accounts">
                  {t("dm.composer.slackLink")}
                </RouterLink>
              </Link>
            </>
          ),
        }
      : null;
  const held = busy !== null || ended || !open;
  const startHeld = held || unlinked === true;
  return (
    <div data-window-answers className="flex min-w-0 flex-col gap-1.5">
      {open || said || failed ? (
        <div
          data-window-buttons
          className="flex min-w-0 flex-wrap items-center gap-2"
        >
          {/* aria-disabled, not disabled: the keyboard stays on the button. */}
          <Button
            type="button"
            size="sm"
            busy={busy === "start" && t("common.working")}
            aria-disabled={startHeld || undefined}
            aria-describedby={note ? noteId : undefined}
            once={true}
            onClick={() => {
              if (!startHeld) void start();
            }}
          >
            {t("agent.conversations.proposal.start")}
          </Button>
          {skippable ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              busy={busy === "skip" && t("common.working")}
              aria-disabled={held || undefined}
              // The next proposal's [Skip] takes this one's place.
              once={true}
              onClick={() => {
                if (!held) void skip();
              }}
            >
              {t("inbox.proposal.skip")}
            </Button>
          ) : null}
          {beside}
        </div>
      ) : null}
      {note ? (
        <Text id={noteId} variant="sub" role={note.role}>
          {note.text}
        </Text>
      ) : null}
      {failed ? <RefusalNote>{t(failed)}</RefusalNote> : null}
    </div>
  );
}
