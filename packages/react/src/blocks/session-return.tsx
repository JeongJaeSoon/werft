import { type SessionProgress, slackWerftWord } from "@werft-ai/contracts";
import {
  Button,
  formatClockTime,
  formatTimestamp,
  Link,
  Text,
} from "@werft-ai/ui";
import { type ReactNode, useId } from "react";
import { Markdown } from "../components/index.ts";
import { useBlockText } from "./text.ts";

/**
 * Where the work stands, for a viewer who was long away: the agent's own
 * words, the requests that are theirs to answer (`children`), and Werft's
 * line of whom it waits on.
 */
export function SessionReturnPanel({
  progress,
  waiting,
  folded,
  onFoldedChange,
  children,
}: {
  readonly progress: SessionProgress;
  /** The session waits on a person, whom the progress may not name. */
  readonly waiting: boolean;
  readonly folded: boolean;
  readonly onFoldedChange: (folded: boolean) => void;
  readonly children?: ReactNode;
}) {
  const { t, locale } = useBlockText();
  const titleId = useId();
  const bodyId = useId();
  const name = progress.waits_on_name ?? undefined;
  const said = (word: "answerWait" | "approvalWait" | "reviewWait") =>
    slackWerftWord(locale, name === undefined ? word : `${word}Of`, {
      ...(name === undefined ? {} : { name }),
    });
  const today =
    new Date(progress.updated_at).toDateString() === new Date().toDateString();
  const standing =
    progress.waits_for === "permission"
      ? said("approvalWait")
      : progress.waits_for === "pr_review"
        ? said("reviewWait")
        : progress.waits_for === "question" || waiting
          ? said("answerWait")
          : `${slackWerftWord(locale, "running")} · ${slackWerftWord(
              locale,
              "updated",
              {
                at: (today ? formatClockTime : formatTimestamp)(
                  progress.updated_at,
                  locale,
                ),
              },
            )}`;
  return (
    <section
      data-slot="session-return"
      aria-labelledby={titleId}
      className="flex min-w-0 flex-col gap-3 rounded-card border bg-card px-4 py-3"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 id={titleId} className="m-0 font-medium text-control">
          {t("session.return.title")}
        </h2>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-expanded={!folded}
          aria-controls={bodyId}
          onClick={() => onFoldedChange(!folded)}
        >
          {t(folded ? "session.return.open" : "session.return.fold")}
        </Button>
      </div>
      <div
        id={bodyId}
        className={
          folded
            ? "hidden"
            : "flex max-h-[45vh] min-w-0 flex-col gap-3 overflow-y-auto text-body"
        }
      >
        <Markdown
          text={progress.now}
          tableLabel={t("session.events.table")}
          newTabLabel={t("session.events.newTab")}
        />
        {children}
      </div>
      <Text
        variant="meta"
        className="flex min-w-0 flex-wrap items-baseline gap-x-2 border-t pt-2"
      >
        <span>Werft</span>
        <span>{standing}</span>
        {progress.slack_url ? (
          <Link
            href={progress.slack_url}
            target="_blank"
            newTabLabel={t("session.slackLink.newTab")}
          >
            {slackWerftWord(locale, "seeProgress")}
          </Link>
        ) : null}
      </Text>
    </section>
  );
}
