import { Link } from "@tanstack/react-router";
import type {
  InstallationLimitsResponse,
  OverviewResponse,
} from "@werft-ai/contracts";
import { Section, StatCard, Text } from "@werft-ai/ui";
import { cloneElement, type ReactElement, type ReactNode } from "react";
import { useI18n } from "../i18n/i18n.tsx";
import { SEATS_ID } from "./operations-search.ts";
import type { SessionsSearch } from "./sessions.tsx";

/** What was done since the reader's midnight; each figure opens what it counts. */
export function HomeToday({
  day,
  limits,
  scope,
}: {
  readonly day: OverviewResponse["day"];
  /** Absent for an agent manager, who is told no slots. */
  readonly limits: InstallationLimitsResponse | undefined;
  /** What keeps a list to the sessions the figures count. */
  readonly scope: Pick<SessionsSearch, "relation">;
}) {
  const { t } = useI18n();
  const none =
    day.finished + day.failed + day.replies + day.running + day.queued === 0;
  const line = limits?.usage.sessions_in_line ?? 0;
  return (
    <Section
      className="min-w-0"
      title={t("home.today.title")}
      badge={<Text variant="meta">{t("home.today.since")}</Text>}
    >
      {none ? (
        <Text variant="sub">{t("home.today.none")}</Text>
      ) : (
        <ul className="m-0 grid list-none grid-cols-2 gap-4 p-0 md:grid-cols-4 md:gap-x-(--werft-column-gap)">
          <Figure
            label={t("home.today.finished")}
            value={day.finished}
            note={
              day.finished_without_asking > 0
                ? t("home.today.alone", { count: day.finished_without_asking })
                : undefined
            }
            link={
              <Link to="/sessions" search={{ pick: "finished", ...scope }} />
            }
          />
          <Figure
            label={t("home.today.replies")}
            value={day.replies}
            link={<Link to="/sessions" search={{ pick: "replies" }} />}
          />
          <Figure
            label={t("home.today.failed")}
            value={day.failed}
            bad={day.failed > 0}
            link={<Link to="/sessions" search={{ pick: "failed", ...scope }} />}
          />
          <Figure
            label={t("home.now.running")}
            value={day.running}
            note={
              limits === undefined ? undefined : line > 0 ? (
                <span className="text-(color:--werft-tone-attention-fg)">
                  {t("home.today.inLine", { count: line })}
                </span>
              ) : (
                t("home.today.seats", {
                  used: limits.usage.execution_slots_used,
                  limit: limits.limits.execution_slot_limit,
                })
              )
            }
            link={
              <Link to="/sessions" search={{ status: "running", ...scope }} />
            }
            noteLink={
              line > 0 ? <Link to="/operations" hash={SEATS_ID} /> : undefined
            }
          />
        </ul>
      )}
    </Section>
  );
}

function Figure({
  label,
  value,
  note,
  bad = false,
  link,
  noteLink,
}: {
  readonly label: string;
  readonly value: number;
  readonly note?: ReactNode;
  readonly bad?: boolean;
  readonly link: ReactElement<{ className?: string }>;
  /** Where the note leads, when it counts something else than the figure. */
  readonly noteLink?: ReactElement<{ className?: string }> | undefined;
}) {
  return (
    <li className="relative grid min-w-0">
      {cloneElement(
        link,
        {
          className:
            "group/figure grid min-w-0 rounded-card text-inherit no-underline focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2",
        },
        <StatCard
          className="transition-shadow group-hover/figure:shadow-pop motion-reduce:transition-none"
          // Two lines on a phone where a language needs them.
          label={<span className="min-w-0 whitespace-normal">{label}</span>}
          value={
            <span
              className={
                bad ? "text-(color:--werft-tone-danger-fg)" : undefined
              }
            >
              {value.toLocaleString("en-US")}
            </span>
          }
          // Room for the note the figure's own link leaves to the other.
          description={noteLink ? <span className="invisible">0</span> : note}
        />,
      )}
      {noteLink ? (
        <span className="absolute inset-x-4 bottom-4 truncate text-caption leading-4 max-md:inset-x-3 max-md:bottom-3">
          {cloneElement(noteLink, { className: "text-inherit" }, note)}
        </span>
      ) : null}
    </li>
  );
}
