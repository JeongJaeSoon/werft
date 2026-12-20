import type { PendingRequest } from "@werft-ai/contracts";
import {
  Button,
  CodeBlock,
  cn,
  Field,
  FieldError,
  FieldLabel,
  formatTimestamp,
  Input,
  Text,
} from "@werft-ai/ui";
import { ChevronRight, MessageSquare } from "lucide-react";
import { type FormEvent, type JSX, useRef, useState } from "react";
import {
  DenialForm,
  useAnswerForm,
} from "../components/session/answer-form.tsx";
import { Busy } from "../components/session/busy.tsx";
import { ClassifierNote } from "../components/session/classifier-note.tsx";
import { useExpired } from "../components/session/expiry.ts";
import { inputText } from "../components/session/input-text.ts";
import { markdownPlainText } from "../components/session/markdown-text.ts";
import { QuestionCard } from "../components/session/question-card.tsx";
import { useWerft } from "../provider.tsx";
import { useAnswer, useSessionEvents, useSessionTurns } from "../sessions.ts";
import { type SessionActionProps, useRefusal } from "./session-actions.tsx";
import { chatItems } from "./session-chat.tsx";
import { useBlockText } from "./text.ts";

/** The design's small buttons: 10px sides and a 1px edge, the filled one's in its own colour. */
const MAIN_ACTION = "border border-primary px-2.5";
const PLAIN_ACTION = "border-border-strong px-2.5";

/** The words the host gives the answer controls; the rest come from the block's own catalog. */
export interface InboxRequestLabels {
  readonly allow: string;
  readonly deny: string;
  readonly showInput: string;
  readonly answerDirect: string;
}

export interface InboxRequestProps extends SessionActionProps {
  readonly sessionId: string;
  readonly request: PendingRequest;
  readonly labels: InboxRequestLabels;
  /** An answer is on its way: the request has left the lists but stays here until it settles. */
  readonly onSend?: (() => void) | undefined;
  /** The answer settled: taken, or refused (its words stay on this request). */
  readonly onSettled?: ((taken: boolean) => void) | undefined;
}

/**
 * One request's content and the controls that answer it, drawn flat for a
 * detail panel: a permission asks allow or deny, a question with one choice
 * to make shows its options as buttons, any other question keeps its form.
 */
