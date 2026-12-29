import { Button, RequestAnswer, Text } from "@werft-ai/ui";
import { useId, useRef } from "react";
import { useContinueTurn } from "../sessions.ts";
import { useRefusal } from "./refusal-words.ts";
import type { SessionActionProps } from "./session-actions.tsx";
import { useBlockText } from "./text.ts";

/**
 * [Continue] of a turn its worker's lost lease cut off: one new turn with that
 * turn's input. The server judges who may press it as it judges a message of
 * theirs; the host stops drawing it once a later turn follows, which a press
 * itself queues.
 */
export function ContinueTurn({
  sessionId,
  turnId,
  label,
  answers = false,
  unavailable,
  refusal,
}: SessionActionProps & {
  readonly sessionId: string;
  readonly turnId: string;
  /** Another name where a second button stands for the same turn. */
  readonly label?: string;
  /** Stands as the answer of a card over the message box. */
  readonly answers?: boolean;
}) {
  const Press = answers ? RequestAnswer : Button;
  const { t } = useBlockText();
  const resume = useContinueTurn(sessionId);
  const refused = useRefusal(refusal);
  const ref = useRef<HTMLButtonElement>(null);
  const errorId = useId();
  // A credential that may not send has nothing to press.
  if (unavailable?.send !== undefined) return null;
  return (
    <div className="flex flex-col items-start gap-1">
      <Press
        ref={ref}
        type="button"
        size={answers ? undefined : "sm"}
        disabled={resume.isPending}
        aria-describedby={resume.error ? errorId : undefined}
        onClick={() => {
          const page = ref.current?.ownerDocument;
          resume.mutate(
            { turnId },
            {
              // The button goes once the new turn is read; the field is
              // where the reader goes on.
              onSuccess: () =>
                page
                  ?.querySelector<HTMLElement>("textarea:not(:disabled)")
                  ?.focus(),
            },
          );
        }}
      >
        {label ?? t("session.chat.continue")}
      </Press>
      {resume.error ? (
        <Text
          id={errorId}
          variant="meta"
          role="alert"
          className="text-destructive"
        >
          {refused(resume.error)}
        </Text>
      ) : null}
    </div>
  );
}
