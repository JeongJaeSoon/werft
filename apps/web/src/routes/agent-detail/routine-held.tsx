import { unwrap } from "@werft-ai/client";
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
import { MESSAGE_MAX_BYTES } from "../../auth/limits.ts";
import { type MessageKey, useI18n } from "../../i18n/i18n.tsx";
import { BudgetStopHelp } from "./budget.tsx";
import { HiddenPartsHint, useRoutineSave } from "./routine-save.tsx";
import { heldByBudget, labelOf, type Routine } from "./routines.tsx";

const HELD_REASON = {
  guest_instructions: "agent.routines.run.reason.guest_instructions",
  writer_unconfirmed: "agent.routines.run.reason.writer_unconfirmed",
  budget_refused: "agent.routines.held.budget_refused",
  budget_zero: "agent.routines.held.budget_zero",
} as const satisfies Record<NonNullable<Routine["held_reason"]>, MessageKey>;

const utf8 = new TextEncoder();

/**
 * Why no run goes through, and what lifts it: the agent's budget, or a member
 * who saves what the routine asks, with the way to read and save it for
 * whoever may turn the routine on again.
 */
export function RoutineHeld({ routine }: { readonly routine: Routine }) {
  const { t } = useI18n();
  const [reading, setReading] = useState(false);
  const why = labelOf(HELD_REASON, routine.held_reason ?? null);
  if (!why) return null;
  if (heldByBudget(routine)) {
    return (
      <div className="flex min-w-0 flex-col items-start gap-2">
        <Text>{t(why)}</Text>
        <BudgetStopHelp agentId={routine.agent_id} />
      </div>
    );
  }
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
  const id = useId();
  const [text, setText] = useState(instructions);
  const { save, pending, refusal, edited } = useRoutineSave(
    routine,
    (read, saved: string) =>
      unwrap(
        client.PUT("/v1/routines/{id}/instructions", {
          params: { path: { id: routine.id } },
          // An older server gives no revision, and refuses a body with one.
          body: { instructions: saved, ...read },
        }),
      ),
    onClose,
  );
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
            if (problem === null && !pending) save(text);
          }}
        >
          <Field>
            <FieldLabel>{t("agent.routines.form.instructions")}</FieldLabel>
            <Textarea
              rows={8}
              value={text}
              aria-invalid={problem === null ? undefined : true}
              onChange={(event) => {
                setText(event.target.value);
                edited();
              }}
            />
            <HiddenPartsHint routine={routine} />
            {problem === null ? null : <FieldError>{problem}</FieldError>}
          </Field>
        </form>
        {refusal}
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              {t("common.cancel")}
            </Button>
          </DialogClose>
          <Button
            type="submit"
            form={`${id}-form`}
            aria-disabled={pending || undefined}
          >
            {t("agent.routines.held.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
