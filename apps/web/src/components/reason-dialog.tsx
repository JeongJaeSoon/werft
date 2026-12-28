import { useMutation } from "@tanstack/react-query";
import type { ApiError } from "@werft-ai/client";
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  Textarea,
} from "@werft-ai/ui";
import {
  type FormEvent,
  type ReactNode,
  type RefObject,
  useRef,
  useState,
} from "react";
import { useI18n } from "../i18n/i18n.tsx";

/** contracts' emergency-stop reason max; apps/web imports contracts as types only. */
const REASON_MAX = 500;

type ReasonFormProps = {
  readonly title: string;
  /** What the write does, a paragraph each. */
  readonly body: ReactNode;
  /** Between the body and the field: who stopped it, when and why. */
  readonly record?: ReactNode;
  readonly reasonHint: string;
  /** Under the field: what others will read. */
  readonly notice?: ReactNode;
  readonly danger: boolean;
  readonly submitLabel: string;
  readonly pendingLabel: string;
  /** Answers with the line that says it is done. */
  readonly write: (reason: string) => Promise<string>;
  readonly refusal: (error: ApiError) => string;
  /** Runs after a refusal too: it may mean someone else was first. */
  readonly reread: () => Promise<unknown>;
  readonly onClose: () => void;
  readonly onDone: (message: string) => void;
};

/** A write that takes a reason for the audit log: an emergency stop, or its end. */
export function ReasonDialog({
  open,
  landing,
  onClose,
  onDone,
  ...form
}: ReasonFormProps & {
  readonly open: boolean;
  /** Where the focus goes once the write takes the opening button away. */
  readonly landing: RefObject<HTMLElement | null>;
}) {
  const opener = useRef<HTMLElement | null>(null);
  const done = useRef(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent
        className="max-h-[calc(100dvh-var(--werft-space-8))] overflow-y-auto sm:max-w-130 md:p-6"
        onOpenAutoFocus={() => {
          const from = document.activeElement;
          opener.current = from instanceof HTMLElement ? from : null;
          done.current = false;
        }}
        // Radix gives the focus back only to a Dialog.Trigger. After the
        // write the button that opened this goes with its row or band, and a
        // reread that found someone else first has already taken it.
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const back = done.current || !opener.current?.isConnected;
          (back ? landing.current : opener.current)?.focus();
        }}
      >
        {open ? (
          <ReasonForm
            {...form}
            onClose={onClose}
            onDone={(message) => {
              done.current = true;
              onDone(message);
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function ReasonForm({
  title,
  body,
  record,
  reasonHint,
  notice,
  danger,
  submitLabel,
  pendingLabel,
  write: send,
  refusal,
  reread,
  onClose,
  onDone,
}: ReasonFormProps) {
  const { t } = useI18n();
  const [reason, setReason] = useState("");
  const [blank, setBlank] = useState(false);
  const tooLong = reason.trim().length > REASON_MAX;
  const write = useMutation<string, ApiError, string>({
    mutationFn: send,
    onSuccess: (message) => {
      onDone(message);
      onClose();
    },
    onSettled: reread,
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (write.isPending) return;
    const trimmed = reason.trim();
    if (trimmed === "") {
      setBlank(true);
      return;
    }
    if (tooLong) return;
    write.mutate(trimmed);
  };
  return (
    <form
      onSubmit={submit}
      className="grid min-w-0 grid-cols-1 gap-4"
      noValidate
    >
      <DialogHeader className="text-left">
        <DialogTitle className="[overflow-wrap:anywhere]">{title}</DialogTitle>
        <DialogDescription asChild>
          <div className="grid gap-1.5">{body}</div>
        </DialogDescription>
      </DialogHeader>
      {record}
      {/* An error is the line's to say, not the label's and the border's too. */}
      <Field className="data-[invalid=true]:text-foreground">
        <FieldLabel>{t("agent.estop.reason")}</FieldLabel>
        <Textarea
          className="min-h-21 aria-invalid:border-input"
          rows={3}
          value={reason}
          readOnly={write.isPending}
          required
          onChange={(event) => {
            setReason(event.target.value);
            setBlank(false);
          }}
        />
        <FieldDescription>{reasonHint}</FieldDescription>
        <FieldError className="text-control">
          {blank
            ? t("agent.estop.reasonRequired")
            : tooLong
              ? t("agent.estop.reasonTooLong", { max: REASON_MAX })
              : null}
        </FieldError>
      </Field>
      {notice}
      {write.error ? <FieldError>{refusal(write.error)}</FieldError> : null}
      {/* Side by side on a phone too, as the design draws them. */}
      <DialogFooter className="flex-row justify-end">
        <DialogClose asChild>
          <Button type="button" variant="outline" disabled={write.isPending}>
            {t("common.cancel")}
          </Button>
        </DialogClose>
        <Button
          type="submit"
          variant={danger ? "destructive" : "default"}
          disabled={write.isPending}
          busy={write.isPending ? pendingLabel : undefined}
        >
          {submitLabel}
        </Button>
      </DialogFooter>
    </form>
  );
}
