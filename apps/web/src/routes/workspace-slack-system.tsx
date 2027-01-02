import {
  type UseQueryResult,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  type ApiClient,
  type ApiError,
  isApiError,
  unwrap,
} from "@werft-ai/client";
import type { SlackSystemApp } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  ConfirmDialog,
  DangerZoneRow,
  FOLD_HEAD,
  formatTableDateTime,
  linkVariants,
  RowAction,
  RowListItem,
  SettingRow,
  SettingsSection,
  Skeleton,
  StatusText,
  StepActions,
  type StepsItem,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFacts,
  TableHead,
  TableHeader,
  TableRow,
  Text,
} from "@werft-ai/ui";
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { worthAsking } from "../api/retry.ts";
import { useHasPermission, useMe } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import {
  type Outcome,
  OutcomeLine,
  ResultLine,
} from "../components/outcome.tsx";
import { SlackAppCheck } from "../components/slack-app-check.tsx";
import { type MessageKey, type Translate, useI18n } from "../i18n/i18n.tsx";
import { useAppServices } from "../services.tsx";
import {
  refusedTeams,
  slackFailure,
  teamsOf,
} from "./agent-detail/slack/shared.ts";
import { sectionTarget } from "./section-target.ts";
import type { OnOutcome } from "./workspace-settings.tsx";
import { reasonCodeOf } from "./workspace-slack.tsx";
import { useWorkspaceSlackApps } from "./workspace-slack-apps.tsx";

/** How often a notice on its way is asked after. */
const SENDING_POLL_MS = 3_000;

const systemKey = (client: ApiClient, workspaceId: string) =>
  scopedKey(client, "workspace", workspaceId, "slack-system-app");

/** The workspace's own Slack app; only owners may read it. */
export function useSlackSystemApp(): UseQueryResult<SlackSystemApp, unknown> {
  const { client } = useWerft();
  const workspaceId = useMe()?.workspace?.id ?? "";
  const canManage = useHasPermission("workspace.manage");
  return useQuery({
    queryKey: systemKey(client, workspaceId),
    queryFn: () =>
      unwrap(
        client.GET("/v1/workspaces/{id}/slack/system-app", {
          params: { path: { id: workspaceId } },
        }),
      ) as Promise<SlackSystemApp>,
    enabled: workspaceId !== "" && canManage,
    retry: worthAsking,
    refetchInterval: (query) =>
      query.state.data?.last_notice?.status === "sending"
        ? SENDING_POLL_MS
        : false,
  });
}

function useWorkspace() {
  const { client } = useWerft();
  const cache = useQueryClient();
  const id = useMe()?.workspace?.id ?? "";
  return {
    client,
    id,
    /** Making the app also adds it to the list of apps the console made. */
    refresh: () =>
      cache.invalidateQueries({ queryKey: scopedKey(client, "workspace", id) }),
  };
}

const ERROR_KEY: Readonly<Record<string, MessageKey>> = {
  CONFIG_TOKEN_INVALID: "slackSystem.error.config",
  SLACK_APP_CREATING: "slackSystem.error.creating",
  SLACK_INSTALL_DENIED: "slackSystem.error.denied",
  SLACK_INSTALL_STATE_INVALID: "slackSystem.error.expired",
  SLACK_INSTALL_REJECTED: "slackSystem.error.rejected",
  SLACK_INSTALL_CONFLICT: "slackSystem.error.rejected",
};
const REASON_KEY: Readonly<Record<string, MessageKey>> = {
  config_token: "slackSystem.error.config",
  no_console: "slack.error.consoleOrigin",
  store_off: "workspace.tokenStoreUnavailable",
  slack_no_answer: "slackSystem.error.noAnswer",
  not_connected: "slackSystem.error.gone",
  not_linked: "slackSystem.test.unlinked",
};

/** An older API does not say what the app is called. */
const appNameOf = (app: SlackSystemApp | undefined, t: Translate) =>
  app?.app_name ?? t("slackSystem.title");

type NameError = NonNullable<
  NonNullable<SlackSystemApp["manifest_sync"]>["error"]
