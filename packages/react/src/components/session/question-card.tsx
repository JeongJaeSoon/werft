import type { PendingRequest } from "@werft-ai/contracts";
import {
  Button,
  Checkbox,
  cn,
  DisabledReason,
  Field,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
  Input,
  RadioGroup,
  RadioGroupItem,
  RefusalNote,
  RequestCard,
  Textarea,
  type TimestampLocale,
} from "@werft-ai/ui";
import { CircleHelp } from "lucide-react";
import {
  type FormEvent,
  type JSX,
  type KeyboardEvent,
  useId,
  useRef,
  useState,
} from "react";

import { useExpired, useExpiryFocus } from "./expiry.ts";
import { RequestNotice } from "./request-notice.tsx";

export type QuestionRequest = Extract<PendingRequest, { kind: "question" }>;
type Question = QuestionRequest["questions"][number];

/** One question's answer, as the answers endpoint takes it. */
export interface QuestionAnswer {
  readonly question_id: string;
  readonly selected_option_ids: string[];
  readonly free_text?: string;
}

export interface QuestionCardMessages {
  readonly title: string;
  /** Takes the formatted expiry time. */
  readonly expires: (at: string) => string;
  readonly expired: string;
  /** Takes the whole minutes waited; without it the head shows only the deadline. */
  readonly waited?: ((minutes: number) => string) | undefined;
  /** Labels the free-text field of a question that allows one. */
  readonly freeText: string;
  /** The button that opens that field beside a simple question's options. */
  readonly answerDirect: string;
  /** Why it cannot be sent while a question has neither a choice nor text. */
  readonly unanswered: string;
  readonly submit: string;
}

export interface QuestionCardProps {
  readonly request: QuestionRequest;
  readonly messages: QuestionCardMessages;
  /** Every question answered, in the order asked. */
  readonly onSubmit: (answers: QuestionAnswer[]) => void;
  /** An answer was sent and its receipt has not come back. */
  readonly pending?: boolean | undefined;
  /** The reader may not answer; the screen says why next to the card. */
  readonly disabled?: boolean | undefined;
  /** Why the last answer was refused. */
  readonly error?: string | undefined;
  /** Epoch ms the expiry is compared against; the screen's clock. */
  readonly now?: number | undefined;
  readonly locale?: TimestampLocale | undefined;
  /**
   * "plain" drops the card's frame and title line, for a list line that
   * already names the question and its expiry; an expired notice still shows.
   */
  readonly variant?: "card" | "plain" | undefined;
  readonly className?: string | undefined;
}

interface Draft {
  readonly selected: readonly string[];
  readonly text: string;
}

const EMPTY: Draft = { selected: [], text: "" };

function answerOf(question: Question, draft: Draft): QuestionAnswer | null {
  const text = question.allow_free_text ? draft.text.trim() : "";
  if (draft.selected.length === 0 && !text) return null;
  return {
    question_id: question.question_id,
    selected_option_ids: [...draft.selected],
    ...(text ? { free_text: text } : {}),
  };
}

export function QuestionCard({
  request,
  messages,
  onSubmit,
  pending = false,
  disabled = false,
  error,
  now = Date.now(),
  locale = "ko",
  variant = "card",
  className,
}: QuestionCardProps): JSX.Element {
  const titleId = useId();
  const [drafts, setDrafts] = useState<Readonly<Record<string, Draft>>>({});
  const [only] = request.questions;
  const expired = useExpired(request, now);
  const { noticeRef, within } = useExpiryFocus(expired);

  const draftOf = (question: Question) => drafts[question.question_id] ?? EMPTY;
  const edit = (question: Question, change: Partial<Draft>) =>
    setDrafts((current) => ({
      ...current,
      [question.question_id]: {
        ...(current[question.question_id] ?? EMPTY),
        ...change,
      },
    }));

  /** The first question still without an answer. */
  const open = request.questions.find(
    (question) => answerOf(question, draftOf(question)) === null,
  );

  const submit = (event: FormEvent) => {
    event.preventDefault();
    // The button is disabled while sending or when the reader may not answer,
    // but Enter in a field or a script submits the form too.
    if (pending || disabled) return;
    const answers = request.questions.map((question) =>
      answerOf(question, draftOf(question)),
    );
    if (open) return;
    onSubmit(answers as QuestionAnswer[]);
  };

  return (
    <RequestCard
      titleId={titleId}
      icon={CircleHelp}
      title={messages.title}
      variant={variant}
      headHidden={variant === "plain" && !expired}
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
      aria-busy={pending || undefined}
      slot="question-card"
      data-expired={expired || undefined}
      data-window-part
      className={className}
      {...within}
    >
      {only !== undefined && isChoice(request, only) ? (
        <ChoiceRow
          question={only}
          messages={messages}
          expired={expired}
          pending={pending}
          disabled={disabled}
          error={error}
          onAnswer={(answer) => onSubmit([answer])}
        />
      ) : (
        <form
          data-window-part
          className="flex flex-col gap-2"
          onSubmit={submit}
          noValidate
        >
          {request.questions.map((question) => (
            <QuestionFields
              key={question.question_id}
              question={question}
              draft={draftOf(question)}
              onChange={(change) => edit(question, change)}
              disabled={expired || pending || disabled}
              freeTextLabel={messages.freeText}
            />
          ))}
          {expired ? (
            <FieldError>{error}</FieldError>
          ) : (
            <div data-window-answers className="contents">
              <RefusalNote>{error}</RefusalNote>
              <DisabledReason
                mode="control"
                reason={
                  open && !pending && !disabled ? (
                    <>
                      {request.questions.length > 1 ? (
                        <span className="block">{open.prompt}</span>
                      ) : null}
                      {messages.unanswered}
                    </>
                  ) : undefined
                }
              >
                <Button
                  type="submit"
                  size="sm"
                  className={cn("self-end", variant === "card" && "mt-1")}
                  disabled={pending || disabled}
                  busy={pending && messages.submit}
                >
                  {messages.submit}
                </Button>
              </DisabledReason>
            </div>
          )}
        </form>
      )}
    </RequestCard>
  );
}

