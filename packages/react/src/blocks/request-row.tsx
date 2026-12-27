import type { PendingRequest } from "@werft-ai/contracts";
import {
  Button,
  cn,
  FieldError,
  formatTableDateTime,
  Input,
  TOUCH_CLASS,
} from "@werft-ai/ui";
import { ChevronRight } from "lucide-react";
import {
  type MouseEvent,
  type ReactNode,
  type Ref,
  useId,
  useRef,
  useState,
} from "react";
import type { PermissionRequest } from "../components/session/approval-card.tsx";
import { Busy } from "../components/session/busy.tsx";
import { CallView } from "../components/session/call-view.tsx";
import { ClassifierNote } from "../components/session/classifier-note.tsx";
import { useExpired, useExpiryFocus } from "../components/session/expiry.ts";
import { folderText } from "../components/session/input-view.tsx";
import {
  type QuestionAnswer,
  QuestionCard,
  type QuestionRequest,
} from "../components/session/question-card.tsx";
import { ToAgentNote } from "../components/session/to-agent-note.tsx";
import { isReadFirst, requestTitle, waitedWords } from "./request-words.tsx";
import { inputNamesOf, useBlockText } from "./text.ts";

const MINUTE = 60_000;
/** A request waiting longer than this has its wait in the attention colour. */
const LATE_AFTER = 60 * MINUTE;
/** A row that has just come under the pointer takes no press this long. */
const NEW_FOR = 500;

const ANSWER = "h-9 min-w-14 max-md:h-10 max-md:min-w-13";

export interface RequestRowProps {
  /** An answer to it is on its way. */
  readonly pending: boolean;
  /** Another answer is on its way. */
  readonly blocked: boolean;
  /** This reader may not answer it: the row has no buttons. */
  readonly readOnly: boolean;
  /** Why, where the list has not said so of every request. */
  readonly reason: string | undefined;
  readonly error: string | undefined;
  /** What is said once it has lapsed. */
  readonly expiredText: string;
  /** It came while the list was already on the screen. */
  readonly arrived: boolean;
}

/**
 * Drops a click that lands on a row in its first half second: it was meant
 * for what stood there before.
 */
function useArrival(arrived: boolean) {
  const born = useRef<number | null>(null);
  born.current ??= performance.now();
  return arrived
    ? {
        onClickCapture: (event: MouseEvent) => {
          if (
            event.detail > 0 &&
            performance.now() - (born.current ?? 0) < NEW_FOR
          ) {
            event.preventDefault();
            event.stopPropagation();
          }
        },
      }
    : undefined;
}

/** Until when it can be answered, and how long it has waited. */
export function RequestWait({
  request,
  now,
}: {
  readonly request: PendingRequest;
  readonly now: number;
}) {
  const { t, locale } = useBlockText();
  // One that lapsed while its session stays paused on it still takes an
  // answer, and says so where its deadline was.
  if (request.expired === true) return t("session.pending.expiredHeld");
  const waited = Math.max(0, now - Date.parse(request.created_at));
  return (
    <>
      {t("request.until", {
        at: formatTableDateTime(request.expires_at, locale, {
          now,
          inSentence: true,
        }),
      })}
      <span aria-hidden="true"> · </span>
      <span
        data-late={waited > LATE_AFTER || undefined}
        className="data-late:text-[var(--werft-tone-attention-fg)]"
      >
        {waitedWords(t, Math.floor(waited / MINUTE))}
      </span>
    </>
  );
}

function Lapsed({
  text,
  ref,
}: {
  readonly text: string;
  readonly ref: Ref<HTMLParagraphElement>;
}) {
  return (
    <p
      ref={ref}
      tabIndex={-1}
      className="m-0 text-description text-muted-foreground"
    >
      {text}
    </p>
  );
}

