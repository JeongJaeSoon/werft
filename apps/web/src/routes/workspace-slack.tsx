import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  type ApiClient,
  type ApiError,
  isApiError,
  unwrap,
} from "@werft-ai/client";
import type {
  PutSlackConfigTokenResponse,
  SlackConfigTokenSummary,
  SlackPublicUrls,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  Code,
  ConfirmDialog,
  CopyButton,
  DangerZoneRow,
  DisabledReason,
  ErrorState,
  Field,
  FieldDescription,
  FieldLabel,
  FormActions,
  formatTableDateTime,
  IntegrationHeader,
  Link,
  Page,
  RefusalNote,
  RowListItem,
  SettingInput,
  SettingRow,
  SettingsSection,
  Skeleton,
  StatusText,
  Steps,
  Text,
} from "@werft-ai/ui";
import {
  type FormEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { scopedKey } from "../api/queries.ts";
import { worthAsking } from "../api/retry.ts";
import {
  permissionReason,
  refusalText,
  useHasPermission,
  useMe,
  useRole,
} from "../auth/guard.tsx";
import { AddressWords } from "../components/address-code.tsx";
import { SlackMark } from "../components/brand-marks.tsx";
import {
  ConnectionPage,
  ConnectionParts,
} from "../components/connection-page.tsx";
import { focusLeftBehind } from "../components/focus.ts";
import { LoadFailure } from "../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { reasonCode } from "../components/refusal.ts";
import { SlackOverduePurges } from "../components/slack-overdue-purges.tsx";
import { ToastProvider } from "../components/toast.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { limitsIn, SETTING_PLACES } from "../menu/setting-places.ts";
import { InstallationRows } from "./limit-row.tsx";
import { sectionTarget } from "./section-target.ts";
import {
  ChannelReadingRow,
  ChannelSearch,
} from "./workspace-channel-reading.tsx";
import type { OnOutcome } from "./workspace-settings.tsx";
import { SharedChannels } from "./workspace-shared-channels.tsx";
import {
  agentSlackApps,
  SlackApps,
  useWorkspaceSlackApps,
} from "./workspace-slack-apps.tsx";
import { SlackEventsSetting } from "./workspace-slack-events.tsx";
import {
  SlackSystemDisconnect,
  SlackSystemNotices,
  SlackSystemSection,
  systemMissing,
  useSlackSystemApp,
} from "./workspace-slack-system.tsx";

const SLACK_APPS_URL = "https://api.slack.com/apps";
const SLACK_APPS_LABEL = "api.slack.com/apps";

const FOLD = "slack-advanced";
const PLACES = SETTING_PLACES.slack;

const tokenKey = (client: ApiClient, workspaceId: string) =>
  scopedKey(client, "workspace", workspaceId, "slack-config-token");

function useConfigToken() {
  const { client } = useWerft();
  const workspaceId = useMe()?.workspace?.id ?? "";
  const canManage = useHasPermission("workspace.manage");
  return useQuery({
    queryKey: tokenKey(client, workspaceId),
    queryFn: () =>
      unwrap(
        client.GET("/v1/workspaces/{id}/slack/config-token", {
          params: { path: { id: workspaceId } },
        }),
      ),
    enabled: workspaceId !== "" && canManage,
    retry: worthAsking,
  });
}

/**
 * The workspace's Slack. Until a token works and no app exists, nothing else can
 * take effect, so only the way to start is shown. What connecting takes (the
 * token and the addresses) is in the way until it works, and folded after.
 */
function WorkspaceSlackScreen() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const justInstalled = useLocation({
    select: (location) => location.state.slackSystemInstalled === true,
  });
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  useEffect(() => {
    if (!justInstalled) return;
    setOutcome({ kind: "notice", text: t("slackSystem.installed") });
    // A reload or Back must not repeat the notice.
    void navigate({
      to: ".",
      replace: true,
      state: ({ slackSystemInstalled: _, ...rest }) => rest,
    });
  }, [justInstalled, navigate, t]);
  const role = useRole();
  const system = useSlackSystemApp();
  const canManage = useHasPermission("workspace.manage");
  const canSetEvents = useHasPermission("installation.settings.manage");
  const token = useConfigToken();
  const apps = useWorkspaceSlackApps();
  // A token that does not work yet hides what depends on it until the app
  // list says whether any app already runs. A failed read, even a refetch
  // over old data, is not an empty workspace; members can read neither.
  const unready = token.status === "success" && token.data.state !== "active";
  const deciding = unready && apps.status === "pending";
  const tokenOnly =
    unready && apps.status === "success" && apps.data.items.length === 0;
  const start = tokenOnly && token.data?.state === "unset";
  const ready = !tokenOnly && !deciding;
  const connected = token.data?.state === "active";
  const appToken = useAppToken({ start, deciding, onOutcome: setOutcome });
  // Its place follows from the token's state, so it waits for it.
  const setup =
    canManage && !token.isPending ? (
      <>
        {appToken.section}
        {token.data && !start ? (
          <SlackAddresses urls={token.data.urls} onOutcome={setOutcome} />
        ) : null}
        {canSetEvents ? (
          <SlackEventsSetting
            onOutcome={setOutcome}
            onSaved={appToken.refresh}
          />
        ) : null}
      </>
    ) : null;
  return (
    <ConnectionPage
      status={
        <>
          <IntegrationHeader
            icon={SlackMark}
            title="Slack"
            status={
              connected ? (
                <StatusText status="done">
                  {t("slackSystem.connected")}
                </StatusText>
              ) : undefined
            }
            summary={
              !canManage
                ? permissionReason(t, "workspace.manage", role)
                : start
                  ? t("workspace.slackNone")
                  : apps.isSuccess
                    ? t("workspace.slackCount", {
                        count: agentSlackApps(apps.data.items).length,
                      })
                    : // The line is kept for the count still being read.
                      apps.isPending
                      ? "\u00a0"
                      : undefined
            }
          />
          <OutcomeLine outcome={outcome} />
          <SlackOverduePurges />
        </>
      }
      target={
        ready && {
          id: "slack-channels",
          body: (
            <ConnectionParts>
              <SettingsSection
                {...sectionTarget("slack-reading")}
                titleAs="h3"
                title={t("workspace.channelReading")}
                description={t("workspace.channelReadingHint")}
                rows={
                  <ChannelReadingRow
                    name="channel_history_days"
                    onOutcome={setOutcome}
                  />
                }
              />
              <SharedChannels onOutcome={setOutcome} />
            </ConnectionParts>
          ),
        }
      }
      features={
        ready && {
          id: "slack-features",
          body: (
            <ConnectionParts>
              <ChannelSearch onOutcome={setOutcome} />
              {system.data ? <SlackSystemNotices /> : null}
            </ConnectionParts>
          ),
        }
      }
      app={
        canManage && {
          id: "slack-app",
          body: (
            <ConnectionParts>
              {connected ? null : setup}
              {ready ? <SlackApps /> : null}
              {ready && !systemMissing(system.error) ? (
                <SlackSystemSection
                  app={system}
                  issuerTeam={token.data?.issuer?.team_id ?? null}
                />
              ) : null}
            </ConnectionParts>
          ),
        }
      }
      advanced={
        ready && {
          id: FOLD,
          parts: [
            t("workspace.channelReading"),
            ...(connected
              ? [
                  t("workspace.tokenSection"),
                  t("workspace.addressesTitle"),
                  ...(canSetEvents ? [t("workspace.eventsTitle")] : []),
                ]
              : []),
            ...(canSetEvents ? [t("limits.group.checks")] : []),
          ],
          ids: [
            "slack-token",
            "slack-addresses",
            ...PLACES.flatMap(({ advanced = [] }) =>
              advanced.flatMap(({ id, rows }) => [id, ...rows]),
            ),
          ],
          body: (
            <>
              <SettingsSection
                {...sectionTarget("slack-reading-posts")}
                titleAs="h3"
                title={t("workspace.channelReading")}
                rows={
                  <ChannelReadingRow
                    name="channel_history_posts"
                    onOutcome={setOutcome}
                  />
                }
              />
              {connected ? setup : null}
              {canSetEvents ? (
                <SettingsSection
                  {...sectionTarget("slack-checks")}
                  titleAs="h3"
                  title={t("limits.group.checks")}
                  rows={
                    <InstallationRows ids={limitsIn("slack", "slack-checks")} />
                  }
                />
              ) : null}
            </>
          ),
        }
      }
      danger={
        canManage &&
        (token.data?.configured || system.data?.state === "connected") && {
          id: "slack-danger",
          body: (
            <>
              {system.data?.state === "connected" ? (
                <SlackSystemDisconnect onOutcome={setOutcome} />
              ) : null}
              {token.data?.configured ? appToken.removal : null}
            </>
          ),
        }
      }
    />
  );
}

