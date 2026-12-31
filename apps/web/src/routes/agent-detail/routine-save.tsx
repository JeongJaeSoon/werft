import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  FieldDescription,
  RefusalNote,
} from "@werft-ai/ui";
import { type ReactNode, useState } from "react";
import { useRole } from "../../auth/guard.tsx";
import { reasonCode } from "../../components/refusal.ts";
import { useI18n } from "../../i18n/i18n.tsx";
import {
  type Routine,
  routineRefusal,
  routinesKey,
  runsKey,
  scheduleText,
} from "./routines.tsx";

/** Not a managing team that changed meanwhile, which has the same code. */
const savedMeanwhile = (error: ApiError) =>
  error.code === "REVISION_CONFLICT" && reasonCode(error) === "routine_changed";

/** What a save says of the routine it was made from. */
export type ReadSent = {
  revision?: number;
  hidden_digest?: string;
  drop_hidden?: boolean;
};

/** The marks of hidden parts that a refused save had lost. */
function missingMarks(error: ApiError): string[] {
  if (reasonCode(error) !== "hidden_part_missing") return [];
  const { missing } = error.details as { missing?: unknown };
  return Array.isArray(missing) ? missing.map(String) : [];
}

/**
 * Saves over the routine as it read when its dialog opened, not as the page
 * reads it since, so a save of someone else's in between is refused. A refused
 * one reads the routine again: the refusal shows what it says now, and the
 * next save goes over that. One that lost the mark of a hidden part is refused
 * too, and saved without the part only once the person says so.
 */
export function useRoutineSave<Written>(
  routine: Routine,
  put: (read: ReadSent, written: Written) => Promise<unknown>,
  onSaved: () => void,
) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const [opened] = useState(routine);
  const [now, setNow] = useState<Routine | null>(null);
  const read = now ?? opened;
  const save = useMutation<
    unknown,
    ApiError,
    { written: Written; dropHidden: boolean }
  >({
    mutationFn: ({ written, dropHidden }) =>
      put(
        {
          ...(read.revision !== undefined && { revision: read.revision }),
          ...(read.hidden_digest !== undefined && {
            hidden_digest: read.hidden_digest,
          }),
          ...(dropHidden && { drop_hidden: true }),
        },
        written,
      ),
    onSuccess: async () => {
      await Promise.all(
        [
          routinesKey(client, routine.agent_id),
          runsKey(client, routine.id),
        ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      );
      onSaved();
    },
    onError: async (error) => {
      if (!savedMeanwhile(error)) return;
      const read = await unwrap(
        client.GET("/v1/routines/{id}", {
          params: { path: { id: routine.id }, query: { limit: 1 } },
        }),
      ).catch(() => null);
      if (read) setNow(read.routine);
    },
  });
  const missing = save.error ? missingMarks(save.error) : [];
  const refusal: ReactNode = save.error ? (
    <>
      <RefusalNote>{routineRefusal(t, save.error, role)}</RefusalNote>
      {missing.length > 0 ? (
        <Alert>
          <AlertTitle>{t("agent.routines.form.hiddenMissing")}</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2 whitespace-pre-wrap">
            {[...missing, t("agent.routines.form.hiddenMissingHint")].join(
              "\n",
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                if (save.variables) {
                  save.mutate({ ...save.variables, dropHidden: true });
                }
              }}
            >
              {t("agent.routines.form.hiddenDrop")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {savedMeanwhile(save.error) && now ? (
        <Alert>
          <AlertTitle>{t("agent.routines.form.now")}</AlertTitle>
          <AlertDescription className="whitespace-pre-wrap">
            {[
              now.name,
              scheduleText(t, locale, now.schedule, now.time_zone),
              now.instructions,
            ].join("\n")}
          </AlertDescription>
        </Alert>
      ) : null}
    </>
  ) : null;
  return {
    save: (written: Written) => save.mutate({ written, dropHidden: false }),
    pending: save.isPending,
    refusal,
    /** Told of each edit: what was to be saved without a part is no more. */
    edited: () => {
      if (missing.length > 0) save.reset();
    },
  };
}

/** Under the instructions, where a part of them is hidden from the reader. */
export function HiddenPartsHint({ routine }: { readonly routine: Routine }) {
  const { t } = useI18n();
  return routine.hidden_digest === undefined ? null : (
    <FieldDescription>{t("agent.routines.form.hiddenHint")}</FieldDescription>
  );
}
