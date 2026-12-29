import type { SessionRestartItem } from "@werft-ai/contracts/watches-api";
import { Button, formatTableDateTime, Text } from "@werft-ai/ui";
import { useEffect, useId, useRef } from "react";
import { useRearmSessionWait } from "../sessions.ts";
import { useRefusal } from "./refusal-words.ts";
import type { SessionActionProps } from "./session-actions.tsx";
import { type BlockText, useBlockText } from "./text.ts";

type RestartedItem = SessionRestartItem["items"][number];

const WAITS_ON = {
  pr_checks: "session.restart.on.pr_checks",
  pr_review: "session.restart.on.pr_review",
  pr_merged: "session.restart.on.pr_merged",
  slack_reply: "session.restart.on.slack_reply",
  time: "session.restart.on.time",
} as const;

const BLOCKS = {
  rearmed: "session.restart.block.rearmed",
  past: "session.restart.block.past",
  pull_request_closed: "session.restart.block.pull_request_closed",
  taken: "session.restart.block.taken",
  note_deleted: "session.restart.block.note_deleted",
} as const;

// Keyed by the server's words: one a later server adds reads as unknown.
const known = <T extends object>(table: T, word: string) =>
  Object.hasOwn(table, word) ? table[word as keyof T] : undefined;

function titleOf(t: BlockText, item: RestartedItem): string {
  if (item.type === "follow_up") return t("session.restart.followUp");
  const { kind, pull_request_number: number, commit_sha: sha } = item.target;
  const what = t(known(WAITS_ON, kind) ?? "session.restart.wait.unknown");
  if (kind === "slack_reply" || kind === "time") return what;
  if (number !== null) return t("session.restart.wait", { number, what });
  return sha
    ? t("session.restart.wait.commit", { commit: sha.slice(0, 7), what })
    : t("session.restart.wait.opening", { what });
}

/** Whether it was set for a time, not to wait until one. */
const forTime = (item: RestartedItem) =>
  item.type === "follow_up" || item.target.kind === "time";

function blockText(t: BlockText, item: RestartedItem, block: string): string {
  return block === "past" && forTime(item)
    ? t("session.restart.block.pastLook")
    : t(known(BLOCKS, block) ?? "session.restart.block.unknown");
}

/** One thing the restart ended: [Wait again], or why it can't be. */
function EndedWait({
  sessionId,
  item,
  canRearm,
  refusal,
}: {
  readonly sessionId: string;
  readonly item: RestartedItem;
  readonly canRearm: boolean;
  readonly refusal: SessionActionProps["refusal"];
}) {
  const { t, locale } = useBlockText();
  const rearm = useRearmSessionWait(sessionId);
  const refused = useRefusal(refusal);
  const answered = useRef<HTMLParagraphElement>(null);
  const block = rearm.data ? (rearm.data.block ?? "rearmed") : item.block;
  const pressed = rearm.data !== undefined;
  // The button goes with its press: the words in its place take the focus.
  useEffect(() => {
    if (pressed) answered.current?.focus();
  }, [pressed]);
  const title = titleOf(t, item);
  const date = formatTableDateTime(item.until, locale, { now: Date.now() });
  return (
    <li className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 not-first:border-t">
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        {title}{" "}
        <Text as="span" variant="meta">
          {forTime(item) ? date : t("session.restart.until", { date })}
        </Text>
      </span>
      {block !== null ? (
        <Text
          as="span"
          variant="meta"
          ref={answered}
          tabIndex={-1}
          role={pressed ? "status" : undefined}
          className="rounded-sm focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2"
        >
          {blockText(t, item, block)}
        </Text>
      ) : canRearm ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="max-md:min-h-11"
          aria-label={t("session.restart.againLabel", { what: title })}
          // Not `disabled`: a refused press would leave the keyboard nowhere.
          aria-disabled={rearm.isPending || undefined}
          onClick={() => {
            if (!rearm.isPending)
              rearm.mutate({ type: item.type, id: item.id });
          }}
        >
          {t("session.restart.again")}
        </Button>
      ) : null}
      {rearm.error ? (
        <span role="alert" className="w-full text-caption text-destructive">
          {refused(rearm.error)}
        </span>
      ) : null}
    </li>
  );
}

/**
 * Where the session was started over: who did, what stopped with it, and each
 * wait it ended with the way to set it again.
 */
export function RestartLine({
  sessionId,
  restart,
  canRearm,
  landed,
  refusal,
}: {
  readonly sessionId: string;
  readonly restart: SessionRestartItem;
  readonly canRearm: boolean;
  /** The reader just started it over here: the line takes their focus. */
  readonly landed: boolean;
  readonly refusal: SessionActionProps["refusal"];
}) {
  const { t, locale } = useBlockText();
  const line = useRef<HTMLElement>(null);
  const saidId = useId();
  useEffect(() => {
    if (!landed) return;
    line.current?.focus({ preventScroll: true });
    line.current?.scrollIntoView?.({ block: "center" });
  }, [landed]);
  const who =
    restart.by === null ? t("session.restart.apiKey") : restart.by.name;
  const said = [
    t(restart.closed ? "session.restart.closed" : "session.restart.forgot"),
    ...(restart.stopped_turn ? [t("session.restart.stoppedTurn")] : []),
    ...(restart.requests_cancelled > 0 ? [t("session.restart.requests")] : []),
    ...(restart.items.length > 0
      ? [t("session.restart.ended", { count: restart.items.length })]
      : []),
  ];
  return (
    <section
      ref={line}
      tabIndex={-1}
      data-slot="session-restart"
      aria-label={t("session.restart.here")}
      aria-describedby={saidId}
      className="flex min-w-0 flex-col gap-2 rounded-sm break-keep focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2"
    >
      <p className="m-0 flex items-center gap-3 text-caption text-muted-foreground before:flex-1 before:border-t after:flex-1 after:border-t">
        <span className="min-w-0 text-center [overflow-wrap:anywhere]">
          {t("session.restart.here")}
          {who ? ` · ${who}` : ""} ·{" "}
          <time dateTime={restart.at}>
            {formatTableDateTime(restart.at, locale, { now: Date.now() })}
          </time>
        </span>
      </p>
      <Text id={saidId} variant="meta" className="text-center">
        {said.join(locale === "ja" ? "" : " ")}
      </Text>
      {restart.items.length > 0 ? (
        <ul className="m-0 w-full max-w-140 list-none self-center rounded-card border p-0 text-control">
          {restart.items.map((item) => (
            <EndedWait
              key={item.id}
              sessionId={sessionId}
              item={item}
              canRearm={canRearm}
              refusal={refusal}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}