>;
const NAME_KEPT_KEY: Readonly<Record<NameError, MessageKey>> = {
  config_token_inactive: "slackSystem.nameKept.token",
  events_url_unset: "slackSystem.nameKept.refused",
  slack_refused: "slackSystem.nameKept.refused",
  no_answer: "slackSystem.nameKept.noAnswer",
};

type LastNotice = NonNullable<SlackSystemApp["last_notice"]>;
const LAST_KEY: Readonly<Record<LastNotice["status"], MessageKey>> = {
  sending: "slackSystem.last.sending",
  sent: "slackSystem.last.sent",
  failed: "slackSystem.last.failed",
  uncertain: "slackSystem.last.uncertain",
};

/** Why the system app could not be made, installed or used, in its words. */
export function slackSystemFailure(error: unknown, t: Translate): string {
  const teams = refusedTeams(error);
  if (teams) return t("slackSystem.teamChanged", teams);
  const reason = reasonCodeOf(error);
  const key =
    (isApiError(error) ? ERROR_KEY[error.code] : undefined) ??
    (reason === undefined ? undefined : REASON_KEY[reason]);
  return key ? t(key) : slackFailure(error, t);
}

const uncertainCreation = (error: ApiError) =>
  error.code === "SLACK_APP_CREATING" &&
  (error.details as { uncertain?: unknown } | null)?.uncertain === true;

/**
 * The workspace's own Slack app: its state, whom it can reach and a test to
 * oneself.
 */
export function SlackSystemSection({
  app,
  issuerTeam,
}: {
  readonly app: UseQueryResult<SlackSystemApp, unknown>;
  /** The team of the token that makes the app, while it has no install. */
  readonly issuerTeam: string | null;
}) {
  const { t } = useI18n();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [tested, setTested] = useState<Outcome | null>(null);
  const apps = useWorkspaceSlackApps();
  const made = apps.data?.items.find(
    ({ slack_app }) => slack_app.kind === "link",
  )?.slack_app;
  const cutShort = app.data?.state !== "connected" && !!made?.uncertain;
  const change = made?.token_team_changed;
  return (
    <SettingsSection
      {...sectionTarget("slack-system")}
      titleAs="h3"
      title={t("slackSystem.title")}
      description={t("slackSystem.hint")}
      rows={
        app.data ? (
          <>
            {cutShort ? null : (
              <Standing app={app.data} issuerTeam={issuerTeam} />
            )}
            {change ? (
              <SettingRow
                title={t("slack.teamChanged.title")}
                description={t("slackSystem.teamChanged", teamsOf(change))}
              />
            ) : (
              // Without a token of its own Slack workspace it keeps its name.
              <NameKeptRow app={app.data} />
            )}
            {app.data.state === "connected" ? (
              <ConnectedRows app={app.data} onTested={setTested} />
            ) : cutShort ? (
              <CutShortRow app={app.data} onOutcome={setOutcome} />
            ) : (
              <InstallRow app={app.data} onOutcome={setOutcome} />
            )}
          </>
        ) : (
          <RowListItem>
            {app.isError ? (
              <LoadFailure
                error={app.error}
                onRetry={() => void app.refetch()}
              />
            ) : (
              <Skeleton width="50%" label={t("status.loading.title")} />
            )}
          </RowListItem>
        )
      }
      result={<ResultLine outcome={tested} />}
    >
      <OutcomeLine outcome={outcome} live />
    </SettingsSection>
  );
}

