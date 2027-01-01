import { Link } from "@tanstack/react-router";
import type { SystemNoticeItem } from "@werft-ai/contracts";
import type { DrawnNotice } from "@werft-ai/contracts/notices";
import {
  Avatar,
  Button,
  Code,
  cn,
  Link as ExternalLink,
  formatTableDateTime,
  KeyValueList,
  personInitials,
  useDetailPanelColumn,
} from "@werft-ai/ui";
import { ArrowRight } from "lucide-react";
import { type MouseEvent, useEffect } from "react";
import {
  NoticeIcon,
  type NoticePart,
  noticeTarget,
  UnreadDot,
  useNoticeText,
  useReadNotice,
} from "../components/system-notices.tsx";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";

const GROUPS = {
  todo: "inbox.notice.todo",
  today: "inbox.notice.today",
  yesterday: "inbox.notice.yesterday",
  week: "inbox.notice.week",
  before: "inbox.notice.before",
} as const satisfies Record<string, MessageKey>;
type Group = keyof typeof GROUPS;

/** The day on the reader's calendar, counted so that the next is one more. */
const dayOf = (at: string | number) => {
  const date = new Date(at);
  return (
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000
  );
};

function groupOf(notice: SystemNoticeItem, now: number): Group {
  if (notice.todo !== null) return "todo";
  const ago = dayOf(now) - dayOf(notice.created_at);
  return ago <= 0
    ? "today"
    : ago === 1
      ? "yesterday"
      : ago <= 7
        ? "week"
        : "before";
}

/** What is left to do first, then the rest by its day. */
export function arranged<T extends { readonly notice?: SystemNoticeItem }>(
  rows: readonly T[],
  now: number,
): { readonly group: Group; readonly rows: T[] }[] {
  return (Object.keys(GROUPS) as Group[]).flatMap((group) => {
    const own = rows.filter(
      ({ notice }) => notice && groupOf(notice, now) === group,
    );
    return own.length === 0 ? [] : [{ group, rows: own }];
  });
}

type NoticeRow = { readonly id: string; readonly notice?: SystemNoticeItem };

/** The clock under a day that is named, the date elsewhere. */
function When({
  at,
  group,
  now,
}: {
  readonly at: string;
  readonly group: Group;
  readonly now: number;
}) {
  const { locale } = useI18n();
  const named = group === "today" || group === "yesterday";
  const text = named
    ? formatTableDateTime(at, locale).split(" ").at(-1)
    : formatTableDateTime(at, locale, {
        now: group === "todo" ? now : undefined,
        dateAlone: true,
      });
  return (
    <time
      dateTime={at}
      className="flex-none text-description text-subtle-foreground tabular-nums"
    >
      {text}
    </time>
  );
}

function Row({
  row: { id, notice },
  group,
  picked,
  now,
  pick,
  open,
}: {
  readonly row: NoticeRow;
  readonly group: Group;
  readonly picked: boolean;
  readonly now: number;
  readonly pick: (id: string) => void;
  readonly open: (id: string) => void;
}) {
  const textOf = useNoticeText();
  if (notice === undefined) return null;
  const { todo, read } = notice;
  const who = textOf(notice.who, now);
  const fact = textOf(notice.fact, now);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the title inside is the row's link, for the keyboard
    <li
      data-selected={picked || undefined}
      className={cn(
        "relative -mx-3 flex cursor-pointer items-center gap-3 rounded-row px-3 py-2.5 after:absolute after:inset-x-3 after:bottom-0 after:h-px after:bg-border last:after:hidden hover:bg-hover max-md:min-h-(--werft-phone-row-two) max-md:py-3",
        picked && "beside:bg-picked beside:hover:bg-picked",
      )}
      onClick={() => open(id)}
    >
      <NoticeIcon name={notice.icon} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex min-w-0 items-baseline gap-3">
          <Link
            to="/inbox"
            search={{ tab: "notice" } as never}
            data-inbox-link={id}
            aria-current={picked || undefined}
            className={cn(
              "min-w-0 flex-1 truncate text-control text-foreground leading-5 hover:underline focus-visible:underline max-md:before:absolute max-md:before:inset-0 max-md:before:content-['']",
              read && todo === null ? "font-normal" : "font-semibold",
            )}
            onClick={(event: MouseEvent) => {
              event.preventDefault();
              event.stopPropagation();
              pick(id);
            }}
          >
            {notice.short}
          </Link>
          <When at={notice.created_at} group={group} now={now} />
        </span>
        <span className="flex min-w-0 items-center gap-3">
          <span
            data-slot="row-facts"
            className="flex min-w-0 flex-1 text-description text-subtle-foreground [&>*+*]:before:mx-1 [&>*+*]:before:text-subtle-foreground [&>*+*]:before:content-['·']"
          >
            {todo === null ? null : (
              <span className="min-w-0 truncate text-foreground">{todo}</span>
            )}
            {who === "" ? null : (
              <span className="max-w-1/2 flex-none truncate">{who}</span>
            )}
            {todo !== null || fact === "" ? null : (
              <span className="min-w-0 truncate">{fact}</span>
            )}
          </span>
          <span className="grid size-2 flex-none place-items-center">
            {read ? null : <UnreadDot />}
          </span>
        </span>
      </div>
    </li>
  );
}

