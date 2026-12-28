import type { ApiError } from "@werft-ai/client";
import type { PendingRequest } from "@werft-ai/contracts";
import {
  Button,
  FieldError,
  formatTimestamp,
  LINK_TOUCH_CLASS,
  Text,
} from "@werft-ai/ui";
import { ChevronRight, MessageSquare } from "lucide-react";
import { type JSX, type ReactNode, useId, useRef, useState } from "react";
import {
  DenyReason,
  ReasonToggle,
} from "../components/session/answer-form.tsx";
import { Busy } from "../components/session/busy.tsx";
import { useExpired } from "../components/session/expiry.ts";
import { markdownPlainText } from "../components/session/markdown-text.ts";
import { QuestionCard } from "../components/session/question-card.tsx";
import { useWerft } from "../provider.tsx";
import { useAnswer, useSessionEvents, useSessionTurns } from "../sessions.ts";
import { RequestCall } from "./request-row.tsx";
import { isReadFirst, requestTitle } from "./request-words.tsx";
import { type SessionActionProps, useRefusal } from "./session-actions.tsx";
import { chatItems } from "./session-chat.tsx";
import { withoutRepeats } from "./session-chat-lines.ts";
import { useBlockText } from "./text.ts";
import { instructionOf } from "./turn-words.tsx";

/** The design's small buttons: 10px sides and a 1px edge, the filled one's in its own colour. */
const MAIN_ACTION = "border border-primary px-2.5";
const PLAIN_ACTION = "px-2.5";

export interface InboxRequestProps extends SessionActionProps {
  readonly sessionId: string;
  readonly request: PendingRequest;
  /** Names what is asked over it, where the panel is headed with the session. */
  readonly titled?: boolean;
  /** Ends the row of a permission's buttons, and stands alone once they are gone. */
  readonly beside?: ReactNode;
  /** An answer is on its way: the request has left the lists but stays here until it settles. */
  readonly onSend?: (() => void) | undefined;
  /**
   * The answer settled: taken, or refused with these words, which this request
   * keeps too.
   */
  readonly onSettled?: ((taken: boolean, refused?: string) => void) | undefined;
}

/** Sends one answer at a time and keeps why the last was refused. */
function useRequestAnswer(
  sessionId: string,
  {
    refusal,
    onSend,
    onSettled,
  }: Pick<InboxRequestProps, "refusal" | "onSend" | "onSettled">,
) {
  const answer = useAnswer(sessionId);
  const refused = useRefusal(refusal);
  const [error, setError] = useState<string | undefined>();
  // `isPending` shows only after the next render: a second press or submit in
  // the same tick would send again, and its refusal would hide the first's success.
  const sending = useRef(false);
  const send = (body: Parameters<typeof answer.mutateAsync>[0]) => {
    if (sending.current) return;
    sending.current = true;
    setError(undefined);
    onSend?.();
    // Awaited, not given as options: those are dropped when the row that sent
    // it leaves the list, as it does at once.
    void answer
      .mutateAsync(body)
      .then(
        () => onSettled?.(true),
        (failure: ApiError) => {
          const words = refused(failure);
          setError(words);
          onSettled?.(false, words);
        },
      )
      .finally(() => {
        sending.current = false;
      });
  };
  return { send, error, pending: answer.isPending };
}

/**
 * One request's content and the controls that answer it, drawn flat for a
 * detail panel: a permission asks allow or deny, a question with one choice
 * to make shows its options as buttons, any other question keeps its form.
 */
export function InboxRequest({
  sessionId,
  request,
  titled = false,
  beside,
  unavailable,
  refusal,
  onSend,
  onSettled,
}: InboxRequestProps): JSX.Element {
  const { t, locale } = useBlockText();
  const { send, error, pending } = useRequestAnswer(sessionId, {
    refusal,
    onSend,
    onSettled,
  });
  const expired = useExpired(request, Date.now());
  const reason =
    unavailable?.answer ??
    (request.answerable === false
      ? t("session.answer.notAnswerer")
      : undefined);
  const blocked = reason !== undefined || pending;

  return (
    <div
      data-slot="inbox-request"
      data-window-part
      aria-busy={pending || undefined}
      className="flex min-w-0 flex-col gap-3 text-control"
    >
      {titled && request.kind === "permission" ? (
        <h3 className="m-0 font-medium text-control leading-5 break-keep wrap-anywhere">
          <RequestTitle request={request} />
        </h3>
      ) : null}
      {request.kind === "permission" ? (
        <PermissionBody
          beside={beside}
          request={request}
          blocked={blocked}
          pending={pending}
          expired={expired}
          send={send}
          error={error}
        />
      ) : (
        <QuestionBody
          request={request}
          blocked={blocked}
          pending={pending}
          expired={expired}
          send={send}
          error={error}
        />
      )}
      {reason === undefined ? null : <Text variant="meta">{reason}</Text>}
      {expired ? (
        <Text variant="meta" role="status">
          {t(
            request.state === "parked"
              ? "session.pending.parkExpiredHeld"
              : "session.pending.expired",
          )}
        </Text>
      ) : (
        <Text variant="meta" className="sr-only">
          {t("session.pending.expires", {
            at: formatTimestamp(request.expires_at, locale),
          })}
        </Text>
      )}
    </div>
  );
}

