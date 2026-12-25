import { Link as RouterLink } from "@tanstack/react-router";
import {
  Badge,
  Button,
  Code,
  DangerZone,
  FieldError,
  RelativeTime,
  RowAction,
  RowListItem,
  RowMenu,
  RowMenuItem,
  RowMenuLink,
  SettingRow,
  SettingsSection,
  Skeleton,
  Text,
} from "@werft-ai/ui";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useHasPermission } from "../../../auth/guard.tsx";
import { type MessageKey, useI18n } from "../../../i18n/i18n.tsx";
import type { SlackActionSite, SlackApp } from "./actions.ts";
import {
  SlackAppCutShort,
  SlackDangerRows,
  SlackRemovalDialog,
  SlackTokenBlock,
} from "./parts.tsx";
import {
  EVENTS_BADGE,
  SECTION,
  SECTION_TARGET,
  STATE_BADGE,
  slackFailure,
  slackState,
} from "./shared.ts";

/** The outcome of the last action, said in the section of its button. */
export function Outcome({
  slack,
  at,
}: {
  readonly slack: SlackApp;
  readonly at: SlackActionSite;
}) {
  const ref = useRef<HTMLOutputElement>(null);
  const notice = slack.noticeAt(at);
  useEffect(() => {
    if (notice) ref.current?.focus();
  }, [notice]);
  return (
    <output
      ref={ref}
      tabIndex={-1}
      aria-live="polite"
      className={notice ? "text-control outline-none" : "sr-only"}
    >
      {notice}
    </output>
  );
}

/** A failed action, beside its button; the confirm dialogs say their own. */
function SaveError({ error }: { readonly error: unknown }) {
  const { t } = useI18n();
  return error ? (
    <div>
      <FieldError>{slackFailure(error, t)}</FieldError>
    </div>
  ) : null;
}

/** Sends the Request URL to Slack again, from the given site. */
export function RecheckButton({
  slack,
  site,
}: {
  readonly slack: SlackApp;
  readonly site: SlackActionSite;
}) {
  const { t } = useI18n();
  const { recheck } = slack;
  return (
    <RowAction
      disabled={slack.busy || slack.pending}
      onClick={() => recheck.mutate(site)}
    >
      {recheck.isPending && recheck.variables === site
        ? t("slack.working")
        : t("slack.eventsUrl.recheck")}
    </RowAction>
  );
}

/** A failed recheck, beside the button that asked for it. */
export function RecheckError({
  slack,
  site,
}: {
  readonly slack: SlackApp;
  readonly site: SlackActionSite;
}) {
  return (
    <SaveError
      error={slack.recheck.variables === site ? slack.recheck.error : null}
    />
  );
}

/** App integrations > Slack's "Slack app creation", as this agent sees it. */
export function SlackTokenSection({ slack }: { readonly slack: SlackApp }) {
  const { t } = useI18n();
  const manageWorkspace = useHasPermission("workspace.manage");
  // An older API sends no state; say nothing rather than guess.
  const state = slack.app.data?.config_token;
  const stateHint =
    state === "unset"
      ? t("workspace.tokenUnsetHint")
      : state === "needs_reentry"
        ? t("workspace.tokenNeedsReentryHint")
        : null;
  // One token, so its state and link sit on the section's own title line.
  return (
    <SettingsSection
      id={SECTION.token}
      tabIndex={-1}
      className={SECTION_TARGET}
      titleAs="h3"
      title={t("workspace.tokenSection")}
      badge={
        slack.app.isPending ? (
          <Skeleton className="h-4 w-20" label={t("status.loading.title")} />
        ) : state === "active" ? (
          <Badge variant="green">{t("workspace.tokenActive")}</Badge>
        ) : state === "needs_reentry" ? (
          <Badge variant="red">{t("workspace.tokenNeedsReentry")}</Badge>
        ) : state === "unset" ? (
          <Badge>{t("workspace.tokenUnset")}</Badge>
        ) : null
      }
      description={
        <>
          {t("slack.tokenHint", { token: t("workspace.token") })}
          {stateHint ? ` ${stateHint}` : null}
        </>
      }
      actions={
        manageWorkspace ? (
          <RowAction asChild>
            <RouterLink to="/settings/workspace/integrations/slack">
              {t("slack.tokenManage")}
            </RouterLink>
          </RowAction>
        ) : stateHint ? (
          // Only a known missing or unusable token; an unread or older
          // answer says nothing about it.
          <Text as="span" variant="sub">
            {t("slack.configToken.askAdmin")}
          </Text>
        ) : null
      }
    />
  );
}

/** The address Slack calls, once there is an app to put it in. */
export function eventUrl(slack: SlackApp): string | null {
  return slack.record ? (slack.app.data?.event_url ?? null) : null;
}