export function NoticeList({
  rows,
  pickedId,
  now,
  pick,
  open,
}: {
  readonly rows: readonly NoticeRow[];
  readonly pickedId: string | undefined;
  readonly now: number;
  readonly pick: (id: string) => void;
  readonly open: (id: string) => void;
}) {
  const { t } = useI18n();
  // The last tab: on a phone its name can start past the edge.
  useEffect(() => {
    document
      .querySelector('[role="tab"][aria-selected="true"]')
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, []);
  return (
    <div data-slot="inbox-list" className="flex min-w-0 flex-col gap-5">
      {arranged(rows, now).map(({ group, rows: own }) => (
        <section
          key={group}
          aria-labelledby={`notices-${group}`}
          className="flex min-w-0 flex-col gap-1"
        >
          <h2
            id={`notices-${group}`}
            className={cn(
              "m-0 text-caption leading-5",
              group === "todo"
                ? "font-semibold text-foreground"
                : "font-medium text-subtle-foreground",
            )}
          >
            {t(GROUPS[group])}
            {group === "todo" ? (
              <span className="ms-1 tabular-nums">{own.length}</span>
            ) : null}
          </h2>
          <ul className="m-0 flex list-none flex-col p-0">
            {own.map((row) => (
              <Row
                key={row.id}
                row={row}
                group={group}
                picked={row.id === pickedId}
                now={now}
                pick={pick}
                open={open}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** The ID to tell someone of what a notice is about. */
export function NoticeRef({ id }: { readonly id: string }) {
  const { t } = useI18n();
  return (
    <span className="inline-flex items-baseline gap-1">
      {t("inbox.notice.ref")}
      <Code>{id}</Code>
    </span>
  );
}

/** The line under the detail's title. */
export function NoticeMeta({
  notice,
  now,
}: {
  readonly notice: SystemNoticeItem;
  readonly now: number;
}) {
  const { locale } = useI18n();
  return (
    <>
      <span>{formatTableDateTime(notice.created_at, locale, { now })}</span>
      {notice.ref === null ? null : (
        <>
          <span aria-hidden="true">·</span>
          <NoticeRef id={notice.ref} />
        </>
      )}
    </>
  );
}

function Value({ parts }: { readonly parts: readonly NoticePart[] }) {
  const { t } = useI18n();
  const textOf = useNoticeText();
  const [only, ...others] = parts;
  if (only === undefined || !("person" in only) || others.length > 0) {
    return <span className="break-keep wrap-anywhere">{textOf(parts)}</span>;
  }
  const { person } = only;
  return (
    <span className="inline-flex min-w-0 items-baseline gap-2">
      <Avatar
        initials={personInitials(person.name)}
        className="size-5 self-center"
      />
      <Link
        to="/members"
        className="text-link hover:underline focus-visible:underline"
      >
        {person.name}
      </Link>
      {person.off ? (
        <span className="text-subtle-foreground">{t("inbox.notice.off")}</span>
      ) : null}
    </span>
  );
}

/** All a notice says under its title. */
export function NoticeBody({
  notice: { lines, note, more, links },
}: {
  readonly notice: Pick<DrawnNotice, "lines" | "note" | "more" | "links">;
}) {
  const { t } = useI18n();
  return (
    <div className="flex min-w-0 flex-col gap-4 py-1 empty:hidden">
      {lines.length > 0 ? (
        <KeyValueList
          variant="grid"
          className="grid-cols-[max-content_minmax(0,1fr)] gap-x-6 max-md:gap-x-4"
          items={lines.map(({ label, value }) => ({
            label,
            value: <Value parts={value} />,
          }))}
        />
      ) : null}
      {note === null ? null : (
        <p className="m-0 whitespace-pre-line break-keep text-control wrap-anywhere">
          {note}
        </p>
      )}
      {more.map(({ title, note: said, open }) => (
        <div
          key={open?.path ?? title}
          className="flex flex-col gap-1 text-control"
        >
          <h3 className="m-0 break-keep font-semibold text-control wrap-anywhere">
            {title}
          </h3>
          <p className="m-0 whitespace-pre-line break-keep wrap-anywhere">
            {said}
          </p>
          {open ? (
            <Link
              {...noticeTarget(open.path)}
              className="self-start text-link hover:underline focus-visible:underline"
            >
              {open.label}
            </Link>
          ) : null}
        </div>
      ))}
      {links.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-control">
          {links.map(({ label, url }) => (
            <li key={url}>
              <ExternalLink
                href={url}
                target="_blank"
                newTabLabel={t("slack.newTab")}
                className="wrap-anywhere"
              >
                {label}
              </ExternalLink>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function NoticeDetail({
  notice,
  opened,
}: {
  readonly notice: SystemNoticeItem;
  /** Opened over the list, where the panel is no column beside it. */
  readonly opened: boolean;
}) {
  const column = useDetailPanelColumn();
  const markRead = useReadNotice();
  const { id, open } = notice;
  const unseen = !notice.read && (column || opened);
  useEffect(() => {
    if (unseen) markRead(id);
  }, [unseen, id, markRead]);
  return (
    <>
      <NoticeBody notice={notice} />
      {open === null ? null : (
        <div data-window-answers>
          <Button asChild size="sm" variant="outline">
            <Link {...noticeTarget(open.path)}>
              {open.label}
              <ArrowRight aria-hidden="true" />
            </Link>
          </Button>
        </div>
      )}
    </>
  );
}