/** The card's first row: the app by its name in Slack, and how it stands. */
function Standing({
  app,
  issuerTeam,
}: {
  readonly app: SlackSystemApp;
  readonly issuerTeam: string | null;
}) {
  const { t } = useI18n();
  const { install, state } = app;
  const team = install ? (install.team_name ?? install.team_id) : issuerTeam;
  const standing =
    state === "connected" ? (
      <StatusText status="done">{t("slackSystem.connected")}</StatusText>
    ) : state === "disconnected" ? (
      <StatusText status="failed">{t("slackSystem.broken")}</StatusText>
    ) : (
      <StatusText status="idle">{t("slackSystem.notInstalled")}</StatusText>
    );
  return (
    // A list's row among setting rows: as high as they are, and two lines on a
    // phone.
    <RowListItem className="min-h-(--werft-setting-row-height)! flex-nowrap py-(--werft-setting-row-padding-y)! max-md:min-h-(--werft-phone-row-two)!">
      <img
        src="/werft-face-180.png"
        alt=""
        className="size-(--werft-size-tile-two-line) shrink-0 rounded-control max-md:size-8"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-(--werft-row-line-gap)">
        <Text as="span" weight="medium" className="truncate">
          {appNameOf(app, t)}
        </Text>
        <Text as="span" variant="meta" className="truncate">
          {team === null
            ? t("slackSystem.nameRule")
            : t("slackSystem.team", { team })}
        </Text>
      </div>
      {standing}
    </RowListItem>
  );
}

/** The app may still go by an earlier name; its notices go on either way. */
function NameKeptRow({ app }: { readonly app: SlackSystemApp }) {
  const { t } = useI18n();
  const error = app.manifest_sync?.error;
  if (!error) return null;
  return (
    <SettingRow
      title={t("slackSystem.nameKept.title")}
      description={t(NAME_KEPT_KEY[error])}
    />
  );
}

/** Makes the app where there is none, then goes to Slack's approval screen. */
export function useInstallStart(onOutcome: OnOutcome) {
  const { t } = useI18n();
  const { leave } = useAppServices();
  const { client, id, refresh } = useWorkspace();
  return useMutation<{ authorize_url: string }, ApiError, boolean>({
    mutationFn: (replaceUncertain) =>
      unwrap(
        client.POST("/v1/workspaces/{id}/slack/system-app/install", {
          params: { path: { id } },
          body: { replace_uncertain: replaceUncertain },
        }),
      ),
    onMutate: () => onOutcome(null),
    onSuccess: ({ authorize_url }) => leave(authorize_url),
    onError: (error) => {
      // Read again, the list of apps says so and what to do about it.
      if (!uncertainCreation(error)) {
        onOutcome({ kind: "error", text: slackSystemFailure(error, t) });
      }
      void refresh();
    },
  });
}

/** Installing it as the last step of a workspace's first Slack setup. */
export function slackSystemStep(
  t: Translate,
  start: ReturnType<typeof useInstallStart>,
  now: boolean,
): StepsItem {
  return {
    id: "notify",
    title: t("slack.steps.notify"),
    state: now ? "now" : "todo",
    description: now ? t("slack.steps.notifyBody") : undefined,
    body: now ? (
      <StepActions>
        <Button
          type="button"
          disabled={start.isPending}
          busy={start.isPending && t("slackSystem.install.starting")}
          aria-label={
            start.isPending ? undefined : t("slackSystem.install.action")
          }
          onClick={() => start.mutate(false)}
        >
          {t("steps.install")}
        </Button>
      </StepActions>
    ) : undefined,
  };
}

/** Nobody knows whether Slack made the app: a person looks, then goes on. */
function CutShortRow({
  app,
  onOutcome,
}: {
  readonly app: SlackSystemApp;
  readonly onOutcome: OnOutcome;
}) {
  const { t } = useI18n();
  const name = appNameOf(app, t);
  const start = useInstallStart(onOutcome);
  const ready = app.config_token === "active";
  return (
    <RowListItem>
      <SlackAppCheck
        name={name}
        action={
          <Button
            type="button"
            disabled={start.isPending || !ready}
            busy={start.isPending && t("slackSystem.install.starting")}
            onClick={() => start.mutate(true)}
          >
            {t("slack.appCheck.recreate")}
          </Button>
        }
      >
        {t("slack.appCheck.cutShort", { name })}
        {ready ? null : ` ${t("slackSystem.install.noToken")}`}
      </SlackAppCheck>
    </RowListItem>
  );
}

