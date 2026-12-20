import type { SessionDetail } from "@werft-ai/contracts";
import { Badge, cn, StatusText, Text } from "@werft-ai/ui";
import {
  Check,
  CircleHelp,
  Clock,
  Eye,
  MessageSquare,
  Repeat,
  Shield,
  TriangleAlert,
  Wrench,
} from "lucide-react";
import { Fragment, useId } from "react";
import type { SessionEventFrame } from "../sessions.ts";
import {
  type RecordIcon,
  type RecordRow,
  readSessionRecord,
} from "./session-record.ts";
import type { SessionSteps } from "./session-steps.ts";
import { useBlockText } from "./text.ts";

const ICONS = {
  message: MessageSquare,
  wrench: Wrench,
  clock: Clock,
  eye: Eye,
  shield: Shield,
  help: CircleHelp,
  repeat: Repeat,
  check: Check,
  alert: TriangleAlert,
} as const satisfies Record<RecordIcon, unknown>;

export interface SessionRecordProps {
  readonly session: SessionDetail;
  readonly steps: SessionSteps;
  /** The event window the steps were read from. */
  readonly events: readonly SessionEventFrame[];
  readonly now: number;
}

/**
 * The session's log, newest day first: what happened, then who and when. A
 * system event (a reminder, a watch, a wait for an answer, a routine's start,
 * a failure, the end) wears a kind tag and a state; the rest are the
 * session's people and the agent.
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
              {group.rows.map((row) => (
                <RecordLine key={row.key} row={row} />
              ))}
            </ul>
          </Fragment>
        ))
      )}
    </section>
  );
}

function RecordLine({ row }: { readonly row: RecordRow }) {
  const Icon = ICONS[row.icon];
  const { status } = row;
  return (
    <li className="grid grid-cols-[var(--werft-space-4)_minmax(0,1fr)] gap-x-2 py-1.5 last:pb-0">
      <Icon
        data-icon={row.icon}
        className="mt-0.75 size-3.5 text-muted-foreground"
        strokeWidth={1.5}
        aria-hidden="true"
      />
      <div
        className={cn(
          "min-w-0 text-control leading-5 [overflow-wrap:anywhere]",
          row.tag !== undefined && "text-muted-foreground",
        )}
      >
        {row.tag === undefined ? null : (
          <Badge variant="gray" className="mr-1.5">
            {row.tag}
          </Badge>
        )}
        {row.title}
      </div>
      <div className="col-start-2 text-caption text-subtle-foreground leading-4">
        {status ? (
          <StatusText status={status.dot} className="text-muted-foreground">
            {status.label}
          </StatusText>
        ) : null}
        {row.meta.length > 0
          ? `${status ? " · " : ""}${row.meta.join(" · ")}`
          : null}
      </div>
    </li>
  );
}
