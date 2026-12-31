import type { UseInfiniteQueryResult } from "@tanstack/react-query";
import { useFollowEnd } from "@werft-ai/react/components";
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
  head,
  lead,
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
  /** Scrolls away with the messages, first above them. */
  readonly head?: ReactNode;
  /** Above the first message read, under the way to the earlier ones. */
  readonly lead?: ReactNode;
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
      className="flex h-full min-h-0 min-w-0 flex-col gap-4"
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
        // With a head in it, it begins at the line on top: a thumb needs that
        // room to press the head's first line.
        className={cn(
          "relative flex min-h-64 min-w-0 grow basis-0 flex-col gap-4 overflow-x-hidden overflow-y-auto pb-2 [overflow-anchor:none] data-scrolled:[mask-image:linear-gradient(transparent,black_var(--werft-space-4))] md:pt-4",
          head && "max-md:-mt-4 max-md:pt-4",
        )}
      >
        {head}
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
        {lead}
        {children}
      </section>
      <div className="sticky bottom-0 bg-background pb-4">{foot}</div>
    </div>
  );
}
