import {
  Button,
  cn,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  Text,
  Textarea,
} from "@werft-ai/ui";
import { ArrowUp, Square } from "lucide-react";
import {
  type Dispatch,
  type FormEvent,
  type JSX,
  type KeyboardEvent,
  type SetStateAction,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

export interface ComposerQueuedMessage {
  readonly id: string;
  readonly text: string;
}

export interface ComposerMessages {
  readonly label: string;
  readonly send: string;
  /** Under the field, e.g. how to send from the keyboard. */
  readonly hint?: string | undefined;
  /** Names the list of messages waiting for the current turn to end. */
  readonly queued: string;
}

export interface ComposerProps {
  readonly messages: ComposerMessages;
  /**
   * Resolves once the server accepted the message; the field clears only
   * then. A rejection keeps the text so nothing typed is lost.
   */
  readonly onSend: (text: string) => unknown;
  readonly pending?: boolean | undefined;
  /** The session takes no messages now; `disabledReason` says why. */
  readonly disabled?: boolean | undefined;
  readonly disabledReason?: string | undefined;
  readonly error?: string | undefined;
  readonly queued?: readonly ComposerQueuedMessage[] | undefined;
  readonly placeholder?: string | undefined;
  readonly className?: string | undefined;
  /**
   * The draft held by the screen, so it outlives the composer when the
   * screen moves it. Without these the composer keeps its own.
   */
  readonly value?: string | undefined;
  readonly onValueChange?: Dispatch<SetStateAction<string>> | undefined;
  /**
   * Work is running that the reader may stop. The button stops it while the
   * field is empty, `disabled` or not, and sends once something is typed.
   */
  readonly stop?:
    | {
        readonly label: string;
        readonly pending: boolean;
        readonly onStop: () => void;
      }
    | undefined;
}

export function Composer({
  messages,
  onSend,
  pending = false,
  disabled = false,
  disabledReason,
  error,
  queued = [],
  placeholder,
  className,
  value,
  onValueChange,
  stop,
}: ComposerProps): JSX.Element {
  const [ownText, setOwnText] = useState("");
  const text = value ?? ownText;
  const setText = onValueChange ?? setOwnText;
  // Locks out a second send of the same text before `onSend` settles, even
  // when the screen does not pass `pending`.
  const [sending, setSending] = useState(false);
  const queuedId = useId();
  const blocked = disabled || pending || sending;
  const stopping =
    stop !== undefined && !pending && !sending && text.trim() === "";
  const label = stopping ? stop.label : messages.send;
  const buttonRef = useRef<HTMLButtonElement>(null);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  // The work ended under the keyboard and left a send button that is off,
  // which Chrome takes focus from: the field is where the reader goes on.
  useLayoutEffect(() => {
    const button = buttonRef.current;
    if (
      !stopping &&
      button?.disabled &&
      button.ownerDocument.activeElement === button
    ) {
      fieldRef.current?.focus();
    }
  }, [stopping]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const message = text.trim();
    if (!message || blocked) return;
    setSending(true);
    try {
      await onSend(message);
      // The field stays editable while sending: keep anything typed since.
      setText((current) => (current.trim() === message ? "" : current));
    } catch {
      // The screen shows why through `error`; the text stays for a retry.
    } finally {
      setSending(false);
    }
  };

  // Enter sends and Shift+Enter breaks the line, as a chat does. Not while
  // an IME composes: Enter then picks the Korean or Japanese word.
  const sendFromKeyboard = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    if (event.shiftKey && !event.metaKey && !event.ctrlKey) return;
    event.preventDefault();
    event.currentTarget.form?.requestSubmit();
  };

  return (
    <div
      data-slot="composer"
      className={cn("flex min-w-0 flex-col gap-3", className)}
    >
      {queued.length > 0 ? (
        <div className="flex flex-col gap-1">
          <Text id={queuedId} variant="meta">
            {messages.queued}
          </Text>
          <ol aria-labelledby={queuedId} className="flex flex-col gap-1">
            {queued.map((message) => (
              <li
                key={message.id}
                className="rounded-card border border-dashed px-3 py-2 text-control leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]"
              >
                {message.text}
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      <form onSubmit={submit}>
        <Field data-disabled={disabled || undefined} className="relative gap-1">
          <FieldLabel className="sr-only">{messages.label}</FieldLabel>
          {/* One line that grows with the text, the send button inside at its
              end. The shell draws the field's focus ring: the textarea's own
              would be a second one inside it, on other corners. */}
          <div className="flex min-w-0 items-end gap-2 rounded-card border border-input bg-card py-1.5 pr-1.5 pl-3 max-md:py-0 has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:outline-offset-2 has-[textarea:focus-visible]:outline-focus-ring has-[textarea:disabled]:bg-surface-sunken">
            <Textarea
              ref={fieldRef}
              rows={1}
              value={text}
              placeholder={placeholder}
              disabled={disabled}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={sendFromKeyboard}
              className="max-h-40 min-h-7 flex-1 resize-none border-0 bg-transparent px-0 py-1 leading-5 max-md:min-h-11 max-md:py-2.5 shadow-none [field-sizing:content] focus-visible:outline-0 disabled:opacity-100"
            />
            <Button
              ref={buttonRef}
              type={stopping ? "button" : "submit"}
              size="icon"
              className="size-7 flex-none rounded-full max-md:mb-1 max-md:size-9 disabled:border-transparent disabled:bg-surface-sunken disabled:text-subtle-foreground disabled:opacity-100"
              disabled={!stopping && (blocked || !text.trim())}
              // Not `disabled`: the button keeps the keyboard while it waits.
              aria-disabled={(stopping && stop.pending) || undefined}
              aria-busy={pending || sending || undefined}
              aria-label={label}
              title={label}
              // The press that sent a message may still be repeating.
              once={true}
              onClick={
                stopping && !stop.pending ? () => stop.onStop() : undefined
              }
            >
              {stopping ? (
                <Square
                  className="size-3 fill-current"
                  strokeWidth={2}
                  aria-hidden="true"
                />
              ) : (
                <ArrowUp strokeWidth={2} aria-hidden="true" />
              )}
            </Button>
          </div>
          {disabled && disabledReason ? (
            <FieldDescription>{disabledReason}</FieldDescription>
          ) : messages.hint ? (
            // Read with the field, not shown: a chat line needs no caption.
            <FieldDescription className="absolute size-px overflow-hidden whitespace-nowrap [clip-path:inset(50%)]">
              {messages.hint}
            </FieldDescription>
          ) : null}
          <FieldError>{error}</FieldError>
        </Field>
      </form>
    </div>
  );
}