type Send = (
  body: Parameters<ReturnType<typeof useAnswer>["mutate"]>[0],
) => void;

interface BodyProps {
  readonly blocked: boolean;
  readonly pending: boolean;
  readonly expired: boolean;
  readonly send: Send;
  /** Why the last answer was refused. */
  readonly error: string | undefined;
}

/** What a request asks, in one sentence, as its row and its detail are named. */
export function RequestTitle({
  request,
}: {
  readonly request: PendingRequest;
}): JSX.Element {
  const { t } = useBlockText();
  return <>{requestTitle(t, request).node}</>;
}

/**
 * The answer at the end of a request's row. What has to be read before it is
 * allowed offers to open it instead, and a question, one that lapsed or one
 * this reader may not answer has nothing here.
 */
export function InboxRowAnswer({
  sessionId,
  request,
  unavailable,
  refusal,
  onOpen,
  onSend,
  onSettled,
}: Omit<InboxRequestProps, "titled" | "beside"> & {
  readonly onOpen: () => void;
}): JSX.Element | null {
  const { t } = useBlockText();
  const { send, pending } = useRequestAnswer(sessionId, {
    refusal,
    onSend,
    onSettled,
  });
  const expired = useExpired(request, Date.now());
  if (
    request.kind !== "permission" ||
    expired ||
    unavailable?.answer !== undefined ||
    request.answerable === false
  )
    return null;
  const { text } = requestTitle(t, request);
  if (isReadFirst(request))
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        className={PLAIN_ACTION}
        aria-label={t("request.reviewOf", { request: text })}
        onClick={onOpen}
      >
        {t("request.review")}
      </Button>
    );
  const answer = (action: "allow" | "deny") => () => {
    if (!pending)
      send({ request_id: request.request_id, kind: "permission", action });
  };
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className={PLAIN_ACTION}
        aria-disabled={pending || undefined}
        aria-label={t("request.deny", { request: text })}
        once={true}
        onClick={answer("deny")}
      >
        {t("session.answer.deny")}
      </Button>
      <Button
        type="button"
        size="sm"
        className={MAIN_ACTION}
        aria-disabled={pending || undefined}
        aria-label={t("request.allow", { request: text })}
        once={true}
        onClick={answer("allow")}
      >
        {t("session.answer.allow")}
      </Button>
    </>
  );
}

function PermissionBody({
  request,
  beside,
  blocked,
  pending,
  expired,
  send,
  error,
}: BodyProps &
  Pick<InboxRequestProps, "beside"> & {
    readonly request: Extract<PendingRequest, { kind: "permission" }>;
  }) {
  const { t } = useBlockText();
  const [reason, setReason] = useState("");
  const [denying, setDenying] = useState(false);
  const [writing, setWriting] = useState(false);
  const reasonId = useId();
  return (
    <>
      <RequestCall request={request} />
      {expired ? (
        <>
          <FieldError>{error}</FieldError>
          {beside ? <div>{beside}</div> : null}
        </>
      ) : (
        <div data-window-answers className="contents">
          <div
            data-window-buttons
            className="flex flex-wrap items-center gap-2"
          >
            {/* Not `disabled` while sending: that takes focus off the button. */}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={PLAIN_ACTION}
              disabled={blocked && !pending}
              aria-disabled={pending || undefined}
              once={true}
              onClick={() => {
                if (blocked) return;
                setDenying(true);
                const text = writing ? reason.trim() : "";
                send({
                  request_id: request.request_id,
                  kind: "permission",
                  action: "deny",
                  ...(text ? { reason: text } : {}),
                });
              }}
            >
              <Busy shown={pending && denying} />
              {t("session.answer.deny")}
            </Button>
            <Button
              type="button"
              size="sm"
              className={MAIN_ACTION}
              disabled={blocked && !pending}
              aria-disabled={pending || undefined}
              once={true}
              onClick={() => {
                if (blocked) return;
                setDenying(false);
                send({
                  request_id: request.request_id,
                  kind: "permission",
                  action: "allow",
                });
              }}
            >
              <Busy shown={pending && !denying} />
              {t("session.answer.allow")}
            </Button>
            <ReasonToggle
              open={writing}
              controls={reasonId}
              onToggle={() => setWriting((open) => !open)}
            >
              {t("session.answer.denyReasonOpen")}
            </ReasonToggle>
            {beside}
          </div>
          {writing ? (
            <DenyReason
              id={reasonId}
              value={reason}
              onChange={setReason}
              label={t("session.answer.denyReason")}
              readOnly={pending}
            />
          ) : null}
          <FieldError>{error}</FieldError>
        </div>
      )}
    </>
  );
}

