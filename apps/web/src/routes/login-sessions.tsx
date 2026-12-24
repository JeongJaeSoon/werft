import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ApiError, isApiError, unwrap } from "@werft-ai/client";
import type { ListLoginSessionsResponse } from "@werft-ai/contracts";
import { scopedKey } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  ConfirmDialog,
  EmptyState,
  RowAction,
  SettingsSection,
  StatusText,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  TableTime,
  Text,
} from "@werft-ai/ui";
import { useState } from "react";
import { useLeaveSignedOut } from "../auth/signed-out.ts";
import { LoadFailure } from "../components/load-failure.tsx";
import { PHONE_LINE, PHONE_ROW } from "../components/stacked-cells.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import { ToastProvider, useNotify } from "../components/toast.tsx";
import { errorKey, type MessageKey, useI18n } from "../i18n/i18n.tsx";

// The hash of the links that open this section.
const SECTION_ID = "login-sessions";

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
    if (method === null) return t("loginSessions.notRecorded");
    if (method.kind === "password") return t("loginSessions.method.password");
    return method.provider_display_name ?? t("loginSessions.method.oidc");
  };
}

type Confirming =
  | { readonly kind: "one"; readonly session: LoginSession }
  | { readonly kind: "others" };

/** The signed-in person's own sign-ins, each of which they can end. */
export function LoginSessions() {
  const { t } = useI18n();
  return (
    <ToastProvider dismissLabel={t("common.dismiss")}>
      <LoginSessionsSection />
    </ToastProvider>
  );
}

function LoginSessionsSection() {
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
    <SettingsSection
      id={SECTION_ID}
      tabIndex={-1}
      title={t("nav.loginSessions")}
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
          <TableContainer label={t("loginSessions.listTitle")} framed>
            <Table aria-label={t("loginSessions.listTitle")} stackOnPhone>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col" ratio={3}>
                    {t("loginSessions.browser")}
                  </TableHead>
                  <TableHead scope="col" ratio={2}>
                    {t("loginSessions.methodLabel")}
                  </TableHead>
                  <TableHead scope="col" ratio={1} variant="nowrap">
                    {t("loginSessions.signedIn")}
                  </TableHead>
                  <TableHead scope="col" ratio={2} variant="nowrap">
                    {t("loginSessions.lastSeen")}
                  </TableHead>
                  <TableHead scope="col" ratio={1} variant="nowrap">
                    {t("loginSessions.expires")}
                  </TableHead>
                  <TableHead scope="col" ratio={0} variant="actions">
                    <span className="sr-only">
                      {t("members.column.actions")}
                    </span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sessions.map((session) => {
                  const name = browserName(session);
                  return (
                    <TableRow
                      key={session.id}
                      className={PHONE_ROW}
                      data-current={session.current}
                    >
                      <TableCell className={PHONE_LINE}>
                        <span className="inline-flex flex-wrap items-center gap-2">
                          <Text as="span" weight="medium">
                            {name}
                          </Text>
                          {session.current ? (
                            <Text as="span" variant="meta">
                              <StatusText status="done">
                                {t("loginSessions.current")}
                              </StatusText>
                            </Text>
                          ) : null}
                        </span>
                      </TableCell>
                      {/* A provider's name can be one 64-letter word, or carry
                          direction marks: it wraps anywhere and is isolated. */}
                      <TableCell
                        keepOnPhone
                        className={`${PHONE_LINE} whitespace-normal wrap-anywhere`}
                        data-label={t("loginSessions.methodLabel")}
                      >
                        <bdi>{methodName(session)}</bdi>
                      </TableCell>
                      <TableCell
                        keepOnPhone
                        variant="nowrap"
                        className={PHONE_LINE}
                        data-label={t("loginSessions.signedIn")}
                      >
                        <TableTime
                          value={session.created_at}
                          locale={locale}
                          dateAlone
                        />
                      </TableCell>
                      <TableCell
                        keepOnPhone
                        variant="nowrap"
                        className={PHONE_LINE}
                        data-label={t("loginSessions.lastSeen")}
                      >
                        {session.last_seen_at === null ? (
                          t("loginSessions.notRecorded")
                        ) : (
                          <TableTime
                            value={session.last_seen_at}
                            locale={locale}
                          />
                        )}
                      </TableCell>
                      <TableCell
                        keepOnPhone
                        variant="nowrap"
                        className={PHONE_LINE}
                        data-label={t("loginSessions.expires")}
                      >
                        <TableTime
                          value={session.expires_at}
                          locale={locale}
                          dateAlone
                        />
                      </TableCell>
                      <TableCell
                        keepOnPhone
                        variant="actions"
                        className={`${PHONE_LINE} max-md:text-left`}
                      >
                        <RowAction
                          disabled={busy}
                          aria-label={t("loginSessions.revokeFor", {
                            session: session.current
                              ? `${name} (${t("loginSessions.current")})`
                              : name,
                          })}
                          onClick={() =>
                            setConfirming({ kind: "one", session })
                          }
                        >
                          {t("loginSessions.revoke")}
                        </RowAction>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </TableContainer>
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
    </SettingsSection>
  );
}
