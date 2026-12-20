import type { SessionDetail } from "@werft-ai/contracts";
import { Badge, cn, StatusText, Text } from "@werft-ai/ui";
import { MessageSquare, Wrench } from "lucide-react";
import { Fragment, useId, useRef, useState } from "react";
import type { SessionEventFrame } from "../sessions.ts";
import { type RecordRow, readSessionRecord } from "./session-record.ts";
import type { SessionSteps } from "./session-steps.ts";
import { useBlockText } from "./text.ts";

export interface SessionRecordProps {
  readonly session: SessionDetail;
  readonly steps: SessionSteps;
  /** The event window the steps were read from. */
  readonly events: readonly SessionEventFrame[];
  readonly now: number;
}

/**
 * The session's log, newest day first. A system event (a reminder, a watch, a
 * wait for an answer, a routine's start, a failure, the end) is two lines
 * with no icon: its kind, state, time and person, then what the agent wrote,
 * cut to one line until opened. The rest are the session's people and the
 * agent, each with an icon.
 */
export function SessionRecord({
  session,
  steps,
  events,
  now,
}: SessionRecordProps) {
  const { t, locale } = useBlockText();
  const titleId = useId();
  const { groups } = readSessionRecord({
    session,
    steps,
    events,
    agentName: session.agent?.name,
    now,
    locale,
    t,
  });
  return (
    <section
      aria-labelledby={titleId}
      data-slot="session-record"
      className="flex min-w-0 flex-col"
    >
      <h2 id={titleId} className="m-0 mt-4 font-medium text-control leading-5">
        {t("session.record.title")}
      </h2>
      {groups.length === 0 ? (
        <Text variant="meta" className="m-0 py-2">
          {t("session.record.empty")}
        </Text>
      ) : (
        groups.map((group) => (
          <Fragment key={group.key}>
            <h3 className="m-0 mt-4 mb-1 font-normal text-caption text-subtle-foreground leading-4">
              {group.label}
            </h3>
            <ul className="m-0 flex list-none flex-col p-0">
              {group.rows.map((row) =>
                row.tag === undefined ? (
                  <PersonLine key={row.key} row={row} />
                ) : (
                  <SystemLine key={row.key} row={row} />
                ),
              )}
            </ul>
          </Fragment>
        ))
      )}
    </section>
  );
}

function PersonLine({ row }: { readonly row: RecordRow }) {
  const Icon = row.kind === "tools" ? Wrench : MessageSquare;
  return (
    <li
      data-kind={row.kind}
      className="grid grid-cols-[var(--werft-space-4)_minmax(0,1fr)] gap-x-2 py-1.5 last:pb-0"
    >
      <Icon
        className="mt-0.75 size-3.5 text-muted-foreground"
        strokeWidth={1.5}
        aria-hidden="true"
      />
      <div className="min-w-0 text-control leading-5 [overflow-wrap:anywhere]">
        {row.title}
      </div>
      <div className="col-start-2 text-caption text-subtle-foreground leading-4">
        {row.meta.join(" · ")}
      </div>
    </li>
  );
}

/** Whether text of the line is out of sight: wrapped away or cut off. */
const isCut = (line: HTMLElement) =>
  line.scrollWidth > line.clientWidth + 1 ||
  line.scrollHeight > line.clientHeight + 1;

function SystemLine({ row }: { readonly row: RecordRow }) {
  const whoRef = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  const who = row.by === undefined ? row.meta : [...row.meta, row.by];
  return (
    <li data-kind={row.kind} className="py-1.5 last:pb-0">
      <button
        type="button"
        aria-expanded={open}
        title={row.title}
        onClick={() => {
          setCut(whoRef.current !== null && isCut(whoRef.current));
          setOpen(!open);
        }}
        className="flex w-full min-w-0 cursor-pointer flex-col gap-1 rounded-[var(--werft-radius-control)] border-0 bg-transparent p-0 text-left text-inherit focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2"
      >
        <span className="flex min-w-0 items-center gap-1.5 text-caption leading-[18px] tabular-nums">
          <Badge variant="gray" className="h-[18px] text-2xs">
            {row.tag}
          </Badge>
          {row.status ? (
            <StatusText
              status={row.status.dot}
              className="shrink-0 font-medium text-muted-foreground"
            >
              {row.status.label}
            </StatusText>
          ) : null}
          {/* A part that does not fit beside the others goes to a second,
              hidden line, so the person drops out whole. */}
          <span
            ref={whoRef}
            data-slot="session-record-who"
            className="line-clamp-1 min-w-0 flex-1 text-subtle-foreground"
          >
            {who.map((part) => (
              <Fragment key={part}>
                {" "}
                <span className="whitespace-nowrap">· {part}</span>
              </Fragment>
            ))}
          </span>
        </span>
        {row.title ? (
          <span
            className={cn(
              "min-w-0 text-control text-muted-foreground leading-5",
              open ? "[overflow-wrap:anywhere]" : "truncate",
            )}
          >
            {row.title}
          </span>
        ) : null}
      </button>
      {open && cut ? (
        <p className="m-0 mt-1 text-caption text-subtle-foreground leading-4 tabular-nums [overflow-wrap:anywhere]">
          {who.join(" · ")}
        </p>
      ) : null}
    </li>
  );
}