function QuestionBody({
  request,
  blocked,
  pending,
  send,
  error,
}: BodyProps & {
  readonly request: Extract<PendingRequest, { kind: "question" }>;
}) {
  const { t, locale } = useBlockText();
  return (
    <QuestionCard
      variant="plain"
      request={request}
      locale={locale}
      pending={pending}
      disabled={blocked}
      error={error}
      messages={{
        title: t("session.pending.question"),
        expires: (at) => t("session.pending.expires", { at }),
        expired: t("session.pending.expired"),
        freeText: t("session.answer.freeText"),
        answerDirect: t("session.answer.direct"),
        unanswered: t("session.answer.unanswered"),
        submit: t("session.answer.submit"),
      }}
      onSubmit={(answers) =>
        send({ request_id: request.request_id, kind: "question", answers })
      }
    />
  );
}

export interface InboxContextProps {
  readonly sessionId: string;
  /** Only what was said before this instant is shown. */
  readonly before: string;
  readonly heading: string;
  readonly viewLabel: string;
  /** Who said a line when the turn names no person: the agent's own name, and "you". */
  readonly speakers: { readonly agent: string; readonly you: string };
  /** The time a line was said, in the host's zone. */
  readonly clock: (at: string) => string;
}

/**
 * The two lines said just before a request, so it can be answered without
 * opening the session. A session the reader may not see refuses both reads,
 * and then nothing is drawn: the request can still be answered.
 */
export function InboxContext({
  sessionId,
  before,
  heading,
  viewLabel,
  speakers,
  clock,
}: InboxContextProps): JSX.Element | null {
  const { formatMessage } = useBlockText();
  const { renderLink } = useWerft();
  const { events } = useSessionEvents(sessionId, true);
  const turns = useSessionTurns(sessionId, true);
  const lines = withoutRepeats(
    chatItems(events, turns.data?.items, formatMessage),
  )
    .flatMap((item) => {
      if (item.at >= before) return [];
      if (item.kind === "user") {
        return item.turn.message.trim() === ""
          ? []
          : [
              {
                id: item.id,
                at: item.at,
                who: item.turn.created_by?.display_name || speakers.you,
                text: instructionOf(item.turn),
              },
            ];
      }
      return item.kind === "reply" && !item.error
        ? [
            {
              id: item.id,
              at: item.at,
              who: speakers.agent,
              text: markdownPlainText(item.text),
            },
          ]
        : [];
    })
    .filter((line) => line.text.trim() !== "")
    .slice(-2);
  if (lines.length === 0) return null;
  return (
    // The panel's rows sit 12px apart and the design leaves 16 before this rule.
    <section
      data-slot="inbox-context"
      aria-label={heading}
      className="mt-1 min-w-0 border-t pt-3"
    >
      {/* In the phone's sheet the design sets the heading 12px lower. */}
      <h3 className="my-1 font-medium text-control leading-5 in-data-[slot=sheet]:mt-4">
        {heading}
      </h3>
      <ul className="m-0 list-none p-0">
        {lines.map((line) => (
          <li
            key={line.id}
            className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 py-1.5"
          >
            <span aria-hidden="true" className="flex w-4">
              <MessageSquare
                className="mt-0.75 size-3.5 text-muted-foreground"
                strokeWidth={1.5}
              />
            </span>
            <span className="line-clamp-2 min-w-0 text-control leading-5 [overflow-wrap:anywhere]">
              {line.text}
            </span>
            <span className="col-start-2 text-caption text-subtle-foreground leading-4">
              {line.who}
              <span aria-hidden="true"> · </span>
              {clock(line.at)}
            </span>
          </li>
        ))}
      </ul>
      <div className="mt-2 flex">
        {renderLink({
          to: "session",
          id: sessionId,
          className: `${LINK_TOUCH_CLASS} inline-flex items-center gap-0.5 text-control text-link leading-5 hover:underline`,
          children: (
            <>
              {viewLabel}
              <ChevronRight
                aria-hidden="true"
                className="size-3.5"
                strokeWidth={1.5}
              />
            </>
          ),
        })}
      </div>
    </section>
  );
}
