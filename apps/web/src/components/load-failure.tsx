import { ApiError } from "@werft-ai/client";
import { ERROR_GUIDANCE, guidanceFor } from "@werft-ai/react/components";
import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  Button,
  ErrorState,
} from "@werft-ai/ui";
import { errorKey, useI18n } from "../i18n/i18n.tsx";

/**
 * Whether a read failed. One refused or not there did not: what it would list
 * is not the reader's to see.
 */
export function failedRead(read: {
  readonly isError: boolean;
  readonly error: unknown;
}): boolean {
  if (!read.isError) return false;
  const code = read.error instanceof ApiError ? read.error.code : undefined;
  return code !== "FORBIDDEN" && code !== "NOT_FOUND";
}

/**
 * A read that failed: what to do about it, with a button that asks again. The
 * API's error code shows only where there are no words for it, and the request's
 * number only where a 5xx named no code, as the one thing to quote when asking
 * for help. A read that failed while an earlier answer is still
 * on screen (`kept`) is an alert above it. A 403 is not this; each screen says
 * who may see it instead.
 */
export function LoadFailure({
  error,
  onRetry,
  guidance,
  kept = false,
  stale,
}: {
  readonly error: unknown;
  readonly onRetry: () => void;
  /** The screen's own instruction, where it knows more than the code. */
  readonly guidance?: string | undefined;
  readonly kept?: boolean;
  /** With `kept`: says in words that what stays below is from before. */
  readonly stale?: string | undefined;
}) {
  const { t, locale } = useI18n();
  const code = error instanceof ApiError ? error.code : undefined;
  // Codes only the web client makes (NETWORK_ERROR) are not in the shared table.
  // "UNKNOWN" is the client's own word for an answer that names no code.
  const crashed =
    error instanceof ApiError && code === "UNKNOWN" && error.status >= 500;
  const said =
    guidance ??
    (crashed ? t("error.SERVER", { status: error.status }) : undefined) ??
    (code && !Object.hasOwn(ERROR_GUIDANCE, code)
      ? t(errorKey(code))
      : undefined) ??
    guidanceFor(code, locale) ??
    t("error.UNKNOWN");
  const wordless = guidance
    ? undefined
    : crashed
      ? (error.requestId ?? undefined)
      : code !== "UNKNOWN" && said === t("error.UNKNOWN")
        ? code
        : undefined;
  if (kept) {
    return (
      <Alert variant="red" role="alert">
        <AlertTitle>{t("status.loadFailed")}</AlertTitle>
        <AlertDescription>
          {said}
          {wordless ? (
            <>
              {" "}
              <code className="wrap-anywhere">{wordless}</code>
            </>
          ) : null}
        </AlertDescription>
        {stale ? <AlertDescription>{stale}</AlertDescription> : null}
        <AlertActions>
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            {t("common.retry")}
          </Button>
        </AlertActions>
      </Alert>
    );
  }
  return (
    <ErrorState
      title={t("status.loadFailed")}
      guidance={said}
      code={wordless}
      retry={onRetry}
      retryLabel={t("common.retry")}
    />
  );
}
