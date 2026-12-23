import type {
  AdmissionState,
  SessionStatus,
  SessionSummary,
} from "@werft-ai/contracts";
import {
  Code,
  formatSettingLabel,
  GridTableCell,
  GridTableRow,
  RelativeTime,
  type TimestampLocale,
} from "@werft-ai/ui";
import type { JSX, ReactNode } from "react";

import { StatusLabel } from "../status/status-label.tsx";
import { shortSessionId } from "./session-overview.tsx";
import { type SessionRowLink, SessionRowOpener } from "./session-row.tsx";
import {
  isSessionCutOff,
  SessionStatusLabel,
  type SessionWaitLabel,
} from "./session-status-label.tsx";

export interface AgentSessionRowMessages {
  /** The row link's name, from the title or else the short id. */
  readonly open: (name: string) => string;
  /** In place of a title its source took away. */
  readonly titleDeleted: string;
  readonly status: (status: SessionStatus) => string;
  /** In place of the status of a session cut off mid-turn. */
  readonly cutOff: string;
  readonly wait: SessionWaitLabel;
  readonly statusAxis: string;
  readonly admission: (state: AdmissionState) => string;
  readonly admissionAxis: string;
  /** Heard before the release; the row shows only its value. */
  readonly release: string;
  /** Stands in for a session no agent release ran. */
  readonly none: string;
  readonly lastEvent: string;
  readonly created: string;
}

export interface AgentSessionRowProps {
  readonly session: SessionSummary;
  /** Owned by the screen that routes; this package never builds URLs. */
  readonly renderLink: (link: SessionRowLink) => ReactNode;
  readonly messages: AgentSessionRowMessages;
  readonly locale: TimestampLocale;
}

/** One of an agent's recent sessions: its title, state and release. */
export function AgentSessionRow({
  session,
  renderLink,
  messages,
  locale,
}: AgentSessionRowProps): JSX.Element {
  const shortId = shortSessionId(session.id);
  const title =
    session.title ?? (session.title_deleted_at ? messages.titleDeleted : null);
  const cutOff = isSessionCutOff(session);
  // Named by when it was saved; an older server without the label names it
  // by nothing a person reads.
  const release = !session.agent
    ? messages.none
    : session.agent.release_label &&
      formatSettingLabel(session.agent.release_label, locale);
  return (
    <GridTableRow data-status={session.status}>
      <GridTableCell lines={true}>
        <SessionRowOpener
          name={messages.open(title ?? shortId)}
          title={session.id}
          renderLink={renderLink}
        />
        <span
          className="max-w-full truncate font-medium text-link"
          title={title ?? session.id}
        >
          {title ?? shortId}
        </span>
        {title ? (
          <Code className="text-muted-foreground">{shortId}</Code>
        ) : null}
      </GridTableCell>
      <GridTableCell>
        <SessionStatusLabel
          status={cutOff ? "failed" : session.status}
          label={cutOff ? messages.cutOff : messages.status(session.status)}
          wait={session}
          waitLabel={messages.wait}
          axisLabel={messages.statusAxis}
        />
      </GridTableCell>
      <GridTableCell hideNarrow={true}>
        <StatusLabel
          className="whitespace-nowrap"
          axis="admission"
          state={session.admission_state}
          label={messages.admission(session.admission_state)}
          axisLabel={messages.admissionAxis}
        />
      </GridTableCell>
      <GridTableCell hideNarrow={true} className="text-muted-foreground">
        {release == null ? null : (
          <>
            <span className="sr-only">{messages.release}: </span>
            {release}
          </>
        )}
      </GridTableCell>
      <GridTableCell className="overflow-hidden whitespace-nowrap text-caption text-muted-foreground">
        <span className="sr-only">
          {session.last_event_at ? messages.lastEvent : messages.created}{" "}
        </span>
        {/* Above the row's opener, so hovering and focus reach it. */}
        <RelativeTime
          value={session.last_event_at ?? session.created_at}
          locale={locale}
          className="relative truncate focus-visible:-outline-offset-2!"
        />
      </GridTableCell>
    </GridTableRow>
  );
}
