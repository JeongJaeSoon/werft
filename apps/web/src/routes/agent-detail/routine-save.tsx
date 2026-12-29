import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import { Alert, AlertDescription, AlertTitle, RefusalNote } from "@werft-ai/ui";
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

/**
 * Saves over the routine as it read when its dialog opened, not as the page
 * reads it since, so a save of someone else's in between is refused. A refused
 * one reads the routine again: the refusal shows what it says now, and the
 * next save goes over that.
 */
export function useRoutineSave<Written>(
  routine: Routine,
  put: (revision: number | undefined, written: Written) => Promise<unknown>,
  onSaved: () => void,
) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const [opened] = useState(routine);
  const [now, setNow] = useState<Routine | null>(null);
  const save = useMutation<unknown, ApiError, Written>({
    mutationFn: (written) => put((now ?? opened).revision, written),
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
  const refusal: ReactNode = save.error ? (
    <>
      <RefusalNote>{routineRefusal(t, save.error, role)}</RefusalNote>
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
  return { save, refusal };
}
