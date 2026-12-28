import type { PendingRequest } from "@werft-ai/contracts";
import { Badge, cn, RowAction } from "@werft-ai/ui";
import { ChevronDown } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useExpired, useExpiryFocus } from "../components/session/expiry.ts";

/**
 * A question as a list line: what it asks and until when, its form folded
 * below so every line in the list keeps one height until opened. The form
 * stays mounted while folded and keeps what was chosen.
 */
export function SummaryQuestion({
  request,
  heading,
  badge,
  meta,
  messages,
  children,
}: {
  readonly request: Extract<PendingRequest, { kind: "question" }>;
  readonly heading: ReactNode;
  readonly badge: string;
  readonly meta: ReactNode;
  readonly messages: {
    readonly open: string;
    readonly expires: string;
    readonly expired: string;
  };
  readonly children: ReactNode;
}) {
  const formId = useId();
  const formRef = useRef<HTMLDivElement>(null);
  const focusOnOpen = useRef(false);
  const [open, setOpen] = useState(false);
  const expired = useExpired(request, Date.now());
  // Expiry takes the line's toggle away; the form's own notice may be hidden.
  const { noticeRef, within } = useExpiryFocus(expired);
  const prompt = request.questions[0]?.prompt;

  useEffect(() => {
    if (open && focusOnOpen.current) {
      formRef.current
        ?.querySelector<HTMLElement>(
          "button:not(:disabled), input:not(:disabled), textarea:not(:disabled)",
        )
        ?.focus();
    }
    focusOnOpen.current = false;
  }, [open]);

  return (
    <>
      <div
        className="flex min-h-[var(--werft-row-min-height)] flex-wrap items-center justify-end gap-x-4 gap-y-2 px-[var(--werft-row-padding-x)] py-[var(--werft-row-padding-y)]"
        {...within}
      >
        <div className="flex min-w-0 flex-1 basis-60 flex-col gap-0.5">
          <p className="m-0 flex min-w-0 items-center gap-2 font-medium text-control leading-5">
            <span className="min-w-0 truncate">{heading}</span>
            {/* One short word: the name gives way, never the badge. */}
            <Badge variant="amber" className="shrink-0">
              {badge}
            </Badge>
          </p>
          {/* Open, the form below asks it in full. */}
          {prompt === undefined || open ? null : (
            <p className="m-0 truncate text-control leading-5">{prompt}</p>
          )}
          <p
            ref={noticeRef}
            tabIndex={expired ? -1 : undefined}
            className="m-0 text-caption text-muted-foreground leading-4 [overflow-wrap:anywhere]"
          >
            {meta}
            {meta === undefined ? null : <span aria-hidden="true"> · </span>}
            {expired ? messages.expired : messages.expires}
          </p>
        </div>
        {expired ? null : (
          <RowAction
            className="shrink-0"
            once={false}
            aria-expanded={open}
            aria-controls={formId}
            onClick={() => {
              focusOnOpen.current = !open;
              setOpen(!open);
            }}
          >
            {messages.open}
            <ChevronDown
              className={cn(
                "transition-transform motion-reduce:transition-none",
                open && "rotate-180",
              )}
              aria-hidden="true"
            />
          </RowAction>
        )}
      </div>
      <div
        ref={formRef}
        id={formId}
        // Open past its expiry, the form stays: its notice takes the focus.
        hidden={!open}
        className="px-[var(--werft-row-padding-x)] pb-[var(--werft-row-padding-y)]"
      >
        {children}
      </div>
    </>
  );
}
