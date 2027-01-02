import { Link, useLocation } from "@tanstack/react-router";
import type { SystemNoticeItem } from "@werft-ai/contracts";
import { useMinute } from "@werft-ai/react/components";
import { Button, formatTableDateTime } from "@werft-ai/ui";
import { Bell } from "lucide-react";
import { useState } from "react";
import { useMe } from "../auth/guard.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { useNoticeText, useSystemNotices } from "./system-notices.tsx";

const SHOWN_MS = 14 * 24 * 60 * 60 * 1000;
const STORED_AS = "werft.noticesClosed";

/**
 * The notices closed in this browser, for this login alone: whoever used
 * another login of the person's cannot close here what they did with it.
 */
function useClosed(login: string) {
  const [closed, setClosed] = useState<readonly string[]>(() => {
    try {
      const kept = JSON.parse(
        globalThis.localStorage?.getItem(STORED_AS) ?? "null",
      );
      return kept?.login === login && Array.isArray(kept.ids) ? kept.ids : [];
    } catch {
      return [];
    }
  });
  const close = (key: string, listed: readonly string[]) => {
    // What is listed no more needs no keeping.
    const ids = [...closed.filter((one) => listed.includes(one)), key];
    setClosed(ids);
    try {
      globalThis.localStorage?.setItem(
        STORED_AS,
        JSON.stringify({ login, ids }),
      );
    } catch {
      // Storage off: closed for this page only.
    }
  };
  return { closed, close };
}

/** A booked deletion that was called off since shows again, as another. */
const keyOf = ({ id, title }: SystemNoticeItem) =>
  `${id}:${title.map((part) => ("text" in part ? part.text : "")).join("")}`;

/** What the line on top has to say, or undefined while that is nothing. */
export function useNoticeBand() {
  const login = useMe()?.user?.login_session_id ?? "";
  const { items } = useSystemNotices();
  const { closed, close } = useClosed(login);
  const now = useMinute(true);
  // The list itself says it where it is open.
  const listed = useLocation({
    select: ({ pathname, search }) =>
      pathname.replace(/\/$/, "") === "/inbox" &&
      (search as { tab?: unknown }).tab === "notice",
  });
  const fresh = items.filter(
    ({ band, created_at }) =>
      band !== null && now - Date.parse(created_at) < SHOWN_MS,
  );
  const open = fresh.filter((item) => !closed.includes(keyOf(item)));
  // Of the reader's own account first.
  const notice = open.find(({ band }) => band === "first") ?? open[0];
  if (notice === undefined || listed) return undefined;
  return {
    notice,
    more: open.length - 1,
    close: () => close(keyOf(notice), fresh.map(keyOf)),
  };
}

/** The one line above every screen: a notice, and how many more there are. */
export function NoticeBand({
  notice,
  more,
  close,
}: NonNullable<ReturnType<typeof useNoticeBand>>) {
  const { t, locale } = useI18n();
  const textOf = useNoticeText();
  const now = useMinute(true);
  const target = {
    to: "/inbox",
    search: { tab: "notice", request: `notice:${notice.id}` } as never,
  } as const;
  return (
    <div
      aria-live="polite"
      data-slot="notice-band"
      className="relative flex min-h-12 items-center gap-3 border-b bg-panel px-4 py-1.5 text-control md:px-[var(--werft-gutter)]"
    >
      <Bell
        aria-hidden="true"
        className="size-4 flex-none text-subtle-foreground max-md:hidden"
        strokeWidth={1.5}
      />
      {/* One line on a phone; what it opens says all of it and when. */}
      <span className="flex min-w-0 flex-1 items-baseline gap-x-2 md:flex-wrap">
        <Link
          {...target}
          className="font-medium text-foreground wrap-anywhere max-md:truncate max-md:after:absolute max-md:after:inset-0"
        >
          {textOf(notice.title, now)}
        </Link>
        <span className="flex-none text-description text-subtle-foreground">
          <span className="max-md:hidden">
            {formatTableDateTime(notice.created_at, locale, {
              now,
              inSentence: true,
            })}
            {more > 0 ? " · " : null}
          </span>
          {more > 0 ? t("inbox.notice.more", { count: more }) : null}
        </span>
      </span>
      <span className="relative flex flex-none gap-2 max-md:-me-2">
        <Button asChild size="sm" variant="outline" className="max-md:hidden">
          <Link {...target}>{t("inbox.notice.see")}</Link>
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="max-md:px-2"
          onClick={close}
        >
          {t("inbox.notice.close")}
        </Button>
      </span>
    </div>
  );
}
