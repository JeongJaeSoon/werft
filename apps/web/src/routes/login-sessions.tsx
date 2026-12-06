import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ApiError, isApiError, unwrap } from "@werft-ai/client";
import type { ListLoginSessionsResponse } from "@werft-ai/contracts";
import { scopedKey } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  ConfirmDialog,
  EmptyState,
  formatTimestamp,
  Page,
  RowAction,
  RowList,
  StatusText,
  Text,
} from "@werft-ai/ui";
import { useState } from "react";
import { useLeaveSignedOut } from "../auth/signed-out.ts";
import { LoadFailure } from "../components/load-failure.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { ToastProvider, useNotify } from "../components/toast.tsx";
import { errorKey, type MessageKey, useI18n } from "../i18n/i18n.tsx";

// The client hands the id back unbranded.
type LoginSession = Omit<
  ListLoginSessionsResponse["sessions"][number],
  "id"
> & { readonly id: string };

// First match wins: Edge and Opera also say Chrome, Chrome also says Safari.
const BROWSERS: readonly (readonly [RegExp, string])[] = [
  [/\bEdg(?:e|A|iOS)?\//, "Edge"],
  [/\b(?:OPR|Opera)\//, "Opera"],
  [/\bSamsungBrowser\//, "Samsung Internet"],
  [/\b(?:Firefox|FxiOS)\//, "Firefox"],
  [/\b(?:Chrome|CriOS|Chromium)\//, "Chrome"],
  [/\bVersion\/[\d.]+.*\bSafari\//, "Safari"],
];
// iPhones say "like Mac OS X", Android says Linux.
const SYSTEMS: readonly (readonly [RegExp, string])[] = [
  [/\b(?:iPhone|iPad|iPod)\b/, "iOS"],
  [/\bAndroid\b/, "Android"],
  [/\bCrOS\b/, "ChromeOS"],
  [/\bWindows\b/, "Windows"],
  [/\b(?:Macintosh|Mac OS X)\b/, "macOS"],
  [/\bLinux\b/, "Linux"],
];

const first = (
  table: readonly (readonly [RegExp, string])[],
  text: string,
): string | null => table.find(([pattern]) => pattern.test(text))?.[1] ?? null;

/** The browser and system a user agent names; null for either it does not. */
export function browserOf(userAgent: string | null): {
  readonly browser: string | null;
  readonly os: string | null;
} {
  if (userAgent === null) return { browser: null, os: null };
  return { browser: first(BROWSERS, userAgent), os: first(SYSTEMS, userAgent) };
}

function useBrowserName(): (session: LoginSession) => string {
  const { t } = useI18n();
  return (session) => {
    const { browser, os } = browserOf(session.user_agent);
    if (browser === null) return os ?? t("loginSessions.unknownBrowser");
    return os === null
      ? browser
      : t("loginSessions.browserOn", { browser, os });
  };
}

function useMethodName(): (session: LoginSession) => string {
  const { t } = useI18n();
  return ({ login_method: method }) => {
    if (method === null) return t("loginSessions.method.unknown");
    if (method.kind === "password") return t("loginSessions.method.password");
    return method.provider_display_name ?? t("loginSessions.method.oidc");
  };
}

type Confirming =
  | { readonly kind: "one"; readonly session: LoginSession }
  | { readonly kind: "others" };

/** The signed-in person's own sign-ins, each of which they can end. */
export function LoginSessionsScreen() {
  const { t } = useI18n();
  return (
    <ToastProvider dismissLabel={t("common.dismiss")}>
      <LoginSessions />
    </ToastProvider>
  );
}

function LoginSessions() {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const notify = useNotify();
  const leaveSignedOut = useLeaveSignedOut();
  const browserName = useBrowserName();
  const methodName = useMethodName();
  const [confirming, setConfirming] = useState<Confirming | null>(null);
  const key = scopedKey(client, "login-sessions");
  const list = useQuery({
    queryKey: key,
    queryFn: () => unwrap(client.GET("/v1/auth/me/login-sessions")),
  });
  const refusal = (error: ApiError) => {
    setConfirming(null);
    notify(t(errorKey(error.code)), { tone: "error", persistent: true });
  };

  const revoke = useMutation<unknown, ApiError, LoginSession>({
    mutationFn: (session) =>
      unwrap(
        client.DELETE("/v1/auth/me/login-sessions/{id}", {
          params: { path: { id: session.id } },
        }),
      ),
    onSuccess: async (_answer, session) => {
      // This browser's cookie is gone with it.
      if (session.current) return leaveSignedOut();
      setConfirming(null);
      notify(t("loginSessions.revoked"));
      await queryClient.invalidateQueries({ queryKey: key });
    },
    onError: async (error) => {
      if (!isApiError(error, "NOT_FOUND")) return refusal(error);
      // Ended elsewhere or expired since the list was read. The notice says
      // the list was read again, so it waits for that read.
      setConfirming(null);
      await queryClient.invalidateQueries({ queryKey: key });
      notify(t("loginSessions.alreadyGone"));
    },
  });

  const revokeOthers = useMutation<
    { readonly sessions_revoked: number },
    ApiError
  >({
    mutationFn: () =>
      unwrap(client.POST("/v1/auth/me/login-sessions/revoke-others")),
    onSuccess: async (answer) => {
      setConfirming(null);
      // None when the others ended elsewhere after the list was read.
      notify(
        answer.sessions_revoked === 0
          ? t("loginSessions.revokedOthersNone")
          : t("loginSessions.revokedOthers", {
              count: answer.sessions_revoked,
            }),
      );
      await queryClient.invalidateQueries({ queryKey: key });
    },
    onError: refusal,
  });

  // The API orders by last use; this browser's own goes first.
  const sessions = list.data
    ? [...list.data.sessions].sort(
        (a, b) => Number(b.current) - Number(a.current),
      )
    : [];
  const others = sessions.some((session) => !session.current);
  const busy = revoke.isPending || revokeOthers.isPending;
  const at = (iso: string) => formatTimestamp(iso, locale);
  const dialog: {
    title: MessageKey;
    consequence: MessageKey;
    confirm: MessageKey;
  } =
    confirming?.kind === "others"
      ? {
          title: "loginSessions.revokeOthersTitle",
          consequence: "loginSessions.revokeOthersConsequence",
          confirm: "loginSessions.revokeOthers",
        }
      : confirming?.session.current
        ? {
            title: "loginSessions.revokeCurrentTitle",
            consequence: "loginSessions.revokeCurrentConsequence",
            confirm: "loginSessions.revoke",
          }
        : {
            title: "loginSessions.revokeTitle",
            consequence: "loginSessions.revokeConsequence",
            confirm: "loginSessions.revoke",
          };

  return (
    <Page
      title={t("loginSessions.title")}
      description={t("loginSessions.description")}
      actions={
        others ? (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => setConfirming({ kind: "others" })}
          >
            {t("loginSessions.revokeOthers")}
          </Button>
        ) : null
      }
    >
      {list.isPending ? (
        <StatusScreen kind="loading" />
      ) : list.error ? (
        isApiError(list.error, "FORBIDDEN") ? (
          <StatusScreen kind="forbidden" />
        ) : (
          <LoadFailure error={list.error} onRetry={() => void list.refetch()} />
        )
      ) : sessions.length === 0 ? (
        <EmptyState framed title={t("loginSessions.empty")} />
      ) : (
        <>
          <RowList
            variant="joined"
            // The settings layout zeroes the row inset; a framed list needs it.
            className="[--werft-row-padding-x:var(--werft-space-4)]"
            aria-label={t("loginSessions.listTitle")}
          >
            {sessions.map((session) => {
              const name = browserName(session);
              return (
                <li
                  key={session.id}
                  data-current={session.current}
                  className="flex min-h-12 flex-col items-start gap-2 px-[var(--werft-row-padding-x)] py-3 sm:flex-row sm:items-center sm:gap-3"
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Text
                        as="span"
                        weight="medium"
                        className="min-w-0 [overflow-wrap:anywhere]"
                      >
                        {name}
                      </Text>
                      {session.current ? (
                        <Text as="span" variant="meta">
                          <StatusText status="done">
                            {t("loginSessions.current")}
                          </StatusText>
                        </Text>
                      ) : null}
                    </div>
                    {/* A provider's name can be one 64-letter word, or carry
                        direction marks: it wraps anywhere and is isolated. */}
                    <Text
                      as="span"
                      variant="meta"
                      data-field="login-method"
                      className="min-w-0 [overflow-wrap:anywhere]"
                    >
                      {t("loginSessions.methodLabel")}:{" "}
                      <bdi>{methodName(session)}</bdi>
                    </Text>
                    <Text
                      as="div"
                      variant="meta"
                      className="flex flex-wrap gap-x-3 gap-y-1"
                    >
                      <span>
                        {t("loginSessions.signedInAt", {
                          at: at(session.created_at),
                        })}
                      </span>
                      <span>
                        {session.last_seen_at === null
                          ? t("loginSessions.lastSeenNone")
                          : t("loginSessions.lastSeenAt", {
                              at: at(session.last_seen_at),
                            })}
                      </span>
                      <span>
                        {t("loginSessions.expiresAt", {
                          at: at(session.expires_at),
                        })}
                      </span>
                    </Text>
                  </div>
                  <RowAction
                    variant="danger"
                    className="shrink-0"
                    disabled={busy}
                    aria-label={t("loginSessions.revokeFor", {
                      session: session.current
                        ? `${name} (${t("loginSessions.current")})`
                        : name,
                    })}
                    onClick={() => setConfirming({ kind: "one", session })}
                  >
                    {t("loginSessions.revoke")}
                  </RowAction>
                </li>
              );
            })}
          </RowList>
          <Text as="p" variant="meta">
            {t("loginSessions.lastSeenNote")}
          </Text>
        </>
      )}
      <ConfirmDialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
        title={t(dialog.title)}
        consequence={t(dialog.consequence)}
        target={
          confirming?.kind === "one" ? browserName(confirming.session) : null
        }
        confirmLabel={t(dialog.confirm)}
        cancelLabel={t("common.cancel")}
        tone="danger"
        busy={busy}
        onConfirm={() => {
          if (confirming?.kind === "one") revoke.mutate(confirming.session);
          else if (confirming?.kind === "others") revokeOthers.mutate();
        }}
      />
    </Page>
  );
}