export function InboxRequest({
  sessionId,
  request,
  labels,
  unavailable,
  refusal,
  onSend,
  onSettled,
}: InboxRequestProps): JSX.Element {
  const { t, locale } = useBlockText();
  const answer = useAnswer(sessionId);
  const refused = useRefusal(refusal);
  const [error, setError] = useState<string | undefined>();
  const expired = useExpired(request, Date.now());
  const reason =
    unavailable?.answer ??
    (request.answerable === false
      ? t("session.answer.notAnswerer")
      : undefined);
  const blocked = reason !== undefined || answer.isPending;
  // `isPending` shows only after the next render: a second press or submit in
  // the same tick would send again, and its refusal would hide the first's success.
  const sending = useRef(false);

  const send = (body: Parameters<typeof answer.mutate>[0]) => {
    if (sending.current) return;
    sending.current = true;
    setError(undefined);
    onSend?.();
    answer.mutate(body, {
      onSuccess: () => onSettled?.(true),
      onError: (failure) => {
        setError(refused(failure));
        onSettled?.(false);
      },
      onSettled: () => {
        sending.current = false;
      },
    });
  };

  return (
    <div
      data-slot="inbox-request"
      aria-busy={answer.isPending || undefined}
      className="flex min-w-0 flex-col gap-3 text-control"
    >
      {request.kind === "permission" ? (
        <PermissionBody
          request={request}
          labels={labels}
          blocked={blocked}
          pending={answer.isPending}
          expired={expired}
          send={send}
        />
      ) : (
        <QuestionBody
          request={request}
          labels={labels}
          blocked={blocked}
          pending={answer.isPending}
          expired={expired}
          send={send}
          error={error}
        />
      )}
      {request.kind === "question" ? null : <FieldError>{error}</FieldError>}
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
  readonly labels: InboxRequestLabels;
  readonly blocked: boolean;
  readonly pending: boolean;
  readonly expired: boolean;
  readonly send: Send;
}

function PermissionBody({
  request,
  labels,
  blocked,
  pending,
  expired,
  send,
}: BodyProps & {
  readonly request: Extract<PendingRequest, { kind: "permission" }>;
}) {
  const { t } = useBlockText();
  const denial = useAnswerForm();
  const { summary } = request;
  return (
    <>
      {summary === undefined ? (
        <p className="m-0 leading-5">
          <code className="rounded-control bg-muted px-1.5 py-0.5 font-mono text-caption">
            {request.tool}
          </code>
        </p>
      ) : (
        <div data-slot="tool-summary" className="flex min-w-0 flex-col gap-2">
          <p className="m-0 leading-5 [overflow-wrap:anywhere]">
            <span className="text-muted-foreground">
              {t(summary.verb.key, summary.verb.params)}
            </span>
            {summary.target === null ? null : (
              <>
                {" "}
                <code className="rounded-control bg-muted px-1.5 py-0.5 font-mono text-caption">
                  {summary.target}
                </code>
              </>
            )}
          </p>
          {summary.excerpt === null ? null : (
            <CodeBlock className="max-h-24 overflow-y-auto">
              {summary.excerpt}
            </CodeBlock>
          )}
        </div>
      )}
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
      {expired ? null : denial.shown ? (
        <DenialForm
          form={denial}
          messages={{
            denyReason: t("session.answer.denyReason"),
            denySubmit: t("session.answer.denySubmit"),
            cancel: t("session.answer.cancel"),
          }}
          onDeny={(text) =>
            send({
              request_id: request.request_id,
              kind: "permission",
              action: "deny",
              ...(text ? { reason: text } : {}),
            })
          }
          pending={pending}
          blocked={blocked}
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          {/* Not `disabled` while sending: that takes focus off the button. */}
          <Button
            type="button"
            size="sm"
            className={MAIN_ACTION}
            disabled={blocked && !pending}
            aria-disabled={pending || undefined}
            onClick={() => {
              if (!blocked)
                send({
                  request_id: request.request_id,
                  kind: "permission",
                  action: "allow",
                });
            }}
          >
            <Busy shown={pending} />
            {labels.allow}
          </Button>
          <Button
            ref={denial.openerRef}
            type="button"
            variant="outline"
            size="sm"
            className={PLAIN_ACTION}
            disabled={blocked && !pending}
            aria-disabled={pending || undefined}
            onClick={() => {
              if (!blocked) denial.open();
            }}
          >
            {labels.deny}
          </Button>
        </div>
      )}
      <details className="min-w-0">
        <summary className="w-fit cursor-pointer rounded-control py-0.5 text-caption text-muted-foreground hover:text-foreground">
          {labels.showInput}
        </summary>
        <div className="mt-2 flex min-w-0 flex-col gap-2">
          <code className="w-fit max-w-full rounded-control bg-muted px-2 py-0.5 font-mono text-caption [overflow-wrap:anywhere]">
            {request.tool}
          </code>
          <CodeBlock className="max-h-60 overflow-y-auto">
            {inputText(request.input)}
          </CodeBlock>
        </div>
      </details>
    </>
  );
}

function QuestionBody({
  request,
  labels,
  blocked,
  pending,
  expired,
  send,
  error,
}: BodyProps & {
  readonly request: Extract<PendingRequest, { kind: "question" }>;
  readonly error: string | undefined;
}) {
  const { t, locale } = useBlockText();
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState("");
  const opener = useRef<HTMLButtonElement>(null);
  const [only] = request.questions;
  const simple =
    request.questions.length === 1 &&
    only !== undefined &&
    !only.multi_select &&
    only.options.length > 0;
  if (!simple || only === undefined) {
    // Several questions, a multiple choice or a free-text-only one keep the
    // form that collects every answer before it sends.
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
          unanswered: t("session.answer.unanswered"),
          submit: t("session.answer.submit"),
        }}
        onSubmit={(answers) =>
          send({ request_id: request.request_id, kind: "question", answers })
        }
      />
    );
  }
  const choose = (selected: string[], free?: string) =>
    send({
      request_id: request.request_id,
      kind: "question",
      answers: [
        {
          question_id: only.question_id,
          selected_option_ids: selected,
          ...(free ? { free_text: free } : {}),
        },
      ],
    });
  const submitText = (event: FormEvent) => {
    event.preventDefault();
    const free = text.trim();
    if (free !== "" && !blocked) choose([], free);
  };
  return (
    <>
      <p className="m-0 leading-5 [overflow-wrap:anywhere]">{only.prompt}</p>
      {expired ? null : (
        <div className="flex flex-wrap gap-2">
          {only.options.map((option, index) => (
            <Button
              key={option.option_id}
              type="button"
              size="sm"
              variant={index === 0 ? "default" : "outline"}
              className={index === 0 ? MAIN_ACTION : PLAIN_ACTION}
              disabled={blocked && !pending}
              aria-disabled={pending || undefined}
              onClick={() => {
                if (!blocked) choose([option.option_id]);
              }}
            >
              {index === 0 ? <Busy shown={pending} /> : null}
              {option.label}
            </Button>
          ))}
          {only.allow_free_text ? (
            <Button
              ref={opener}
              type="button"
              size="sm"
              variant="outline"
              className={PLAIN_ACTION}
              aria-expanded={typing}
              disabled={blocked && !pending}
              onClick={() => setTyping((open) => !open)}
            >
              {labels.answerDirect}
            </Button>
          ) : null}
        </div>
      )}
      {typing && !expired ? (
        <form className="flex flex-col gap-2" onSubmit={submitText}>
          <Field>
            <FieldLabel className="sr-only">
              {t("session.answer.freeText")}
            </FieldLabel>
            <Input
              // The form opens from a button press; the field takes the keyboard.
              autoFocus
              value={text}
              maxLength={1000}
              readOnly={pending}
              onChange={(event) => setText(event.target.value)}
            />
          </Field>
          <Button
            type="submit"
            size="sm"
            className={cn(MAIN_ACTION, "self-start")}
            disabled={blocked && !pending}
            aria-disabled={pending || undefined}
          >
            {t("session.answer.submit")}
          </Button>
        </form>
      ) : null}
      <FieldError>{error}</FieldError>
    </>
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
  const lines = chatItems(events, turns.data?.items, formatMessage)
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
                text: item.turn.message,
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
          className:
            "inline-flex items-center gap-0.5 text-control text-link leading-5 hover:underline",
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
