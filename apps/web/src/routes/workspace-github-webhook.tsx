import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ApiClient, type ApiError, unwrap } from "@werft-ai/client";
import type {
  GitHubWebhookDeliveryStatus,
  GitHubWebhookFailure,
  GitHubWebhookSettings,
  GitHubWebhookUpdate,
  GitHubWebhookUpdateFailure,
  RetryGitHubWebhookUpdatesResponse,
  UpdateGitHubWebhookSettingsResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Code,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FormActions,
  RelativeTime,
  RowAction,
  RowListItem,
  SettingInput,
  SettingRow,
  SettingsSection,
  Skeleton,
  StatusText,
  Text,
} from "@werft-ai/ui";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { refusalText, useRole } from "../auth/guard.tsx";
import { AddressWords } from "../components/address-code.tsx";
import { useReveal } from "../components/advanced.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { reasonCode } from "../components/refusal.ts";
import { useI18n } from "../i18n/i18n.tsx";
import { sectionTarget } from "./section-target.ts";
import type { OnOutcome } from "./workspace-settings.tsx";
import { eventsBaseOf } from "./workspace-slack-events.tsx";

const PERMISSION = "installation.settings.manage";
const WEBHOOK_PATH = "/v1/github/webhook";
// GITHUB_WEBHOOK_RETRY_MAX; contracts are type-only in the web app.
const RETRY_BATCH = 100;

const settingsKey = (client: ApiClient) =>
  scopedKey(client, "github-webhook-settings");

export const WEBHOOK_REASON = {
  github_rejected: "github.webhook.reason.githubRejected",
  url_refused: "github.webhook.reason.urlRefused",
  github_unreachable: "github.webhook.reason.githubUnreachable",
  key_unreadable: "github.webhook.reason.keyUnreadable",
  not_found: "github.webhook.reason.notFound",
} as const satisfies Record<GitHubWebhookUpdateFailure, string>;

type Failed = Extract<GitHubWebhookUpdate, { outcome: "failed" }>;

const DELIVERY_STATE = {
  none: { dot: "idle", label: "github.deliveries.state.none" },
  ok: { dot: "done", label: "github.deliveries.state.ok" },
  failing: { dot: "failed", label: "github.deliveries.state.failing" },
} as const satisfies Record<GitHubWebhookDeliveryStatus["state"], object>;

const DELIVERY_FAILURE = {
  rate_limited: "github.deliveries.failure.rate_limited",
  body_unreadable: "github.deliveries.failure.body_unreadable",
  processing_failed: "github.deliveries.failure.processing_failed",
} as const satisfies Record<GitHubWebhookFailure, string>;

/** What GitHub last sent for one App, and whether it was taken. */
function DeliveryRow({
  name,
  deliveries: { state, last, failed_24h, mismatched },
}: {
  readonly name: string;
  readonly deliveries: GitHubWebhookDeliveryStatus;
}) {
  const { t, locale } = useI18n();
  useReveal(state === "failing" || Boolean(mismatched));
  return (
    <SettingRow
      title={name}
      badge={
        mismatched ? (
          <Badge variant="amber">{t("isolationChecks.warning")}</Badge>
        ) : undefined
      }
      status={
        <StatusText status={DELIVERY_STATE[state].dot}>
          {t(DELIVERY_STATE[state].label)}
        </StatusText>
      }
      description={
        last ? (
          <>
            {t("github.deliveries.last")}{" "}
            <RelativeTime value={last.received_at} locale={locale} />
            {[last.event, last.repository].map((part) =>
              part === null ? null : ` · ${part}`,
            )}
          </>
        ) : (
          t("github.deliveries.none")
        )
      }
      meta={
        last?.failure || failed_24h > 0
          ? [
              last?.failure && t(DELIVERY_FAILURE[last.failure]),
              failed_24h > 0 &&
                t("github.deliveries.failed", { count: failed_24h }),
            ]
              .filter(Boolean)
              .join(" · ")
          : undefined
      }
      details={
        mismatched ? (
          <>
            <p className="m-0">
              {t(
                mismatched.at_least
                  ? "github.deliveries.mismatchedAtLeast"
                  : "github.deliveries.mismatched",
                { count: mismatched.count_24h },
              )}{" "}
              {t("github.deliveries.mismatchedWhy")}
            </p>
            <p className="m-0">
              {t("github.deliveries.mismatchedLast")}{" "}
              <RelativeTime value={mismatched.last_at} locale={locale} />
            </p>
          </>
        ) : undefined
      }
    />
  );
}

/**
 * Where GitHub's App webhooks enter, for the whole installation: the
 * owner's, in the GitHub card. Saving says first which Apps GitHub is asked
 * to change, other workspaces' included; an App GitHub did not change stays
 * listed with its reason and a retry.
 */