/** One question with options to pick one from: a row of answer buttons. */
function isChoice(request: QuestionRequest, question: Question): boolean {
  return (
    request.questions.length === 1 &&
    !question.multi_select &&
    question.options.length > 0
  );
}

/**
 * The simple question's answer: the options as buttons on one line, the
 * first filled, and "answer directly" opening a text field when the question
 * allows one. A button answers at once.
 */
function ChoiceRow({
  question,
  messages,
  expired,
  pending,
  disabled,
  error,
  onAnswer,
}: {
  readonly question: Question;
  readonly messages: QuestionCardMessages;
  readonly expired: boolean;
  readonly pending: boolean;
  readonly disabled: boolean;
  readonly error: string | undefined;
  readonly onAnswer: (answer: QuestionAnswer) => void;
}) {
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const promptId = useId();
  const blocked = disabled || pending;
  const answer = (selected: string[], free?: string) =>
    onAnswer({
      question_id: question.question_id,
      selected_option_ids: selected,
      ...(free ? { free_text: free } : {}),
    });
  return (
    <>
      <p id={promptId} className="m-0 leading-5 [overflow-wrap:anywhere]">
        {question.prompt}
      </p>
      {expired ? null : (
        <div data-window-answers className="contents">
          <fieldset
            data-window-buttons
            aria-labelledby={promptId}
            className="m-0 flex min-w-0 flex-wrap gap-2 border-0 p-0 max-lg:gap-y-3"
          >
            {question.options.map((option, index) => (
              <Button
                key={option.option_id}
                type="button"
                size="sm"
                variant={index === 0 ? "default" : "outline"}
                className={cn(
                  "px-2.5",
                  index === 0
                    ? "border border-primary"
                    : "border-border-strong",
                )}
                disabled={blocked && !pending}
                aria-disabled={pending || undefined}
                once={true}
                onClick={() => {
                  if (blocked) return;
                  setPicked(option.option_id);
                  answer([option.option_id]);
                }}
                busy={pending && picked === option.option_id && option.label}
              >
                {option.label}
              </Button>
            ))}
            {question.allow_free_text ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="border-border-strong px-2.5"
                aria-expanded={typing}
                disabled={blocked && !pending}
                onClick={() => setTyping((open) => !open)}
              >
                {messages.answerDirect}
              </Button>
            ) : null}
          </fieldset>
          {typing ? (
            <form
              className="flex flex-col gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                const free = text.trim();
                if (free === "" || blocked) return;
                setPicked(null);
                answer([], free);
              }}
            >
              <Input
                // The field opens from a button press; it takes the keyboard.
                autoFocus
                aria-label={messages.freeText}
                value={text}
                maxLength={1000}
                readOnly={pending}
                onChange={(event) => setText(event.target.value)}
              />
              <Button
                type="submit"
                size="sm"
                className="self-start border border-primary px-2.5"
                disabled={blocked && !pending}
                aria-disabled={pending || undefined}
                busy={pending && picked === null && messages.submit}
              >
                {messages.submit}
              </Button>
            </form>
          ) : null}
          <RefusalNote>{error}</RefusalNote>
        </div>
      )}
      {expired ? <FieldError>{error}</FieldError> : null}
    </>
  );
}