/** What a call would do, the whole of it, with why it is asked. */
export function RequestCall({
  request,
}: {
  readonly request: PermissionRequest;
}) {
  const { t } = useBlockText();
  const place = request.summary?.folder;
  const { folder } = inputNamesOf(t);
  return (
    <>
      <ClassifierNote
        classifier={request.classifier}
        messages={{
          blocked: t("session.pending.classifierBlocked"),
          unavailable: t("session.pending.classifierUnavailable"),
          reason: (reason) => t("session.pending.classifierReason", { reason }),
          unavailableReason: t("session.pending.classifierUnavailableReason"),
          once: t("session.pending.classifierOnce"),
        }}
      />
      <CallView
        tool={request.tool}
        input={request.input}
        whole={true}
        said={[requestTitle(t, request).text]}
        facts={
          place === undefined || folder === undefined
            ? []
            : [
                {
                  id: "call-folder",
                  label: folder.label,
                  value: (
                    <span className="wrap-anywhere">
                      {folderText(place, folder)}
                    </span>
                  ),
                },
              ]
        }
      />
      <ToAgentNote tool={request.tool} note={t("session.pending.toAgent")} />
    </>
  );
}

/**
 * The denial that carries a reason, opened by who chooses to write one: the
 * row's own button denies at one press.
 */
export function DenyWithReason({
  pending,
  blocked,
  onDeny,
  lead,
}: {
  readonly pending: boolean;
  readonly blocked: boolean;
  readonly onDeny: (reason: string) => void;
  /** What stands before the button, on its line. */
  readonly lead?: ReactNode;
}) {
  const { t } = useBlockText();
  const [writing, setWriting] = useState(false);
  const [reason, setReason] = useState("");
  const id = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const send = () => {
    if (!blocked && !pending) onDeny(reason.trim());
  };
  return (
    <>
      <div className="flex min-h-5 flex-wrap items-center justify-between gap-x-4 text-description text-muted-foreground">
        <span>{lead}</span>
        <button
          ref={toggle}
          type="button"
          aria-expanded={writing}
          aria-controls={writing ? id : undefined}
          onClick={() => setWriting((open) => !open)}
          className={cn(
            TOUCH_CLASS,
            "rounded-control text-link underline-offset-3 hover:underline",
          )}
        >
          {t("session.answer.denyReasonOpen")}
        </button>
      </div>
      {writing ? (
        <div id={id} className="flex gap-2">
          <Input
            // It opens from a button press, to be written in.
            autoFocus
            aria-label={t("session.answer.denyReason")}
            placeholder={t("session.answer.denyReason")}
            value={reason}
            maxLength={1000}
            readOnly={pending}
            className="h-9 max-md:h-10"
            onChange={(event) => setReason(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229)
                return;
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setWriting(false);
                toggle.current?.focus();
              } else if (event.key === "Enter") {
                event.preventDefault();
                if (!event.repeat) send();
              }
            }}
          />
          <Button
            type="button"
            variant="outline"
            className={cn(ANSWER, "flex-none")}
            disabled={blocked && !pending}
            aria-disabled={pending || undefined}
            once={true}
            onClick={send}
          >
            {t("session.answer.deny")}
          </Button>
        </div>
      ) : null}
    </>
  );
}

/**
 * A permission on one line: what will happen, its two answers at the line's
 * end, the rest behind the line. The words are the button that opens it.
 */
