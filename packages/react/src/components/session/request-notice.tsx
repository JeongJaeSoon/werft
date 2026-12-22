import {
  cn,
  formatTableDateTime,
  Text,
  type TimestampLocale,
} from "@werft-ai/ui";
import type { JSX, Ref } from "react";

const MINUTE = 60_000;
/** A request waiting longer than this has its wait in the attention colour. */
const LATE_AFTER = 60 * MINUTE;

export interface RequestNoticeMessages {
  /** Takes the formatted deadline; "…까지 답할 수 있습니다". */
  readonly expires: (at: string) => string;
  readonly expired: string;
  /** Takes the whole minutes waited; without it only the deadline shows. */
  readonly waited?: ((minutes: number) => string) | undefined;
}

/**
 * The head line's right end: how long the request has waited and until when
 * it can be answered, or that it lapsed. The wait turns to the attention
 * colour past an hour.
 */
export function RequestNotice({
  request,
  expired,
  now,
  locale,
  messages,
  noticeRef,
}: {
  readonly request: {
    created_at: string;
    expires_at: string;
    expired?: true | undefined;
  };
  readonly expired: boolean;
  readonly now: number;
  readonly locale: TimestampLocale;
  readonly messages: RequestNoticeMessages;
  readonly noticeRef: Ref<HTMLParagraphElement>;
}): JSX.Element {
  const waitedMs = Math.max(0, now - Date.parse(request.created_at));
  const late = waitedMs > LATE_AFTER;
  return (
    <Text
      ref={noticeRef}
      variant="meta"
      tabIndex={expired ? -1 : undefined}
      data-late={(late && !expired) || undefined}
      className={cn(
        late && !expired && "text-[var(--werft-tone-attention-fg)]",
      )}
    >
      {expired
        ? messages.expired
        : [
            // A lapsed request held for an answer says so where the deadline
            // was, and has no wait to count.
            request.expired === true
              ? undefined
              : messages.waited?.(Math.floor(waitedMs / MINUTE)),
            messages.expires(
              formatTableDateTime(request.expires_at, locale, {
                now,
                inSentence: true,
              }),
            ),
          ]
            .filter(Boolean)
            .join(" · ")}
    </Text>
  );
}