function QuestionFields({
  question,
  draft,
  onChange,
  disabled,
  freeTextLabel,
}: {
  readonly question: Question;
  readonly draft: Draft;
  readonly onChange: (change: Partial<Draft>) => void;
  readonly disabled: boolean;
  readonly freeTextLabel: string;
}) {
  const legendId = useId();
  const textRef = useRef<HTMLInputElement>(null);
  const options = question.options;
  const toggle = (id: string) =>
    onChange({
      selected: draft.selected.includes(id)
        ? draft.selected.filter((other) => other !== id)
        : [...draft.selected, id],
    });

  // A row's number picks it, as long as the key is not typed into the text.
  const pickByNumber = (event: KeyboardEvent<HTMLFieldSetElement>) => {
    if (disabled || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target as HTMLElement;
    if (target.tagName === "INPUT" || target.tagName === "TEXTAREA") return;
    const index = Number(event.key) - 1;
    if (!Number.isInteger(index) || index < 0) return;
    const option = options[index];
    if (option) {
      event.preventDefault();
      if (question.multi_select) toggle(option.option_id);
      else onChange({ selected: [option.option_id] });
    } else if (index === options.length && question.allow_free_text) {
      event.preventDefault();
      textRef.current?.focus();
    }
  };

  if (options.length === 0) {
    return (
      <FieldSet className="m-0 gap-2 border-0 p-0">
        <FieldLegend
          variant="label"
          className="mb-1 text-control [overflow-wrap:anywhere]"
        >
          {question.prompt}
        </FieldLegend>
        {question.allow_free_text ? (
          <Field>
            <FieldLabel className="sr-only">{freeTextLabel}</FieldLabel>
            <Textarea
              disabled={disabled}
              value={draft.text}
              placeholder={`${freeTextLabel}…`}
              className="min-h-0 bg-card [field-sizing:content]"
              rows={1}
              onChange={(event) => onChange({ text: event.target.value })}
            />
          </Field>
        ) : null}
      </FieldSet>
    );
  }

  const freeText = question.allow_free_text ? (
    <li className={cn(ROW, "cursor-text")}>
      <Input
        ref={textRef}
        aria-label={freeTextLabel}
        placeholder={`${freeTextLabel}…`}
        disabled={disabled}
        value={draft.text}
        maxLength={1000}
        className="h-auto flex-1 rounded-none border-0 bg-transparent p-0 focus-visible:outline-none enabled:not-aria-invalid:hover:border-0"
        onChange={(event) => onChange({ text: event.target.value })}
      />
      <Key n={options.length + 1} on={draft.text.trim() !== ""} />
    </li>
  ) : null;

  return (
    <FieldSet className="m-0 gap-2 border-0 p-0" onKeyDown={pickByNumber}>
      <FieldLegend
        id={legendId}
        variant="label"
        className="mb-1 text-control [overflow-wrap:anywhere]"
      >
        {question.prompt}
      </FieldLegend>
      {question.multi_select ? (
        <ul className={LIST}>
          {options.map((option, index) => {
            const on = draft.selected.includes(option.option_id);
            return (
              <li key={option.option_id}>
                <FieldLabel className={ROW}>
                  <Checkbox
                    className={HIDDEN}
                    disabled={disabled}
                    checked={on}
                    onCheckedChange={() => toggle(option.option_id)}
                  />
                  <span className="min-w-0 flex-1">{option.label}</span>
                  <Key n={index + 1} on={on} />
                </FieldLabel>
              </li>
            );
          })}
          {freeText}
        </ul>
      ) : (
        <div className={LIST}>
          <RadioGroup
            aria-labelledby={legendId}
            className="flex flex-col gap-0 divide-y"
            disabled={disabled}
            value={draft.selected[0] ?? ""}
            onValueChange={(value) => onChange({ selected: [value] })}
          >
            {options.map((option, index) => (
              <FieldLabel key={option.option_id} className={ROW}>
                <RadioGroupItem className={HIDDEN} value={option.option_id} />
                <span className="min-w-0 flex-1">{option.label}</span>
                <Key
                  n={index + 1}
                  on={draft.selected.includes(option.option_id)}
                />
              </FieldLabel>
            ))}
          </RadioGroup>
          {freeText ? <ul className="m-0 list-none p-0">{freeText}</ul> : null}
        </div>
      )}
    </FieldSet>
  );
}

// The control spans its row unseen, so the row is what is clicked and ringed.
const HIDDEN =
  "absolute inset-0 aspect-auto size-auto rounded-none border-0 bg-transparent opacity-0";

// Each choice is a row of one list, as in a chat app's picker: the words on
// the left, the number that picks it on the right. The control itself is out
// of sight; the row's fill says what is chosen, its ring where focus is.
const LIST =
  "m-0 flex list-none flex-col divide-y overflow-hidden rounded-card border bg-card p-0";
const ROW =
  "relative flex min-h-9 w-full cursor-pointer items-center gap-3 px-3 py-1.5 font-normal text-control [overflow-wrap:anywhere] hover:bg-muted has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-focus-ring has-[[data-state=checked]]:bg-[var(--werft-tone-progress-bg)] has-disabled:cursor-not-allowed has-disabled:opacity-50";

/** The number that picks a row, filled once the row is chosen. */
function Key({ n, on }: { readonly n: number; readonly on: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-5 flex-none items-center justify-center rounded-md text-caption tabular-nums",
        on
          ? "bg-primary text-primary-foreground"
          : "bg-muted text-muted-foreground",
      )}
    >
      {n}
    </span>
  );
}