export function PermissionRow({
  request,
  pending,
  blocked,
  readOnly,
  reason,
  error,
  expiredText,
  arrived,
  onAllow,
  onDeny,
}: RequestRowProps & {
  readonly request: PermissionRequest;
  readonly onAllow: () => void;
  readonly onDeny: (reason: string) => void;
}) {
  const { t } = useBlockText();
  const id = useId();
  const now = Date.now();
  const [open, setOpen] = useState(() => isReadFirst(request));
  const [denying, setDenying] = useState(false);
  const expired = useExpired(request, now);
  const { noticeRef, within } = useExpiryFocus(expired);
  const arrival = useArrival(arrived);
  const title = requestTitle(t, request);
  const deny = (why: string) => {
    setDenying(true);
    onDeny(why);
  };
  return (
    <article
      aria-labelledby={`${id}-title`}
      aria-busy={pending || undefined}
      data-slot="approval-row"
      data-expired={expired || undefined}
      className="flex min-w-0 flex-col gap-3 p-3"
      {...within}
      {...arrival}
    >
      <div className="flex min-w-0 items-center gap-3 max-md:gap-2">
        <button
          id={`${id}-title`}
          type="button"
          data-request-title=""
          aria-expanded={open}
          aria-controls={`${id}-more`}
          onClick={() => setOpen(!open)}
          className="flex min-h-9 min-w-0 flex-1 items-center gap-3 rounded-control text-left text-control leading-5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring max-md:gap-2"
        >
          <span className="min-w-0 break-keep wrap-anywhere">
            {title.node}
            {/* A word joiner holds the mark to the last word. */}
            <span aria-hidden="true" className="before:content-['\2060']">
              <i className="ml-2 inline-block size-2 rounded-full -translate-y-px bg-[var(--werft-tone-attention-fg)]" />
            </span>
          </span>
          <ChevronRight
            aria-hidden="true"
            strokeWidth={1.5}
            className={cn(
              "ml-auto size-4 flex-none text-subtle-foreground transition-transform motion-reduce:transition-none",
              open && "rotate-90",
            )}
          />
        </button>
        {expired || readOnly ? null : (
          <span className="flex flex-none gap-2">
            {/* While sending, not `disabled`: Chrome takes focus off a
                disabled button, and the keyboard would lose its place. */}
            <Button
              type="button"
              variant="outline"
              className={ANSWER}
              disabled={blocked && !pending}
              aria-disabled={pending || undefined}
              aria-label={t("request.deny", { request: title.text })}
              once={true}
              onClick={() => {
                if (!blocked && !pending) deny("");
              }}
            >
              <Busy shown={pending && denying} />
              {t("session.answer.deny")}
            </Button>
            <Button
              type="button"
              className={ANSWER}
              disabled={blocked && !pending}
              aria-disabled={pending || undefined}
              aria-label={t("request.allow", { request: title.text })}
              once={true}
              onClick={() => {
                if (blocked || pending) return;
                setDenying(false);
                onAllow();
              }}
            >
              <Busy shown={pending && !denying} />
              {t("session.answer.allow")}
            </Button>
          </span>
        )}
      </div>
      {error === undefined ? null : <FieldError>{error}</FieldError>}
      {expired ? <Lapsed text={expiredText} ref={noticeRef} /> : null}
      {reason === undefined ? null : (
        <p className="m-0 text-description text-muted-foreground">{reason}</p>
      )}
      <div
        id={`${id}-more`}
        hidden={!open}
        className={cn("min-w-0 flex-col gap-3", open && "flex")}
      >
        <RequestCall request={request} />
        {expired ? null : !readOnly ? (
          <DenyWithReason
            lead={<RequestWait request={request} now={now} />}
            pending={pending}
            blocked={blocked}
            onDeny={deny}
          />
        ) : (
          <p className="m-0 text-description text-muted-foreground">
            <RequestWait request={request} now={now} />
          </p>
        )}
      </div>
    </article>
  );
}

/** A question whose answers are its options, one press each. */
export const isChoice = (request: QuestionRequest): boolean => {
  const [only] = request.questions;
  return (
    request.questions.length === 1 &&
    only !== undefined &&
    !only.multi_select &&
    only.options.length > 0
  );
};

/**
 * Whether what is typed in the message box may be the question's answer: it
 * asks one thing and takes an answer of one's own.
 */
export const takesTyped = (request: QuestionRequest): boolean =>
  request.questions.length === 1 &&
  request.questions[0]?.allow_free_text === true;

