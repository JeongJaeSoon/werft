import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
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
  FieldError,
  FieldLabel,
  Text,
  Textarea,
} from "@werft-ai/ui";
import { useId, useState } from "react";
import { useRole } from "../../auth/guard.tsx";
import { MESSAGE_MAX_BYTES } from "../../auth/limits.ts";
import { type MessageKey, useI18n } from "../../i18n/i18n.tsx";
import {
  labelOf,
  type Routine,
  routineRefusal,
  routinesKey,
  runsKey,
} from "./routines.tsx";

const HELD_REASON = {
  guest_instructions: "agent.routines.run.reason.guest_instructions",
  writer_unconfirmed: "agent.routines.run.reason.writer_unconfirmed",
} as const satisfies Record<NonNullable<Routine["held_reason"]>, MessageKey>;

const utf8 = new TextEncoder();

/**
 * Why no run opens until a member saves what the routine asks, with the way to
 * read and save it for whoever may turn the routine on again.
 */
export function RoutineHeld({ routine }: { readonly routine: Routine }) {
  const { t } = useI18n();
  const [reading, setReading] = useState(false);
  const why = labelOf(HELD_REASON, routine.held_reason ?? null);
  if (!why) return null;
  return (
    <div className="flex min-w-0 flex-col items-start gap-2">
      <Text>{t(why)}</Text>
      {routine.allowed?.save_instructions && routine.instructions !== null ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setReading(true)}
        >
          {t("agent.routines.held.read")}
        </Button>
      ) : null}
      {reading && routine.instructions !== null ? (
        <InstructionsDialog
          routine={routine}
          instructions={routine.instructions}
          onClose={() => setReading(false)}
        />
      ) : null}
    </div>
  );
}

function InstructionsDialog({
  routine,
  instructions,
  onClose,
}: {
  readonly routine: Routine;
  readonly instructions: string;
  readonly onClose: () => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const id = useId();
  const [text, setText] = useState(instructions);
  const save = useMutation<unknown, ApiError, string>({
    mutationFn: (saved) =>
      unwrap(
        client.PUT("/v1/routines/{id}/instructions", {
          params: { path: { id: routine.id } },
          body: { instructions: saved },
        }),
      ),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: routinesKey(client, routine.agent_id),
        }),
        queryClient.invalidateQueries({
          queryKey: runsKey(client, routine.id),
        }),
      ]);
      onClose();
    },
  });
  const tooLong = utf8.encode(text).length > MESSAGE_MAX_BYTES;
  const problem = tooLong
    ? t("agent.routines.form.instructionsTooLong", {
        max: MESSAGE_MAX_BYTES / 1024,
      })
    : text.trim() === ""
      ? t("agent.routines.form.needInstructions")
      : null;
  return (
    <Dialog
      open={true}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-[var(--werft-layout-reading-width)]">
        <DialogHeader>
          <DialogTitle>{t("agent.routines.held.title")}</DialogTitle>
          <DialogDescription>{t("agent.routines.held.hint")}</DialogDescription>
        </DialogHeader>
        <form
          id={`${id}-form`}
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (problem === null && !save.isPending) save.mutate(text);
          }}
        >
          <Field>
            <FieldLabel>{t("agent.routines.form.instructions")}</FieldLabel>
            <Textarea
              rows={8}
              value={text}
              aria-invalid={problem === null ? undefined : true}
              onChange={(event) => setText(event.target.value)}
            />
            {problem === null ? null : <FieldError>{problem}</FieldError>}
          </Field>
        </form>
        {save.error ? (
          <FieldError>{routineRefusal(t, save.error, role)}</FieldError>
        ) : null}
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              {t("common.cancel")}
            </Button>
          </DialogClose>
          <Button
            type="submit"
            form={`${id}-form`}
            aria-disabled={save.isPending || undefined}
          >
            {t("agent.routines.held.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