export function GitHubWebhookSetting({
  onOutcome,
}: {
  readonly onOutcome: OnOutcome;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const read = useQuery({
    queryKey: settingsKey(client),
    queryFn: () =>
      unwrap(
        client.GET("/v1/github-webhook-settings"),
      ) as Promise<GitHubWebhookSettings>,
    retry: false,
  });
  const saved = read.data?.webhook_public_url ?? null;
  const [draft, setDraft] = useState("");
  const [shownError, setShownError] = useState<string | null>(null);
  const [failed, setFailed] = useState<Failed[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const failedRef = useRef<HTMLDivElement>(null);
  const changeRef = useRef<HTMLButtonElement>(null);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    setDraft(saved ?? "");
  }, [saved]);

  // The button and the form stand in each other's place: focus goes to the
  // one that came, unless the reader is already elsewhere.
  const wasEditing = useRef(false);
  useEffect(() => {
    if (
      editing !== wasEditing.current &&
      document.activeElement === document.body
    )
      (editing ? inputRef : changeRef).current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  // The list replaces the button that was pressed; the reader lands on it
  // once it is drawn.
  const focusFailed = useRef(false);
  useEffect(() => {
    if (focusFailed.current && failed.length > 0) failedRef.current?.focus();
    focusFailed.current = false;
  }, [failed]);

  const settle = (updates: GitHubWebhookUpdate[]) => {
    const left = updates.filter(
      (update): update is Failed => update.outcome === "failed",
    );
    focusFailed.current = left.length > 0;
    setFailed(left);
    return left;
  };

  const save = useMutation<
    UpdateGitHubWebhookSettingsResponse,
    ApiError,
    string | null
  >({
    mutationFn: (value) =>
      unwrap(
        client.PUT("/v1/github-webhook-settings", {
          body: { webhook_public_url: value },
        }),
      ),
    onMutate: () => {
      onOutcome(null);
      setShownError(null);
      setFailed([]);
    },
    onSuccess: (answer) => {
      const { receipt_id: _receipt, updates, ...next } = answer;
      queryClient.setQueryData<GitHubWebhookSettings>(
        settingsKey(client),
        next,
      );
      const left = settle(updates);
      setEditing(false);
      const changed = updates.length - left.length;
      onOutcome({
        kind: "notice",
        text:
          next.webhook_public_url === null
            ? t("github.webhook.cleared")
            : changed > 0
              ? t("github.webhook.savedApps", { count: changed })
              : t("github.webhook.saved"),
      });
    },
    onError: (error) => {
      setShownError(
        reasonCode(error) === "webhook_url_invalid"
          ? t("github.webhook.invalid")
          : refusalText(t, error, PERMISSION, role),
      );
    },
  });

  const retry = useMutation<
    RetryGitHubWebhookUpdatesResponse,
    ApiError,
    number[]
  >({
    mutationFn: async (appIds) => {
      const updates: GitHubWebhookUpdate[] = [];
      for (let at = 0; at < appIds.length; at += RETRY_BATCH) {
        const part = await unwrap(
          client.POST("/v1/github-webhook-settings/retry", {
            body: { app_ids: appIds.slice(at, at + RETRY_BATCH) },
          }),
        );
        updates.push(...part.updates);
      }
      return { updates };
    },
    onMutate: () => onOutcome(null),
    onSuccess: ({ updates }) => {
      if (settle(updates).length === 0) {
        onOutcome({ kind: "notice", text: t("github.webhook.retried") });
        // The retry button leaves with the list.
        (changeRef.current ?? inputRef.current)?.focus();
      }
    },
    onError: (error) => {
      onOutcome({
        kind: "error",
        text:
          reasonCode(error) === "webhook_url_unset"
            ? t("github.webhook.unset")
            : refusalText(t, error, PERMISSION, role),
      });
    },
  });

  const section = {
    ...sectionTarget("github-webhook"),
    titleAs: "h3",
    title: t("github.webhook.title"),
  } as const;
  if (read.isPending) {
    return (
      <SettingsSection {...section} box>
        <Skeleton width="50%" label={t("status.loading.title")} />
      </SettingsSection>
    );
  }
  if (read.isError) {
    return (
      <SettingsSection {...section} box>
        <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
      </SettingsSection>
    );
  }

  const { apps } = read.data;
  const base = eventsBaseOf(draft);
  const unchanged = base !== null && (base === "" ? null : base) === saved;
  const invalid = base === null;
  // A save that would ask GitHub to change the Apps.
  const sends = !invalid && !unchanged && base !== "";
  const shared = apps.filter((app) => app.other_workspaces > 0);
  const busy = save.isPending || retry.isPending;
  const delivered = apps.flatMap((app) =>
    app.deliveries
      ? [
          <DeliveryRow
            key={app.app_id}
            name={app.name}
            deliveries={app.deliveries}
          />,
        ]
      : [],
  );

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || unchanged) return;
    if (invalid) {
      setShownError(t("github.webhook.invalid"));
      return;
    }
    save.mutate(base === "" ? null : base);
  };

  const close = () => {
    setDraft(saved ?? "");
    setShownError(null);
    setEditing(false);
  };

  const form = (
    <form className="flex w-full flex-col gap-4" noValidate onSubmit={submit}>
      <Field>
        <FieldLabel>{t("setting.github_webhook_address.name")}</FieldLabel>
        <SettingInput
          kind="address"
          ref={inputRef}
          name="webhook_public_url"
          inputMode="url"
          autoComplete="off"
          placeholder="https://hooks.example.com"
          value={draft}
          aria-invalid={shownError !== null || undefined}
          onChange={(event) => {
            setDraft(event.target.value);
            setShownError(null);
          }}
        />
        <FieldDescription>{t("github.webhook.scope")}</FieldDescription>
        <FieldError>{shownError}</FieldError>
      </Field>
      <div className="flex min-w-0 flex-col gap-1">
        <Text variant="meta">{t("github.webhook.preview")}</Text>
        {invalid ? (
          <Text variant="sub">{t("github.webhook.invalid")}</Text>
        ) : base === "" ? (
          <Text variant="sub">{t("github.webhook.previewNone")}</Text>
        ) : (
          <Text className="wrap-anywhere font-mono">
            <AddressWords address={`${base}${WEBHOOK_PATH}`} />
          </Text>
        )}
      </div>
      {sends ? (
        <div className="flex min-w-0 flex-col gap-1">
          <FieldDescription>
            {apps.length === 0
              ? t("github.webhook.appsNone")
              : t("github.webhook.apps", { count: apps.length })}
          </FieldDescription>
          {apps.length === 0 ? null : (
            <ul className="flex list-disc flex-col gap-1 ps-5">
              {apps.map((app) => (
                <li key={app.app_id}>
                  <Text variant="sub">
                    {app.other_workspaces > 0
                      ? t("github.webhook.appShared", {
                          name: app.name,
                          count: app.other_workspaces,
                        })
                      : app.name}
                  </Text>
                </li>
              ))}
            </ul>
          )}
          {shared.length === 0 ? null : (
            <Alert variant="amber" role="note">
              <AlertDescription>
                {t("github.webhook.otherWorkspaces")}
              </AlertDescription>
            </Alert>
          )}
        </div>
      ) : null}
      <FormActions>
        {saved === null ? null : (
          <Button
            type="button"
            variant="ghost"
            className="mr-auto"
            aria-disabled={busy || undefined}
            onClick={() => {
              if (!busy) save.mutate(null);
            }}
          >
            {t("github.webhook.clear")}
          </Button>
        )}
        <Button type="button" variant="outline" onClick={close}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" aria-disabled={busy || unchanged || undefined}>
          {t("github.webhook.save")}
        </Button>
      </FormActions>
    </form>
  );

  return (
    <SettingsSection
      {...section}
      description={t("github.webhook.hint")}
      rows={
        <>
          {editing ? (
            <RowListItem>{form}</RowListItem>
          ) : (
            <SettingRow
              id="github_webhook_address"
              title={t("setting.github_webhook_address.name")}
              description={saved === null ? undefined : <Code>{saved}</Code>}
              meta={t("github.webhook.scope")}
              status={saved === null ? t("limits.none") : undefined}
              actions={
                <RowAction
                  ref={changeRef}
                  aria-label={t("limits.changeOf", {
                    name: t("setting.github_webhook_address.name"),
                  })}
                  onClick={() => setEditing(true)}
                >
                  {t("limits.change")}
                </RowAction>
              }
            />
          )}
          {delivered}
        </>
      }
    >
      {failed.length === 0 ? null : (
        <div ref={failedRef} tabIndex={-1} className="outline-none">
          <Alert variant="red" role="alert">
            <AlertTitle>{t("github.webhook.failedTitle")}</AlertTitle>
            <AlertDescription>
              <div className="flex flex-col gap-2">
                <Text variant="sub">{t("github.webhook.failedHint")}</Text>
                <ul className="flex list-disc flex-col gap-1 ps-5">
                  {failed.map((one) => (
                    <li key={one.app_id}>
                      {t("github.webhook.failedLine", {
                        name: one.name ?? String(one.app_id),
                        reason: t(WEBHOOK_REASON[one.reason_code]),
                      })}
                    </li>
                  ))}
                </ul>
                <div>
                  <Button
                    type="button"
                    variant="outline"
                    aria-disabled={busy || undefined}
                    once={true}
                    onClick={() => {
                      if (!busy) {
                        retry.mutate(failed.map((one) => one.app_id));
                      }
                    }}
                  >
                    {t("github.webhook.retry")}
                  </Button>
                </div>
              </div>
            </AlertDescription>
          </Alert>
        </div>
      )}
    </SettingsSection>
  );
}