/**
 * A question on one line: its words and its options. One the options and the
 * message box cannot answer keeps its form.
 */
export function QuestionRow({
  request,
  pending,
  blocked,
  readOnly,
  reason,
  error,
  expiredText,
  arrived,
  typed,
  onSubmit,
}: RequestRowProps & {
  readonly request: QuestionRequest;
  /** The message box under the row takes an answer of one's own. */
  readonly typed: boolean;
  readonly onSubmit: (answers: QuestionAnswer[]) => void;
}) {
  const { t, locale } = useBlockText();
  const id = useId();
  const now = Date.now();
  const expired = useExpired(request, now);
  const { noticeRef, within } = useExpiryFocus(expired);
  const arrival = useArrival(arrived);
  const [picked, setPicked] = useState<string | null>(null);
  const [only] = request.questions;
  const onOneLine =
    only !== undefined &&
    (typed ? takesTyped(request) : !only.allow_free_text) &&
    (isChoice(request) || only.options.length === 0);
  const title = requestTitle(t, request);
  return (
    <article
      aria-labelledby={onOneLine ? `${id}-title` : undefined}
      aria-label={onOneLine ? undefined : t("session.pending.question")}
      aria-busy={pending || undefined}
      data-slot="question-row"
      data-expired={expired || undefined}
      className="flex min-w-0 flex-col gap-3 p-3"
      {...within}
      {...arrival}
    >
      {onOneLine ? (
        <div className="flex min-w-0 items-center gap-3 max-md:flex-col max-md:items-stretch">
          <p
            id={`${id}-title`}
            className="m-0 min-w-0 flex-1 whitespace-pre-wrap text-control break-keep wrap-anywhere"
          >
            {title.node}
          </p>
          {expired || readOnly || only.options.length === 0 ? null : (
            <fieldset
              aria-labelledby={`${id}-title`}
              className="m-0 flex min-w-0 max-w-1/2 flex-wrap justify-end gap-2 border-0 p-0 max-md:max-w-none"
            >
              {only.options.map((option) => (
                <Button
                  key={option.option_id}
                  type="button"
                  variant="outline"
                  className={cn(
                    ANSWER,
                    "h-auto min-h-9 max-w-full whitespace-normal py-1.5 wrap-anywhere max-md:h-auto max-md:min-h-10 max-md:flex-1",
                  )}
                  disabled={blocked && !pending}
                  aria-disabled={pending || undefined}
                  once={true}
                  onClick={() => {
                    if (blocked || pending) return;
                    setPicked(option.option_id);
                    onSubmit([
                      {
                        question_id: only.question_id,
                        selected_option_ids: [option.option_id],
                      },
                    ]);
                  }}
                >
                  <Busy shown={pending && picked === option.option_id} />
                  {option.label}
                </Button>
              ))}
            </fieldset>
          )}
        </div>
      ) : (
        <QuestionCard
          variant="plain"
          request={request}
          locale={locale}
          pending={pending}
          disabled={blocked || readOnly}
          messages={{
            title: t("session.pending.question"),
            expires: (at) => t("request.until", { at }),
            expired: expiredText,
            freeText: t("session.answer.freeText"),
            answerDirect: t("session.answer.direct"),
            unanswered: t("session.answer.unanswered"),
            submit: t("session.answer.submit"),
          }}
          onSubmit={onSubmit}
        />
      )}
      {error === undefined ? null : <FieldError>{error}</FieldError>}
      {expired ? (
        onOneLine ? (
          <Lapsed text={expiredText} ref={noticeRef} />
        ) : null
      ) : (
        <p className="m-0 text-description text-muted-foreground">
          <RequestWait request={request} now={now} />
        </p>
      )}
      {reason === undefined ? null : (
        <p className="m-0 text-description text-muted-foreground">{reason}</p>
      )}
    </article>
  );
}