/** Before the install, and after Slack dropped it: one row, one button. */
function InstallRow({
  app,
  onOutcome,
}: {
  readonly app: SlackSystemApp;
  readonly onOutcome: OnOutcome;
}) {
  const { t, locale } = useI18n();
  const start = useInstallStart(onOutcome);
  const broken = app.state === "disconnected";
  const at = app.install?.disconnected_at;
  return (
    <SettingRow
      title={t(
        broken ? "slackSystem.broken.title" : "slackSystem.install.title",
      )}
      description={
        broken && at
          ? t("slackSystem.broken.hint", {
              at: formatTableDateTime(at, locale),
            })
          : t("slackSystem.install.hint")
      }
      meta={
        app.config_token === "active"
          ? undefined
          : t("slackSystem.install.noToken")
      }
      actions={
        <Button
          type="button"
          size="sm"
          disabled={start.isPending || app.config_token !== "active"}
          busy={start.isPending && t("slackSystem.install.starting")}
          onClick={() => start.mutate(false)}
        >
          {t(
            broken ? "slackSystem.broken.action" : "slackSystem.install.action",
          )}
        </Button>
      }
    />
  );
}

function ConnectedRows({
  app,
  onTested,
}: {
  readonly app: SlackSystemApp;
  readonly onTested: OnOutcome;
}) {
  const { t, locale } = useI18n();
  const { client, id, refresh } = useWorkspace();
  const { install, last_notice: last } = app;
  const at = install ? formatTableDateTime(install.installed_at, locale) : "";
  const test = useMutation<unknown, ApiError>({
    mutationFn: () =>
      unwrap(
        client.POST("/v1/workspaces/{id}/slack/system-app/test-notice", {
          params: { path: { id } },
        }),
      ),
    onMutate: () =>
      onTested({ kind: "notice", text: t("slackSystem.test.queued") }),
    onSuccess: refresh,
    onError: (error) => {
      onTested({ kind: "error", text: slackSystemFailure(error, t) });
      void refresh();
    },
  });
  return (
    <>
      <SettingRow
        title={t("slackSystem.reach")}
        description={t("slackSystem.reach.hint")}
        meta={
          !install
            ? undefined
            : install.installed_by === null
              ? t("slackSystem.installedAt", { at })
              : t("slackSystem.installedBy", { who: install.installed_by, at })
        }
        status={
          app.recipients
            ? t("slackSystem.reach.value", { ...app.recipients })
            : undefined
        }
      />
      <SettingRow
        title={t("slackSystem.last")}
        describesValue
        description={
          last
            ? `${formatTableDateTime(last.at, locale, { now: Date.now() })} · ${t(LAST_KEY[last.status])}`
            : t("slackSystem.last.none")
        }
        meta={
          app.reaches_you ? undefined : (
            <>
              {t("slackSystem.test.unlinked")}{" "}
              <Link
                to="/account"
                hash="linked-accounts"
                className={linkVariants({ underline: "always" })}
              >
                {t("slackSystem.test.link")}
              </Link>
            </>
          )
        }
        actions={
          <RowAction
            disabled={!app.reaches_you || test.isPending}
            onClick={() => test.mutate()}
          >
            {t("slackSystem.test")}
          </RowAction>
        }
      />
    </>
  );
}

/** Each notice it sends, whom to, and where the console says the same. */
const NOTICES = [
  {
    what: "slackSystem.notices.key",
    who: "slackSystem.notices.key.who",
    where: "slackSystem.notices.key.where",
  },
  {
    what: "slackSystem.notices.received",
    who: "slackSystem.notices.received.who",
    where: "slackSystem.notices.received.where",
  },
  {
    what: "slackSystem.notices.given",
    who: "slackSystem.notices.given.who",
    where: "slackSystem.notices.given.where",
  },
  {
    what: "slackSystem.notices.ended",
    who: "slackSystem.notices.ended.who",
    where: "slackSystem.notices.ended.where",
  },
  {
    what: "slackSystem.notices.hiddenYours",
    who: "slackSystem.notices.hiddenYours.who",
    where: "slackSystem.notices.hiddenYours.where",
  },
  {
    what: "slackSystem.notices.deletion",
    who: "slackSystem.notices.deletion.who",
    where: "slackSystem.notices.deletion.where",
  },
  {
    what: "slackSystem.notices.deletionCancelled",
    who: "slackSystem.notices.deletionCancelled.who",
    where: "slackSystem.notices.deletionCancelled.where",
  },
  {
    what: "slackSystem.notices.approve",
    who: "slackSystem.notices.approve.who",
    where: "slackSystem.notices.approve.where",
  },
] as const satisfies readonly Record<"what" | "who" | "where", MessageKey>[];

