import type { PendingRequest } from "@werft-ai/contracts";
import {
  type ButtonProps,
  FieldError,
  formatRelativeTime,
  formatTableDateTime,
  RefusalNote,
  RequestAnswer,
  RequestAnswers,
  RequestLine,
  RequestSplitAnswer,
  RowMenuItem,
  VisibleText,
} from "@werft-ai/ui";
import {
  type MouseEvent,
  type ReactNode,
  type Ref,
  useId,
  useRef,
  useState,
} from "react";
import type { PermissionRequest } from "../components/session/approval-card.tsx";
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
import { sessionRuleWords } from "./request-rules.ts";
import {
  classifierMessages,
  openedTitle,
  requestTitle,
  waitedWords,
} from "./request-words.tsx";
import { inputNamesOf, useBlockText } from "./text.ts";

const MINUTE = 60_000;
/** A request waiting longer than this has its wait in the attention colour. */
const LATE_AFTER = 60 * MINUTE;
/** With less than this left, a folded request says so too. */
const SOON = 10 * MINUTE;
/** A request that has just come up takes no press this long. */
const NEW_FOR = 500;

export interface RequestLineProps {
  /** An answer to it is on its way. */
  readonly pending: boolean;
  /** Another answer is on its way. */
  readonly blocked: boolean;
  /** This reader may not answer it: the row has no buttons. */
  readonly readOnly: boolean;
  /** Who may, where the list has not said so of every request. */
  readonly reason: string | undefined;
  readonly error: string | undefined;
  /** What is said once it has lapsed. */
  readonly expiredText: string;
}

/**
 * Drops a press that lands in a request's first half second: it was meant for
 * what stood there before, such as the request answered just now. A key
 * press, whose `detail` is 0, goes where the keyboard is.
 *
 * With `at`, its place in a list, it arrives by moving there, not by being
 * drawn. With `asFirst`, nothing stood there before.
 */
