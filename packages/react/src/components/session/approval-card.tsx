import type { PendingRequest, ToolVerbMessage } from "@werft-ai/contracts";
import {
  Button,
  CodeBlock,
  cn,
  FieldError,
  RequestCard,
  Text,
  type TimestampLocale,
  TOUCH_CLASS,
} from "@werft-ai/ui";
import { ChevronRight, ShieldCheck } from "lucide-react";
import { type JSX, type ReactNode, useId, useState } from "react";

import { DenyReason, ReasonToggle } from "./answer-form.tsx";
import { Busy } from "./busy.tsx";
import {
  ClassifierNote,
  type ClassifierNoteMessages,
} from "./classifier-note.tsx";
import { useExpired, useExpiryFocus } from "./expiry.ts";
import { readWhole } from "./input-text.ts";
import { FolderLine, InputView, type InputViewNames } from "./input-view.tsx";
import { RequestNotice } from "./request-notice.tsx";
import { ToAgentNote } from "./to-agent-note.tsx";

export type PermissionRequest = Extract<PendingRequest, { kind: "permission" }>;

export interface ApprovalCardMessages {
  /** Names the card for screen readers: what asks, and for which tool. */
  readonly title: (tool: string) => string;
  /** The bold line by the shield: "승인 대기". Falls back to `title`. */
  readonly heading?: string | undefined;
  /** Words the verb of the request's `summary`; without it no summary shows. */
  readonly summary?: ((verb: ToolVerbMessage) => string) | undefined;
  /** Words a call auto mode refused; without it no such note shows. */
  readonly classifier?: ClassifierNoteMessages | undefined;
  /** Under what a request sends another agent; without it no such line shows. */
  readonly toAgent?: string | undefined;
  /** Names the folded view of the tool input. */
  readonly input: string;
  /** Names the values that view lists. */
  readonly inputNames: InputViewNames;
  /** Takes the formatted expiry time. */
  readonly expires: (at: string) => string;
  readonly expired: string;
  /** Takes the whole minutes waited; without it the head shows only the deadline. */
  readonly waited?: ((minutes: number) => string) | undefined;
  readonly allow: string;
  readonly deny: string;
  /** The label of the denial's reason field, which may stay empty. */
  readonly denyReason: string;
  /** The text button that unfolds the reason field. */
  readonly denyReasonOpen: string;
}

export interface ApprovalCardProps {
  readonly request: PermissionRequest;
  readonly messages: ApprovalCardMessages;
  readonly onAllow: () => void;
  /** Takes the trimmed reason; empty when the person gave none. */
  readonly onDeny: (reason: string) => void;
  /** An answer was sent and its receipt has not come back. */
  readonly pending?: boolean | undefined;
  /** The reader may not answer; the screen says why next to the card. */
  readonly disabled?: boolean | undefined;
  /** Why the last answer was refused. */
  readonly error?: string | undefined;
  /** Epoch ms the expiry is compared against; the screen's clock. */
  readonly now?: number | undefined;
  readonly locale?: TimestampLocale | undefined;
  /** What the request belongs to, such as a link to its session; shown on the title line. */
  readonly subject?: ReactNode;
  readonly className?: string | undefined;
}

