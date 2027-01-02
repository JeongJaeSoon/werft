import type { UseInfiniteQueryResult } from "@tanstack/react-query";
import { CHAT_SCROLL, useFollowEnd } from "@werft-ai/react/components";
import { Button, cn } from "@werft-ai/ui";
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { LoadFailure } from "../components/load-failure.tsx";
import { useI18n } from "../i18n/i18n.tsx";

/** Where a line of the talk is found by the message it holds. */
export const talkLineId = (messageId: string) => `talk-${messageId}`;

/**
 * Messages that scroll over their composer, the newest at the end: earlier
 * pages go in above without moving what is being read.
 */
export function DmScroll({
  scope,
  latest,
  read,
  sought = null,
  onSought,
  foot,
  children,
}: {
  /** Another scope starts at its end again. */
  readonly scope: string;
  /** Changes when something arrives at the end. */
  readonly latest: string;
  readonly read: UseInfiniteQueryResult<{ readonly pages: readonly unknown[] }>;
  /** A message to bring into view, earlier pages read until it is there. */
  readonly sought?: string | null;
  readonly onSought?: () => void;
  readonly foot: ReactNode;
  readonly children: ReactNode;
}) {
  const { t } = useI18n();
  const follow = useFollowEnd(scope, latest);
  const list = follow.element;
  const [scrolled, setScrolled] = useState(false);
  const heightBefore = useRef<number | null>(null);
  const pages = read.data?.pages.length ?? 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when a page arrives
  useLayoutEffect(() => {
    if (list === null || heightBefore.current === null) return;
    list.scrollTop += list.scrollHeight - heightBefore.current;
    heightBefore.current = null;
  }, [pages]);
  // A read of the newest under way is waited for, not cut, and one that cuts
  // this page's read is followed by another try.
  const readEarlier = async () => {
    for (;;) {
      heightBefore.current = list?.scrollHeight ?? null;
      const next = await read.fetchNextPage({ cancelRefetch: false });
      if (next.isError) heightBefore.current = null;
      if (next.isError || !next.hasNextPage) return next;
      if ((next.data?.pages.length ?? 0) > pages) return next;
    }
  };

  const seek = useEffectEvent(async (messageId: string) => {
    const line = list?.ownerDocument.getElementById(talkLineId(messageId));
    if (line) {
      follow.leaveEnd();
      line.scrollIntoView({ block: "center" });
      line.focus({ preventScroll: true });
      onSought?.();
    } else if (!read.hasNextPage || (await readEarlier()).isError) onSought?.();
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: looks again when a page arrives
  useEffect(() => {
    if (sought !== null && list !== null) void seek(sought);
  }, [sought, list, pages]);

  return (
    <div
      data-slot="dm-scroll"
      // Alone on the page the words keep to the eight columns in its middle.
      className="flex h-full min-h-0 min-w-0 flex-col gap-4 [--talk-end:max(--spacing(0),calc(100%-var(--werft-w-settings)-var(--talk-start)))] [--talk-start:max(--spacing(0),round(nearest,calc((100%-var(--werft-w-settings))/2),--spacing(29)))]"
      // Whoever sends wants to see the reply, wherever they had scrolled.
      onSubmit={follow.toEnd}
    >
      {read.isError ? (
        <LoadFailure
          error={read.error}
          kept
          stale={t("dm.messages.stale")}
          onRetry={() => void read.refetch()}
        />
      ) : null}
      <section
        ref={follow.ref}
        onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 0)}
        data-scrolled={scrolled || undefined}
        aria-label={t("dm.messages.title")}
        // A keyboard needs a stop to scroll it once it overflows.
        tabIndex={follow.scrollable ? 0 : -1}
        // `relative` keeps its hidden words (`sr-only`, placed absolutely) in
        // this scroll: out of it they stretch the page past the window.
        // What has gone up fades before the line over it.
        className={cn(
          "relative flex min-h-64 min-w-0 grow basis-0 flex-col gap-4 overflow-x-hidden overflow-y-auto pt-2 pb-2 [overflow-anchor:none] data-scrolled:[mask-image:linear-gradient(transparent,black_var(--werft-space-4))] md:pt-4",
          CHAT_SCROLL,
          "ps-(--talk-start) pe-[calc(var(--talk-end)+--spacing(4))]",
        )}
      >
        {read.hasNextPage ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="flex-none self-center"
            disabled={read.isFetchingNextPage}
            onClick={async () => {
              // The button goes away with the last page; the list keeps focus.
              if (!(await readEarlier()).hasNextPage)
                list?.focus({ preventScroll: true });
            }}
          >
            {t("dm.messages.earlier")}
          </Button>
        ) : null}
        {children}
      </section>
      <div className="sticky bottom-0 bg-background ps-(--talk-start) pe-(--talk-end) pb-4">
        {foot}
      </div>
    </div>
  );
}