export function WorkspaceSlackRoute() {
  const { t } = useI18n();
  return (
    <Page title={t("menu.slack")}>
      <ToastProvider dismissLabel={t("common.dismiss")}>
        <WorkspaceSlackScreen />
      </ToastProvider>
    </Page>
  );
}

/**
 * Back to the button that opened the form, else the token's heading once that
 * button is not on the page any more.
 */
const focusFirst = (...refs: RefObject<HTMLElement | null>[]) =>
  refs
    .map((ref) => ref.current)
    .find((element) => element?.isConnected)
    ?.focus();

/**
 * The token that makes the apps, and the row that deletes it. It only reads as
 * a state and who saved it when; the value never comes back. Replacing it is
 * the same PUT as setting it the first time.
 */
function useAppToken({
  start,
  deciding,
  onOutcome,
}: {
  /** No token and no app yet: only the way to start. */
  readonly start: boolean;
  /** Whether `start` applies is not known yet. */
  readonly deciding: boolean;
  readonly onOutcome: OnOutcome;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const workspaceId = useMe()?.workspace?.id ?? "";
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  // The button that registers or replaces the token, while no form is open.
  const actionRef = useRef<HTMLButtonElement>(null);
  const tokenHeadingRef = useRef<HTMLHeadingElement>(null);
  const wasEditing = useRef(false);
  // Saving or deleting can swap the button that held the focus for another.
  const focusOnState = useRef<"save" | "delete" | null>(null);
  const token = useConfigToken();
  const summary = token.data;
  // The form replaces the button that opened it; focus returns to that
  // button when the form closes, unless the user already moved on.
  useEffect(() => {
    if (
      !editing &&
      wasEditing.current &&
      focusOnState.current === null &&
      document.activeElement === document.body
    )
      focusFirst(actionRef, tokenHeadingRef);
    wasEditing.current = editing;
  }, [editing]);
  useEffect(() => {
    const after = focusOnState.current;
    if (summary?.state && after) {
      focusOnState.current = null;
      // Only when the focus went with what was swapped out (or sits in the
      // closing delete dialog), not when the user moved elsewhere.
      if (focusLeftBehind(after === "delete")) {
        // A token that works is folded away, so the fold opens on it.
        if (after === "save") document.getElementById(FOLD)?.focus();
        else focusFirst(actionRef, tokenHeadingRef);
      }
    }
  }, [summary?.state]);

  const refresh = () => {
    // Which apps the token can manage changes with it.
    void queryClient.invalidateQueries({
      queryKey: scopedKey(client, "workspace", workspaceId, "slack-apps"),
    });
    return queryClient.invalidateQueries({
      queryKey: tokenKey(client, workspaceId),
    });
  };
  const refusal = (error: ApiError) =>
    isApiError(error, "CONFIG_TOKEN_INVALID")
      ? t("workspace.tokenRejected")
      : storeOff(error)
        ? t("workspace.tokenStoreUnavailable")
        : refusalText(t, error, "workspace.manage", role);

  const save = useMutation<PutSlackConfigTokenResponse, ApiError, string>({
    // The variables hold the token; keep it nowhere once the attempt ends.
    gcTime: 0,
    mutationFn: (value) =>
      unwrap(
        client.PUT("/v1/workspaces/{id}/slack/config-token", {
          params: { path: { id: workspaceId } },
          body: { value },
        }),
      ),
    onMutate: () => {
      onOutcome(null);
      setFormError(null);
    },
    onSuccess: async (stored) => {
      if (summary?.state !== "active") focusOnState.current = "save";
      // The answer is the new summary; show it before the re-read lands.
      const { receipt_id: _receipt, warnings: _warnings, ...next } = stored;
      queryClient.setQueryData<SlackConfigTokenSummary>(
        tokenKey(client, workspaceId),
        next,
      );
      setEditing(false);
      // The PUT itself is Slack's check: say who Slack says issued it.
      const verified = stored.issuer
        ? t("workspace.tokenVerified", {
            team: stored.issuer.team_id,
            user: stored.issuer.user_id,
          })
        : t("workspace.tokenStored");
      onOutcome({
        kind: "notice",
        text:
          // Of another Slack workspace: the apps below say what that means.
          stored.warnings.length > 0 &&
          (!summary?.issuer ||
            summary.issuer.team_id === stored.issuer?.team_id)
            ? `${verified} ${t("workspace.tokenIssuerChanged")}`
            : verified,
      });
      // Not awaited: the reset that drops the value waits for this callback.
      void refresh();
    },
    onError: (error) => {
      setFormError(refusal(error));
      // A lost answer may still have spent the pasted token; read the state.
      void refresh();
    },
  });
  const remove = useMutation<unknown, ApiError>({
    mutationFn: () =>
      unwrap(
        client.DELETE("/v1/workspaces/{id}/slack/config-token", {
          params: { path: { id: workspaceId } },
        }),
      ),
    onMutate: () => onOutcome(null),
    onSuccess: async () => {
      setDeleting(false);
      focusOnState.current = "delete";
      onOutcome({ kind: "notice", text: t("workspace.tokenDeleted") });
      await refresh();
    },
    onError: async (error) => {
      setDeleting(false);
      // Another tab or person deleted it first: the token is gone either way.
      if (isApiError(error, "NOT_FOUND")) {
        const again = await token.refetch();
        if (again.data?.state === "unset") {
          focusOnState.current = "delete";
          onOutcome({ kind: "notice", text: t("workspace.tokenDeleted") });
          return;
        }
      }
      onOutcome({ kind: "error", text: refusal(error) });
    },
  });

  const close = () => {
    setFormError(null);
    setEditing(false);
  };
  const form = editing ? (
    <TokenForm
      pending={save.isPending}
      error={formError}
      onCancel={close}
      onSubmit={(value) => {
        if (!save.isPending) {
          // Detach the observer so gcTime 0 drops the attempt and its value.
          save.mutate(value, { onSettled: () => save.reset() });
        }
      }}
    />
  ) : null;

  const section = start ? (
    // No list yet: the call to action lives in the section's empty box.
    <SettingsSection
      {...sectionTarget("slack-token")}
      titleAs="h3"
      titleRef={tokenHeadingRef}
      title={t("workspace.tokenSection")}
      box
    >
      <div className="flex flex-col items-start gap-3">
        <Text weight="medium">{t("workspace.slackEmpty")}</Text>
        <Text variant="sub">{t("workspace.slackEmptyHint")}</Text>
        {form ?? (
          <Button
            ref={actionRef}
            type="button"
            onClick={() => setEditing(true)}
          >
            {t("workspace.tokenAdd")}
          </Button>
        )}
      </div>
    </SettingsSection>
  ) : (
    <SettingsSection
      {...sectionTarget("slack-token")}
      titleAs="h3"
      titleRef={tokenHeadingRef}
      title={t("workspace.tokenSection")}
      rows={
        token.isPending || deciding ? (
          <RowListItem>
            <Skeleton width="50%" label={t("status.loading.title")} />
          </RowListItem>
        ) : token.isError ? (
          // A token read before the failure can still be deleted, from the danger zone.
          <RowListItem>
            {storeOff(token.error) ? (
              <ErrorState
                title={t("status.loadFailed")}
                message={t("workspace.tokenStoreUnavailable")}
              />
            ) : (
              <LoadFailure
                error={token.error}
                onRetry={() => void token.refetch()}
              />
            )}
          </RowListItem>
        ) : (
          <TokenRow
            summary={summary}
            editing={editing}
            actionRef={actionRef}
            onEdit={() => setEditing(true)}
            form={form}
            locale={locale}
          />
        )
      }
    />
  );
  const removal = (
    <>
      <DangerZoneRow
        title={t("workspace.tokenDelete")}
        description={t("workspace.tokenDeleteHint")}
        actionLabel={t("workspace.delete")}
        disabled={remove.isPending}
        onAction={() => setDeleting(true)}
      />
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={t("workspace.tokenDeleteTitle")}
        consequence={t("workspace.tokenDeleteHint")}
        target={summary?.last4 ? `••••${summary.last4}` : undefined}
        confirmLabel={t("workspace.delete")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        busy={remove.isPending}
        onConfirm={() => {
          if (!remove.isPending) remove.mutate();
        }}
      />
    </>
  );
  return { section, removal, refresh };
}

function SlackAddresses({
  urls,
  onOutcome,
}: {
  readonly urls: SlackPublicUrls;
  readonly onOutcome: OnOutcome;
}) {
  const { t } = useI18n();
  return (
    <SettingsSection
      {...sectionTarget("slack-addresses")}
      titleAs="h3"
      title={t("workspace.addressesTitle")}
      description={t("workspace.addressesHint")}
      rows={
        <>
          <AddressRow
            label={t("workspace.addressRedirect")}
            value={urls.redirect_url}
            unset={t("workspace.addressNoConsole")}
            hint={t("workspace.addressRedirectHint")}
            onOutcome={onOutcome}
          />
          <AddressRow
            label={t("workspace.addressEvents")}
            value={urls.events_url_template}
            unset={t(
              urls.redirect_url === null
                ? "workspace.addressNoConsole"
                : "workspace.addressNoHttps",
            )}
            hint={t("workspace.addressEventsHint")}
            onOutcome={onOutcome}
          />
        </>
      }
    />
  );
}

function AddressRow({
  label,
  value,
  unset,
  hint,
  onOutcome,
}: {
  readonly label: string;
  readonly value: string | null;
  readonly unset: string;
  readonly hint: string;
  readonly onOutcome: OnOutcome;
}) {
  const { t } = useI18n();
  const addressRef = useRef<HTMLElement>(null);
  if (value === null) return <SettingRow title={label} description={unset} />;
  return (
    <SettingRow
      title={label}
      description={
        <Code
          ref={addressRef}
          tabIndex={-1}
          className="outline-none"
          // Where the browser refuses the clipboard, the address is left
          // selected for the reader to copy.
          onFocus={(event) =>
            getSelection()?.selectAllChildren(event.currentTarget)
          }
        >
          <AddressWords address={value} />
        </Code>
      }
      meta={hint}
      actions={
        <CopyButton
          value={value}
          variant="outline"
          size="sm"
          label={t("workspace.addressCopy")}
          description={label}
          fallbackField={addressRef}
          onResult={(worked) =>
            onOutcome(
              worked
                ? { kind: "notice", text: t("workspace.addressCopied") }
                : { kind: "error", text: t("workspace.addressCopyFailed") },
            )
          }
        />
      }
    />
  );
}

/**
 * The token as one row of the card, like a GitHub App's: its details, the
 * state on the right, then the button that registers or replaces it.
 * Deleting it lives in the page's danger zone.
 */
function TokenRow({
  summary,
  editing,
  actionRef,
  onEdit,
  form,
  locale,
}: {
  readonly summary: SlackConfigTokenSummary | undefined;
  readonly editing: boolean;
  readonly actionRef: RefObject<HTMLButtonElement | null>;
  readonly onEdit: () => void;
  readonly form: ReactNode;
  readonly locale: ReturnType<typeof useI18n>["locale"];
}) {
  const { t } = useI18n();
  const line = tokenLine(summary, t, locale);
  return (
    <RowListItem className="flex-col flex-nowrap items-stretch gap-2">
      {/* A phone puts the state and the button under the words. */}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div className="flex min-w-0 flex-1 flex-col max-sm:basis-full">
          <Text as="span" weight="medium" truncate>
            {t("workspace.token")}
          </Text>
          {line ? <Text variant="meta">{line}</Text> : null}
        </div>
        <TokenState summary={summary} />
        {editing ? null : (
          <Button
            ref={actionRef}
            type="button"
            size="sm"
            variant={summary?.state === "active" ? "outline" : "default"}
            onClick={onEdit}
          >
            {t(
              summary?.state === "active"
                ? "workspace.tokenReplace"
                : summary?.state === "needs_reentry"
                  ? "workspace.tokenReenter"
                  : "workspace.tokenAdd",
            )}
          </Button>
        )}
      </div>
      {summary?.state === "needs_reentry" ? (
        <Text className="text-(color:--werft-tone-danger-fg)">
          {t("workspace.tokenNeedsReentryHint")}
        </Text>
      ) : null}
      {form}
    </RowListItem>
  );
}

/** Where to find the value in Slack, then the field that takes it. */
function TokenForm({
  pending,
  error,
  onCancel,
  onSubmit,
}: {
  readonly pending: boolean;
  readonly error: string | null;
  readonly onCancel: () => void;
  readonly onSubmit: (value: string) => void;
}) {
  const { t } = useI18n();
  const [missing, setMissing] = useState(true);
  const refusedId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  // Mounted by the button that opened it; the field is where the user goes.
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // A second paste while the first is out stays in the field.
    if (pending) return;
    const input = event.currentTarget.elements.namedItem("token");
    const value = input instanceof HTMLInputElement ? input.value.trim() : "";
    if (!value) {
      setMissing(true);
      if (input instanceof HTMLInputElement) input.focus();
      return;
    }
    setMissing(true);
    // Slack spends the pasted token on the first try, so it is no use in
    // the field afterwards; keep the secret out of the DOM either way.
    if (input instanceof HTMLInputElement) input.value = "";
    onSubmit(value);
  };
  // Only the address is the link; `{url}` marks where it sits in each language.
  const [openBefore, openAfter] = t("workspace.tokenStepOpen").split("{url}");

  return (
    <form className="flex w-full flex-col gap-4" noValidate onSubmit={submit}>
      <Steps
        items={[
          {
            id: "open",
            title: (
              <>
                {openBefore}
                <Link
                  href={SLACK_APPS_URL}
                  target="_blank"
                  newTabLabel={t("slack.newTab")}
                >
                  {SLACK_APPS_LABEL}
                </Link>
                {openAfter}
              </>
            ),
          },
          { id: "generate", title: t("workspace.tokenStepGenerate") },
          { id: "paste", title: t("workspace.tokenStepPaste") },
        ]}
      />
      <Field>
        <FieldLabel>{t("workspace.tokenNew")}</FieldLabel>
        <SettingInput
          kind="secret"
          ref={inputRef}
          name="token"
          autoComplete="off"
          aria-invalid={(error !== null && missing) || undefined}
          aria-describedby={error !== null ? refusedId : undefined}
          onChange={(event) => setMissing(event.target.value.trim() === "")}
        />
        <FieldDescription>{t("workspace.tokenNewHint")}</FieldDescription>
      </Field>
      <RefusalNote id={refusedId}>{error}</RefusalNote>
      <FormActions>
        <Button type="button" variant="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <DisabledReason
          mode="control"
          reason={missing && !pending ? t("workspace.tokenMissing") : undefined}
        >
          <Button type="submit" busy={pending && t("settings.saving")}>
            {t("workspace.tokenSubmit")}
          </Button>
        </DisabledReason>
      </FormActions>
    </form>
  );
}

function TokenState({
  summary,
}: {
  readonly summary: SlackConfigTokenSummary | undefined;
}) {
  const { t } = useI18n();
  if (summary?.state === "active") {
    return <StatusText status="done">{t("workspace.tokenActive")}</StatusText>;
  }
  if (summary?.state === "needs_reentry") {
    return (
      <StatusText status="failed">
        {t("workspace.tokenNeedsReentry")}
      </StatusText>
    );
  }
  return <StatusText status="idle">{t("workspace.tokenUnset")}</StatusText>;
}

function tokenLine(
  summary: SlackConfigTokenSummary | undefined,
  t: ReturnType<typeof useI18n>["t"],
  locale: ReturnType<typeof useI18n>["locale"],
): string | undefined {
  if (summary?.state === "unset") return t("workspace.tokenUnsetHint");
  if (!summary?.updated_at) return undefined;
  const at = formatTableDateTime(summary.updated_at, locale, {
    now: Date.now(),
  });
  // updated_at moves on every successful exchange with Slack, registering or
  // the automatic refresh; updated_by stays the last person who registered.
  return [
    summary.last4 ? `••••${summary.last4}` : null,
    summary.issuer
      ? t("workspace.tokenTeam", { id: summary.issuer.team_id })
      : null,
    summary.issuer
      ? t("workspace.tokenIssuer", { id: summary.issuer.user_id })
      : null,
    t("workspace.tokenCheckedAt", { at }),
    summary.updated_by
      ? t("workspace.tokenRegisteredBy", {
          by: summary.updated_by.display_name,
        })
      : null,
  ]
    .filter((part) => part !== null)
    .join(" · ");
}

/** `details.reason_code` of an error, when the server named one. */
export const reasonCodeOf = (error: unknown): string | undefined => {
  if (!isApiError(error)) return undefined;
  const code = reasonCode(error);
  return typeof code === "string" ? code : undefined;
};

// The API names this reason when it runs without its secret key; a retry
// cannot help, an owner has to configure the store. Other
// non-retryable BACKEND_UNAVAILABLE answers (Slack refusing a call, an unset
// address) are not this.
export const storeOff = (error: unknown) =>
  isApiError(error, "BACKEND_UNAVAILABLE") &&
  reasonCodeOf(error) === "secret_store_off";