export function ApprovalCard({
  request,
  messages,
  onAllow,
  onDeny,
  pending = false,
  disabled = false,
  error,
  now = Date.now(),
  locale = "ko",
  subject,
  className,
}: ApprovalCardProps): JSX.Element {
  const titleId = useId();
  const [reason, setReason] = useState("");
  const [denying, setDenying] = useState(false);
  const [writing, setWriting] = useState(false);
  const [inputOpen, setInputOpen] = useState(readWhole(request.tool));
  const inputId = `${titleId}-input`;
  const reasonId = `${titleId}-reason`;
  const expired = useExpired(request, now);
  const { noticeRef, within } = useExpiryFocus(expired);
  const blocked = pending || disabled;
  const summary =
    request.summary !== undefined && messages.summary !== undefined
      ? request.summary
      : undefined;

  return (
    <RequestCard
      titleId={titleId}
      icon={ShieldCheck}
      title={messages.heading ?? messages.title(request.tool)}
      label={messages.title(request.tool)}
      subject={subject}
      notice={
        <RequestNotice
          request={request}
          expired={expired}
          now={now}
          locale={locale}
          messages={messages}
          noticeRef={noticeRef}
        />
      }
      slot="approval-card"
      aria-busy={pending || undefined}
      data-expired={expired || undefined}
      className={className}
      {...within}
    >
      {summary !== undefined && messages.summary !== undefined ? (
        <div data-slot="tool-summary" className="flex min-w-0 flex-col gap-2">
          <Text className="text-control [overflow-wrap:anywhere]">
            <span className="text-muted-foreground">
              {messages.summary(summary.verb)}
            </span>
            {summary.target === null ? null : (
              <>
                {" "}
                <code className="rounded-control bg-muted px-1.5 py-0.5 font-mono text-caption">
                  {summary.target}
                </code>
              </>
            )}
          </Text>
          {summary.excerpt === null ? null : (
            <CodeBlock className="max-h-24 overflow-y-auto">
              {summary.excerpt}
            </CodeBlock>
          )}
        </div>
      ) : null}
      <FolderLine request={request} names={messages.inputNames} />
      <ToAgentNote tool={request.tool} note={messages.toAgent} />
      <ClassifierNote
        classifier={request.classifier}
        messages={messages.classifier}
      />
      <FieldError>{error}</FieldError>
      {expired ? null : (
        <div className="mt-1 flex flex-wrap items-center gap-2 max-md:gap-y-4">
          {/* While sending, not `disabled`: Chrome takes focus off a disabled
              button, and the keyboard would lose its place. */}
          <Button
            type="button"
            size="sm"
            className="border border-transparent px-2.5"
            disabled={blocked && !pending}
            aria-disabled={pending || undefined}
            once={true}
            onClick={() => {
              if (blocked) return;
              setDenying(false);
              onAllow();
            }}
          >
            <Busy shown={pending && !denying} />
            {messages.allow}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="border-border-strong bg-card px-2.5"
            disabled={blocked && !pending}
            aria-disabled={pending || undefined}
            once={true}
            onClick={() => {
              if (blocked) return;
              setDenying(true);
              onDeny(writing ? reason.trim() : "");
            }}
          >
            <Busy shown={pending && denying} />
            {messages.deny}
          </Button>
          <ReasonToggle
            open={writing}
            controls={reasonId}
            onToggle={() => setWriting((open) => !open)}
          >
            {messages.denyReasonOpen}
          </ReasonToggle>
          <InputToggle
            open={inputOpen}
            controls={inputId}
            onToggle={() => setInputOpen((open) => !open)}
          >
            {messages.input}
          </InputToggle>
        </div>
      )}
      {expired || !writing ? null : (
        <DenyReason
          id={reasonId}
          value={reason}
          onChange={setReason}
          label={messages.denyReason}
          readOnly={pending}
        />
      )}
      <div
        id={inputId}
        className={cn(
          "mt-1 min-w-0 flex-col gap-2",
          inputOpen || expired ? "flex" : "hidden",
        )}
      >
        <InputView
          request={request}
          names={{ ...messages.inputNames, folder: undefined }}
        />
      </div>
    </RequestCard>
  );
}

function InputToggle({
  open,
  controls,
  onToggle,
  children,
}: {
  readonly open: boolean;
  readonly controls: string;
  readonly onToggle: () => void;
  readonly children: ReactNode;
}): JSX.Element {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={controls}
      onClick={onToggle}
      className={cn(
        TOUCH_CLASS,
        "inline-flex items-center gap-1 rounded-control py-px text-caption text-muted-foreground hover:text-foreground",
      )}
    >
      <ChevronRight
        className={cn(
          "size-3 transition-transform motion-reduce:transition-none",
          open && "rotate-90",
        )}
        strokeWidth={1.5}
        aria-hidden="true"
      />
      {children}
    </button>
  );
}
