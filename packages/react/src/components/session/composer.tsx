import {
  Button,
  cn,
  DisabledReason,
  Field,
  FieldDescription,
  FieldLabel,
  RefusalNote,
  Text,
  Textarea,
  useEnterSends,
} from "@werft-ai/ui";
import { ArrowUp, CircleStop } from "lucide-react";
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
  /** How to send from the keyboard, said only where Enter sends. */
  readonly keys?: string | undefined;
  /** Read with the field, such as when the message runs. */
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
  /** Why the text as written cannot be sent; the field stays open to change it. */
  readonly withheld?: string | undefined;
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
  /** What waits for an answer stands right on the box: the two are one card. */
  readonly joined?: boolean | undefined;
}

export function Composer({
  messages,
  onSend,
  pending = false,
  disabled = false,
  disabledReason,
  withheld,
  error,
  queued = [],
  placeholder,
  className,
  value,
  onValueChange,
  stop,
  joined = false,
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
    if (!message || blocked || withheld !== undefined) return;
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

  // Enter sends and Shift+Enter breaks the line, as a chat does; typed with a
  // thumb, Enter breaks the line and the button sends. Not while an IME
  // composes: Enter then picks the Korean or Japanese word, and Safari says
  // so of that press only by its key code.
  const enterSends = useEnterSends();
  const sendFromKeyboard = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key !== "Enter" ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229
    )
      return;
    const commanded = event.metaKey || event.ctrlKey;
    if (!commanded && (event.shiftKey || !enterSends)) return;
    event.preventDefault();
    // A key held down sends once.
    if (!event.repeat) event.currentTarget.form?.requestSubmit();
  };
  const hint = [enterSends ? messages.keys : undefined, messages.hint]
    .filter((part) => part !== undefined)
    .join(" ");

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
          <div
            className={cn(
              "flex min-w-0 items-end gap-2 rounded-card border bg-card p-1.75 pl-3.25 transition-colors motion-reduce:transition-none max-md:p-1.25 max-md:pl-3.25 has-[textarea:focus-visible]:border-subtle-foreground has-[textarea:disabled]:bg-surface-sunken",
              joined && "rounded-t-none",
            )}
          >
            <Textarea
              ref={fieldRef}
              rows={1}
              value={text}
              placeholder={placeholder}
              disabled={disabled}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={sendFromKeyboard}
              className="max-h-50 min-h-8 flex-1 resize-none overscroll-contain border-0 bg-transparent px-0 py-1 leading-6 wrap-anywhere shadow-none [field-sizing:content] focus-visible:outline-0 disabled:opacity-100 max-md:max-h-52 max-md:min-h-10 max-md:py-2"
            />
            <DisabledReason
              mode="control"
              reason={blocked || stopping ? undefined : withheld}
            >
              <Button
                ref={buttonRef}
                type={stopping ? "button" : "submit"}
                size="icon"
                className="flex-none rounded-row max-md:size-10 max-md:rounded-xl disabled:border-transparent disabled:bg-foreground/9 disabled:text-muted-foreground disabled:opacity-100"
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
                  <CircleStop strokeWidth={1.5} aria-hidden="true" />
                ) : (
                  <ArrowUp strokeWidth={1.5} aria-hidden="true" />
                )}
              </Button>
            </DisabledReason>
          </div>
          {disabled && disabledReason ? (
            <FieldDescription>{disabledReason}</FieldDescription>
          ) : hint ? (
            // Read with the field, not shown: a chat line needs no caption.
            <FieldDescription className="absolute size-px overflow-hidden whitespace-nowrap [clip-path:inset(50%)]">
              {hint}
            </FieldDescription>
          ) : null}
          <RefusalNote>{error}</RefusalNote>
        </Field>
      </form>
    </div>
  );
}
