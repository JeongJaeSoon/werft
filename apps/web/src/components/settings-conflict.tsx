import { useMutation } from "@tanstack/react-query";
import type { ApiError } from "@werft-ai/client";
import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  Button,
  RefusalNote,
  Text,
} from "@werft-ai/ui";
import { useI18n } from "../i18n/i18n.tsx";

/**
 * What was read again after a conflict, beside a form that still shows what
 * its reader put in.
 */
export function SavedNow({ value }: { readonly value: string }) {
  const { t } = useI18n();
  return (
    <Text as="p" variant="meta" role="status" className="m-0 wrap-anywhere">
      {t("agent.conflict.now", { value: value || t("agent.noActive") })}
    </Text>
  );
}

/**
 * Said when settings are not the ones the reader changed: nothing was saved,
 * and the way on is to read them again.
 */
export function SettingsConflict<Latest>({
  read,
  refusal,
  onReloaded,
}: {
  readonly read: () => Promise<Latest>;
  readonly refusal: (error: ApiError) => string;
  readonly onReloaded: (latest: Latest) => void;
}) {
  const { t } = useI18n();
  const reload = useMutation<Latest, ApiError>({
    mutationFn: read,
    onSuccess: onReloaded,
  });
  return (
    <Alert asChild variant="red" data-status="conflict" role="alert">
      <section>
        <AlertTitle asChild>
          <h3 className="m-0">{t("agent.conflict.title")}</h3>
        </AlertTitle>
        <AlertDescription>{t("agent.conflict.body")}</AlertDescription>
        {reload.error ? (
          <RefusalNote>{refusal(reload.error)}</RefusalNote>
        ) : null}
        <AlertActions>
          <Button
            type="button"
            variant="outline"
            disabled={reload.isPending}
            onClick={() => reload.mutate()}
          >
            {t("agent.conflict.reload")}
          </Button>
        </AlertActions>
      </section>
    </Alert>
  );
}