export function useArrival({
  at,
  asFirst = at !== undefined,
}: {
  readonly at?: number | undefined;
  readonly asFirst?: boolean | undefined;
} = {}) {
  const born = useRef<number | null>(null);
  const stood = useRef(at);
  if (!asFirst) born.current ??= performance.now();
  if (stood.current !== at) {
    stood.current = at;
    born.current = performance.now();
  }
  return {
    onClickCapture: (event: MouseEvent) => {
      if (
        event.detail > 0 &&
        born.current !== null &&
        performance.now() - born.current < NEW_FOR
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
  };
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

type Confirm = NonNullable<PermissionRequest["confirm"]>;

/** How a permission is allowed: this call, the session's, or as its server offers. */
export type PermissionAllow = {
  readonly remember?: "session";
  readonly choice?: string;
};

/** What a lasting choice reaches, for how long, and who alone may give it. */
function lastingWords(
  t: ReturnType<typeof useBlockText>["t"],
  { account: { owner }, lasting_answerable, lasting_days }: Confirm,
): string {
  return [
    // Known only of Google's, the one server whose options are.
    ...(lasting_days === undefined ? [t("request.confirm.unknown")] : []),
    ...(lasting_answerable === false
      ? [t(`request.confirm.who.${owner}`)]
      : []),
    t(`request.confirm.reach.${owner}`),
    ...(lasting_days === undefined
      ? []
      : [t("request.confirm.days", { days: lasting_days })]),
  ].join(" ");
}

/** What the call's MCP server itself asks, in its words, which are not trusted. */
function ServerAsks({ confirm }: { readonly confirm: Confirm }) {
  const { t } = useBlockText();
  return (
    <div data-slot="server-asks" className="flex min-w-0 flex-col gap-1">
      <p className="m-0 text-description text-muted-foreground wrap-anywhere">
        <VisibleText
          text={t("request.confirm.asks", { server: confirm.server })}
        />
      </p>
      <p className="m-0 whitespace-pre-wrap text-control wrap-anywhere">
        <VisibleText text={confirm.message} />
      </p>
      {confirm.options.some(({ kind }) => kind === "lasting") ? (
        <p className="m-0 text-description text-muted-foreground">
          {lastingWords(t, confirm)}
        </p>
      ) : null}
    </div>
  );
}

/** What a call would do, the whole of it, with why it is asked. */
export function RequestCall({
  request,
  over = false,
}: {
  readonly request: PermissionRequest;
  /** Nobody can answer it any more: nothing is said of what an allow does. */
  readonly over?: boolean;
}) {
  const { t } = useBlockText();
  const place = request.summary?.folder;
  const { folder } = inputNamesOf(t);
  const { confirm, connected_tool: connected } = request;
  const account = connected?.account ?? confirm?.account;
  const does = connected?.does ?? null;
  const person = connected?.account.name ?? null;
  return (
    <>
      {confirm === undefined ? null : <ServerAsks confirm={confirm} />}
      <ClassifierNote
        request={request}
        messages={classifierMessages(t, over)}
      />
      <CallView
        tool={request.tool}
        input={request.input}
        whole={true}
        said={[openedTitle(t, request).text]}
        facts={[
          ...(place === undefined || folder === undefined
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
              ]),
          ...(does === null
            ? []
            : [
                {
                  id: "call-does",
                  label: t("request.does"),
                  value: (
                    <span className="wrap-anywhere" dir="auto">
                      <VisibleText text={does} />
                    </span>
                  ),
                },
              ]),
        ]}
        about={
          account === undefined
            ? []
            : [
                {
                  id: "call-account",
                  label: t("request.account"),
                  value: (
                    <span className="wrap-anywhere">
                      {person === null ? null : `${person} · `}
                      {t(`request.account.${account.owner}`)}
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

/** When it came, and how little is left where that is short. */
function useTimes(request: PendingRequest, now: number) {
  const { t, locale } = useBlockText();
  const left = Date.parse(request.expires_at) - now;
  return {
    ago: formatRelativeTime(request.created_at, locale, now),
    soon:
      left > 0 && left < SOON
        ? t("request.left", { minutes: Math.ceil(left / MINUTE) })
        : undefined,
  };
}

/** What stands under a request's line, folded or open. */
function Notes({
  error,
  reason,
  lapsed,
}: {
  readonly error: string | undefined;
  readonly reason: string | undefined;
  readonly lapsed: ReactNode;
}) {
  return error === undefined &&
    reason === undefined &&
    lapsed === null ? null : (
    <div className="flex flex-col gap-1 pt-2 empty:hidden">
      {lapsed === null ? (
        <RefusalNote>{error}</RefusalNote>
      ) : (
        <FieldError>{error}</FieldError>
      )}
      {lapsed}
      {reason === undefined ? null : (
        <p className="m-0 text-description text-muted-foreground">{reason}</p>
      )}
    </div>
  );
}

function Waits({
  request,
  now,
}: {
  readonly request: PendingRequest;
  readonly now: number;
}) {
  return (
    <p className="m-0 text-description text-muted-foreground">
      <RequestWait request={request} now={now} />
    </p>
  );
}

/**
 * What the plain allow answers: for a call its MCP server asks about, the one
 * option that is good for this call. Null when there is not just one, so a
 * person picks among them.
 */
export function plainAllow({
  confirm,
}: Pick<PermissionRequest, "confirm">): PermissionAllow | null {
  if (confirm === undefined) return {};
  const once = confirm.options.filter(({ kind }) => kind === "once");
  return once.length === 1 && once[0] !== undefined
    ? { choice: once[0].value }
    : null;
}

/**
 * The allow, with the others behind its arrow: one for the rest of the
 * session where this reader may give one, and what it would stop asking
 * about, or the options of the MCP server that asks.
 */
export function AllowAnswer({
  request,
  held,
  onAllow,
  ...props
}: Omit<ButtonProps, "onClick"> & {
  readonly request: Pick<PermissionRequest, "session_allow" | "confirm">;
  /** An answer is on its way, or none may be given. */
  readonly held: boolean;
  readonly onAllow: (allow: PermissionAllow) => void;
}) {
  const { t } = useBlockText();
  const { session_allow: rules, confirm } = request;
  const plain = plainAllow(request);
  const once =
    plain === null ? props : { ...props, onClick: () => onAllow(plain) };
  const offered = (confirm?.options ?? []).filter(
    ({ kind }) => kind !== "refusal",
  );
  if (rules === undefined && plain !== null && offered.length < 2)
    return <RequestAnswer {...once} />;
  const item = (
    allow: PermissionAllow,
    close: () => void,
    text: ReactNode,
    reason?: string,
  ) => (
    <RowMenuItem
      key={allow.choice}
      wraps={true}
      reason={reason}
      onSelect={() => {
        close();
        onAllow(allow);
      }}
    >
      {text}
    </RowMenuItem>
  );
  if (confirm !== undefined) {
    const lasts = lastingWords(t, confirm);
    return (
      <RequestSplitAnswer
        {...once}
        held={held}
        menuLabel={t("request.allowMore")}
        menu={(close) =>
          offered.map(({ value, label, kind }) => {
            const allow = { choice: value };
            if (kind === "once") {
              return item(
                allow,
                close,
                plain === null ? (
                  <VisibleText text={label} />
                ) : (
                  t("request.allowOnce")
                ),
              );
            }
            return confirm.lasting_answerable === false
              ? item(allow, close, <VisibleText text={label} />, lasts)
              : item(
                  allow,
                  close,
                  <>
                    <VisibleText text={label} />
                    <span className="block text-caption text-muted-foreground">
                      {lasts}
                    </span>
                  </>,
                );
          })
        }
      />
    );
  }
  if (rules === undefined) return null;
  return (
    <RequestSplitAnswer
      {...once}
      held={held}
      menuLabel={t("request.allowMore")}
      menu={(close) => (
        <>
          {item({}, close, t("request.allowOnce"))}
          {item(
            { remember: "session" },
            close,
            t("request.allowSession", { rules: sessionRuleWords(t, rules) }),
          )}
        </>
      )}
    />
  );
}

/**
 * A permission on one line, folded however long or grave its call: what an
 * allow runs, and always the same two answers. Opened, the whole of it, what
 * the agent says it is for and until when it can be answered.
 */
export function PermissionRow({
  request,
  pending,
  blocked,
  readOnly,
  reason,
  error,
  expiredText,
  onAllow,
  onDeny,
}: RequestLineProps & {
  readonly request: PermissionRequest;
  readonly onAllow: (allow: PermissionAllow) => void;
  readonly onDeny: () => void;
}) {
  const { t } = useBlockText();
  const id = useId();
  const now = Date.now();
  const [opened, setOpen] = useState(false);
  // What the assistant writes is allowed as it is read: it never folds.
  const whole = request.read_whole === true;
  const open = whole || opened;
  const [denying, setDenying] = useState(false);
  const expired = useExpired(request, now);
  const { noticeRef, within } = useExpiryFocus(expired);
  const arrival = useArrival();
  const times = useTimes(request, now);
  const title = requestTitle(t, request);
  // While sending, not `disabled`: Chrome takes focus off a disabled button,
  // and the keyboard would lose its place.
  const sending = {
    disabled: blocked && !pending,
    "aria-disabled": pending || undefined,
    once: true,
  };
  return (
    <RequestLine
      rowId={id}
      mark={readOnly ? "others" : "mine"}
      title={open ? openedTitle(t, request).node : title.node}
      {...(expired ? {} : times)}
      open={open}
      onOpenChange={whole ? undefined : setOpen}
      aria-busy={pending || undefined}
      data-slot="approval-row"
      data-expired={expired || undefined}
      {...within}
      {...arrival}
      answers={
        expired || readOnly ? undefined : (
          <RequestAnswers>
            <RequestAnswer
              variant="outline"
              {...sending}
              aria-label={t("request.deny", { request: title.text })}
              onClick={() => {
                if (blocked || pending) return;
                setDenying(true);
                onDeny();
              }}
              busy={pending && denying && t("session.answer.deny")}
            >
              {t("session.answer.deny")}
            </RequestAnswer>
            <AllowAnswer
              {...sending}
              aria-label={t("request.allow", { request: title.text })}
              request={request}
              held={blocked || pending}
              busy={pending && !denying && t("session.answer.allow")}
              onAllow={(allow) => {
                if (blocked || pending) return;
                setDenying(false);
                onAllow(allow);
              }}
            >
              {t("session.answer.allow")}
            </AllowAnswer>
          </RequestAnswers>
        )
      }
      note={
        <Notes
          error={error}
          reason={reason}
          lapsed={
            expired ? <Lapsed text={expiredText} ref={noticeRef} /> : null
          }
        />
      }
    >
      <RequestCall request={request} over={expired} />
      {expired ? null : <Waits request={request} now={now} />}
    </RequestLine>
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

/** Answers longer than this, or this many, take a line each. */
const LONG_ANSWER = 9;
const MANY_ANSWERS = 4;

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
  typed,
  onSubmit,
}: RequestLineProps & {
  readonly request: QuestionRequest;
  /** The message box under the row takes an answer of one's own. */
  readonly typed: boolean;
  readonly onSubmit: (answers: QuestionAnswer[]) => void;
}) {
  const { t, locale } = useBlockText();
  const id = useId();
  const now = Date.now();
  const [open, setOpen] = useState(false);
  const expired = useExpired(request, now);
  const { noticeRef, within } = useExpiryFocus(expired);
  const arrival = useArrival();
  const times = useTimes(request, now);
  const [picked, setPicked] = useState<string | null>(null);
  const [only] = request.questions;
  const onOneLine =
    only !== undefined &&
    (typed ? takesTyped(request) : !only.allow_free_text) &&
    (isChoice(request) || only.options.length === 0);
  const notes = (lapsed: ReactNode) => (
    <Notes error={error} reason={reason} lapsed={lapsed} />
  );
  const shared = {
    "aria-busy": pending || undefined,
    "data-slot": "question-row",
    "data-expired": expired || undefined,
    ...within,
    ...arrival,
  };
  if (!onOneLine) {
    return (
      <article
        aria-label={t("session.pending.question")}
        className="flex min-w-0 flex-col gap-3 p-3"
        {...shared}
      >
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
        {notes(null)}
        {expired ? null : <Waits request={request} now={now} />}
      </article>
    );
  }
  const { options } = only;
  const stacked =
    options.length >= MANY_ANSWERS ||
    options.some((option) => option.label.length > LONG_ANSWER);
  return (
    <RequestLine
      rowId={id}
      mark={readOnly ? "others" : "mine"}
      title={
        <span className="whitespace-pre-wrap">
          {requestTitle(t, request).node}
        </span>
      }
      {...(expired ? {} : times)}
      open={open}
      onOpenChange={setOpen}
      stackedAnswers={stacked}
      {...shared}
      answers={
        expired || readOnly || options.length === 0 ? undefined : (
          <RequestAnswers role="group" aria-labelledby={`${id}-title`}>
            {options.map((option) => (
              <RequestAnswer
                key={option.option_id}
                variant="outline"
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
                busy={pending && picked === option.option_id && option.label}
              >
                {option.label}
              </RequestAnswer>
            ))}
          </RequestAnswers>
        )
      }
      note={notes(
        expired ? <Lapsed text={expiredText} ref={noticeRef} /> : null,
      )}
    >
      {expired ? null : <Waits request={request} now={now} />}
    </RequestLine>
  );
}