/** The agent's one Slack app: its state, installing it, and what holds it back. */
export function SlackAppSection({
  slack,
  name,
  active,
}: {
  readonly slack: SlackApp;
  /** The agent's name, which the app is listed under. */
  readonly name: string;
  readonly active: boolean;
}) {
  const { t, locale } = useI18n();
  const tokenBlockId = useId();
  const { app, identities, identity, record, connect, busy, pending } = slack;
  const refreshing = busy || app.isFetching || identities.isFetching;
  const section = (
    body: ReactNode,
    rest: { rows?: ReactNode; foot?: ReactNode } = {},
  ) => (
    <SettingsSection
      id={SECTION.app}
      tabIndex={-1}
      className={SECTION_TARGET}
      titleAs="h3"
      title={t("slack.app")}
      description={t("agentSlack.appHint")}
      {...rest}
    >
      {body}
    </SettingsSection>
  );
  if (app.isPending || identities.isPending)
    return section(<Skeleton width="50%" label={t("status.loading.title")} />);
  // A failed read says nothing about whether the app exists; the card above
  // reports the failure, so this offers only to read again.
  if (app.data === undefined)
    return section(
      <div className="flex flex-col items-start gap-3">
        <Text variant="sub">{t("status.loadFailed")}</Text>
        <Button
          type="button"
          variant="outline"
          disabled={refreshing}
          onClick={() => void slack.refresh()}
        >
          {t("slack.refresh")}
        </Button>
      </div>,
    );
  if (!record) {
    // An older API sends no state; leave the create error to say why.
    const configToken = app.data?.config_token;
    const tokenBlock =
      configToken === "unset" || configToken === "needs_reentry"
        ? configToken
        : null;
    // No app yet: the way to make one lives in the empty box.
    return section(
      <div className="flex flex-col items-start gap-3">
        <Text variant="sub">{t("slack.appsEmpty")}</Text>
        {!active ? <Text variant="sub">{t("slack.activateFirst")}</Text> : null}
        <div className="flex flex-wrap gap-2">
          {/* The card above reports a failed read. */}
          {!slack.readError ? (
            <Button
              type="button"
              disabled={!active || busy || tokenBlock !== null}
              aria-describedby={tokenBlock ? tokenBlockId : undefined}
              once={true}
              onClick={() => connect.mutate()}
            >
              {connect.isPending
                ? t("slack.working")
                : t("slack.createInstall")}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            disabled={refreshing}
            onClick={() => void slack.refresh()}
          >
            {t("slack.refresh")}
          </Button>
        </div>
        {tokenBlock ? (
          <SlackTokenBlock id={tokenBlockId} block={tokenBlock} />
        ) : null}
        <SaveError error={connect.error} />
        <Outcome slack={slack} at="app" />
      </div>,
    );
  }
  if (record.uncertain)
    return section(null, {
      rows: (
        <RowListItem>
          <SlackAppCutShort slack={slack} name={name} />
        </RowListItem>
      ),
      foot: <SaveError error={connect.error} />,
    });
  const appName = t("slack.appName", { name });
  const state = slackState(slack.readError, identity, record);
  // An older API sends no check; say nothing rather than guess.
  const unsynced =
    record.state === "created" ? (app.data.manifest_sync?.error ?? null) : null;
  const reauthorization =
    record.state === "created" && identity
      ? (app.data.reauthorization ?? null)
      : null;
  const updated = (
    <RelativeTime
      value={record.updated_at}
      locale={locale}
      className="whitespace-nowrap"
    />
  );
  const badge =
    record.state === "creating" ? (
      <Badge>{t("workspace.slackAppsCreating")}</Badge>
    ) : record.state === "deleting" ? (
      <Badge variant="red">{t("workspace.slackAppsDeleting")}</Badge>
    ) : (
      <Badge variant={STATE_BADGE[state]}>{t(`slack.state.${state}`)}</Badge>
    );
  // Slack sends the check to an installed app only, and a server that cannot
  // compute the address has none to send.
  const events =
    identity && record.state === "created" && eventUrl(slack)
      ? app.data.events
      : null;
  const unchecked = events && events.state !== "verified" ? events : null;
  // Apps checked before the URL was recorded have none.
  const unsent = unchecked?.url === null && unchecked.state === "pending";
  return section(null, {
    rows: (
      <SettingRow
        title={appName}
        badge={badge}
        description={
          <span className="flex flex-wrap items-center gap-x-1.5">
            {record.app_id ? (
              <>
                {t("slack.appId")} <Code>{record.app_id}</Code>
              </>
            ) : (
              t("workspace.slackAppsNoId")
            )}
            <span aria-hidden="true">·</span>
            <span>
              {t("workspace.slackAppsUpdated")} {updated}
            </span>
          </span>
        }
        actions={
          <>
            <RowAction
              disabled={busy || pending || Boolean(slack.readError)}
              aria-describedby={`${SECTION.app}-install-hint`}
              // Slack's consent screen cannot grant a scope its manifest lacks.
              onClick={() =>
                reauthorization ? slack.reauthorize.mutate() : connect.mutate()
              }
            >
              {connect.isPending || slack.reauthorize.isPending
                ? t("slack.working")
                : t(identity ? "slack.reinstall" : "slack.install")}
            </RowAction>
            <RowMenu label={t("slack.appMenu")}>
              {(close) => (
                <>
                  {record.app_id ? (
                    <RowMenuLink
                      href={`https://api.slack.com/apps/${encodeURIComponent(record.app_id)}`}
                      newTabLabel={t("slack.newTab")}
                      onSelect={close}
                    >
                      {t("slack.openInSlack")}
                    </RowMenuLink>
                  ) : null}
                  <RowMenuItem
                    onSelect={() => {
                      close();
                      if (refreshing) return;
                      // Asking Slack also sends it the address and manifest
                      // as they are now, and reads the app again.
                      if (events) slack.recheck.mutate("app");
                      else void slack.refresh();
                    }}
                  >
                    {t("agentSlack.checkAgain")}
                  </RowMenuItem>
                </>
              )}
            </RowMenu>
          </>
        }
      />
    ),
    foot: (
      <div className="flex flex-col gap-2">
        {reauthorization ? (
          <div className="flex flex-col items-start gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="amber">{t("slack.reauthorize.needed")}</Badge>
              <RowAction
                disabled={busy || pending}
                aria-describedby={`${SECTION.app}-reauthorize`}
                onClick={() => slack.reauthorize.mutate()}
              >
                {slack.reauthorize.isPending
                  ? t("slack.working")
                  : t("slack.reauthorize.action")}
              </RowAction>
            </div>
            <Text id={`${SECTION.app}-reauthorize`} variant="sub">
              {t("slack.reauthorize.body", {
                scopes: reauthorization.missing_scopes.join(", "),
              })}
            </Text>
            <SaveError error={slack.reauthorize.error} />
          </div>
        ) : null}
        {/* One recheck sends the manifest and the address both. */}
        {unsynced || unchecked ? (
          <div className="flex flex-col items-start gap-1">
            <div className="flex flex-wrap items-center gap-2">
              {unsynced ? (
                <Badge variant="amber">{t("slack.manifestSync.needed")}</Badge>
              ) : null}
              {unchecked ? (
                <Badge
                  variant={unsent ? "gray" : EVENTS_BADGE[unchecked.state]}
                >
                  {t("slack.eventsUrl.title")}:{" "}
                  {t(
                    unsent
                      ? "slack.eventsUrl.unsent"
                      : `slack.eventsUrl.${unchecked.state}`,
                  )}
                </Badge>
              ) : null}
              <RecheckButton slack={slack} site="app" />
            </div>
            {unsynced ? (
              <Text variant="sub">{t(MANIFEST_SYNC_REASON[unsynced])}</Text>
            ) : null}
            {unchecked ? (
              <Text variant="sub">{t("slack.eventsUrl.hint")}</Text>
            ) : null}
          </div>
        ) : null}
        <RecheckError slack={slack} site="app" />
        <Text id={`${SECTION.app}-install-hint`} variant="meta">
          {t(identity ? "slack.reinstallHint" : "slack.installHint")}
        </Text>
        <SaveError error={connect.error} />
        <Outcome slack={slack} at="app" />
      </div>
    ),
  });
}

/** Disconnect and delete, last, while there is an app to act on. */
export function SlackDangerSection({ slack }: { readonly slack: SlackApp }) {
  const { t } = useI18n();
  const [deleting, setDeleting] = useState(false);
  const [revoking, setRevoking] = useState(false);
  if (!slack.record || slack.record.uncertain) return null;
  return (
    <>
      <DangerZone
        id={SECTION.danger}
        tabIndex={-1}
        className={SECTION_TARGET}
        title={t("workspace.danger")}
        titleAs="h3"
        titleId={`${SECTION.danger}-title`}
      >
        <SlackDangerRows
          slack={slack}
          onRevoke={() => setRevoking(true)}
          onDelete={() => setDeleting(true)}
        />
      </DangerZone>
      <SlackRemovalDialog
        slack={slack}
        action="delete"
        open={deleting}
        onOpenChange={setDeleting}
      />
      <SlackRemovalDialog
        slack={slack}
        action="revoke"
        open={revoking}
        onOpenChange={setRevoking}
      />
    </>
  );
}

const MANIFEST_SYNC_REASON = {
  config_token_inactive: "slack.manifestSync.config_token_inactive",
  events_url_unset: "slack.manifestSync.events_url_unset",
  slack_refused: "slack.manifestSync.slack_refused",
  no_answer: "slack.manifestSync.no_answer",
} as const satisfies Record<
  NonNullable<NonNullable<SlackApp["app"]["data"]>["manifest_sync"]>["error"] &
    string,
  MessageKey
>;