/** One row that opens on the list of them. */
export function SlackSystemNotices() {
  const { t } = useI18n();
  return (
    <details
      {...sectionTarget("slack-system-notices")}
      className="group/notices scroll-mt-4 border-t outline-none"
    >
      <summary
        data-slot="fold-head"
        className={`${FOLD_HEAD} list-none [&::-webkit-details-marker]:hidden`}
      >
        <Text as="span" weight="medium">
          {t("slackSystem.notices")}
        </Text>
        <span className="flex items-center gap-2 text-description text-muted-foreground">
          {t("slackSystem.notices.show", { count: NOTICES.length })}
          <ChevronDown
            strokeWidth={1.5}
            aria-hidden="true"
            className="size-4 transition-transform group-open/notices:rotate-180 motion-reduce:transition-none"
          />
        </span>
      </summary>
      <div className="border-t">
        <TableContainer label={t("slackSystem.notices")} framed={false}>
          <Table stackOnPhone aria-label={t("slackSystem.notices")}>
            <TableHeader>
              <TableRow>
                <TableHead scope="col" ratio={1.4}>
                  {t("slackSystem.notices.what")}
                </TableHead>
                <TableHead scope="col" ratio={1}>
                  {t("slackSystem.notices.who")}
                </TableHead>
                <TableHead scope="col" ratio={1}>
                  {t("slackSystem.notices.where")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {NOTICES.map((notice) => (
                <TableRow key={notice.what}>
                  <TableCell
                    className="whitespace-normal"
                    summary={
                      <TableFacts facts={[t(notice.who), t(notice.where)]} />
                    }
                  >
                    {t(notice.what)}
                  </TableCell>
                  <TableCell className="whitespace-normal text-muted-foreground">
                    {t(notice.who)}
                  </TableCell>
                  <TableCell className="whitespace-normal text-muted-foreground">
                    {t(notice.where)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      </div>
    </details>
  );
}

/** Stops the notices; who linked which account stays. */
export function SlackSystemDisconnect({
  onOutcome,
}: {
  readonly onOutcome: OnOutcome;
}) {
  const { t } = useI18n();
  const { client, id, refresh } = useWorkspace();
  const app = useSlackSystemApp().data;
  const [asking, setAsking] = useState(false);
  const disconnect = useMutation<{ token_revoked: boolean }, ApiError>({
    mutationFn: () =>
      unwrap(
        client.DELETE("/v1/workspaces/{id}/slack/system-app", {
          params: { path: { id } },
        }),
      ),
    onMutate: () => onOutcome(null),
    onSuccess: ({ token_revoked }) => {
      onOutcome({
        kind: "notice",
        text: t(
          token_revoked ? "slackSystem.off.done" : "slackSystem.off.tokenKept",
        ),
      });
    },
    onError: (error) =>
      onOutcome({ kind: "error", text: slackSystemFailure(error, t) }),
    onSettled: () => {
      setAsking(false);
      return refresh();
    },
  });
  return (
    <>
      <DangerZoneRow
        title={t("slackSystem.off")}
        description={t("slackSystem.off.hint")}
        actionLabel={t("slackSystem.off.action")}
        disabled={disconnect.isPending}
        onAction={() => setAsking(true)}
      />
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t("slackSystem.off.title")}
        consequence={t("slackSystem.off.hint")}
        target={appNameOf(app, t)}
        confirmLabel={t("slackSystem.off.action")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        busy={disconnect.isPending}
        onConfirm={() => {
          if (!disconnect.isPending) disconnect.mutate();
        }}
      />
    </>
  );
}
