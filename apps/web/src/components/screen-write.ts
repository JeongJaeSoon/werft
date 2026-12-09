import {
  type QueryKey,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import type { ApiClient, ApiError } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import { useRole } from "../auth/guard.tsx";
import { type Translate, useI18n } from "../i18n/i18n.tsx";

/** How one screen's writes go: its words for a refusal and the reads they touch. */
export interface ScreenWriteRules {
  readonly refusal: (
    t: Translate,
    error: ApiError,
    role: string | undefined,
  ) => string;
  readonly reread: (client: ApiClient) => readonly QueryKey[];
  /**
   * `settled`: a refusal is news too (a revision moved), so the reads are
   * refreshed after either answer; `done`: only after the write went through.
   */
  readonly after: "done" | "settled";
  readonly gcTime?: number;
}

/** A write on a screen: the answer handed on, the refusal in its words, its reads refreshed. */
export function useScreenWrite<V, R>(
  write: (client: ApiClient, variables: V) => Promise<R>,
  rules: ScreenWriteRules,
  handlers: {
    readonly onDone: (answer: R, variables: V) => void;
    readonly onRefused: (text: string, error: ApiError) => void;
  },
) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const role = useRole();
  const reread = () =>
    Promise.all(
      rules
        .reread(client)
        .map((queryKey) => cache.invalidateQueries({ queryKey })),
    );
  return useMutation<R, ApiError, V>({
    ...(rules.gcTime === undefined ? {} : { gcTime: rules.gcTime }),
    mutationFn: (variables) => write(client, variables),
    onSuccess: async (answer, variables) => {
      handlers.onDone(answer, variables);
      if (rules.after === "done") await reread();
    },
    onError: (error) =>
      handlers.onRefused(rules.refusal(t, error, role), error),
    ...(rules.after === "settled" ? { onSettled: reread } : {}),
  });
}
