import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  cn,
  MoreLink,
  Page,
  RowAction,
  SettingRow,
  SettingsSection,
  Skeleton,
  Link as TextLink,
} from "@werft-ai/ui";
import { Fragment } from "react";
import { useHasPermission } from "../auth/guard.tsx";
import { DiskQuotaNotice } from "../components/installation-notices.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { ToastProvider } from "../components/toast.tsx";
import { withNodes } from "../components/with-nodes.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { PartSections } from "../menu/parts.tsx";
import { limitsIn, SETTING_PLACES } from "../menu/setting-places.ts";
import { LandOnHash } from "./agent-detail/placement.tsx";
import { SECTION_TARGET } from "./agent-detail/slack/shared.ts";
import { installationConfigQuery } from "./audit-export-status.tsx";
import { INSTALLATION_READ } from "./execution-now.tsx";
import { hasIsolationChecks, IsolationChecks } from "./isolation-checks.tsx";
import { answered, LIMITS_PERMISSION, LimitRows } from "./limit-row.tsx";
import { OutputRetention } from "./output-retention.tsx";
import { sectionTarget } from "./section-target.ts";
import { SECTIONS } from "./workspace-settings.tsx";

const PLACES = SETTING_PLACES.limits.flatMap(({ sections }) => sections);
const ADVANCED = SETTING_PLACES.limits.flatMap(({ advanced = [] }) => advanced);
const ON_PAGE = [...PLACES, ...ADVANCED].flatMap(({ id }) =>
  limitsIn("limits", id),
);

/** The session rules: the workspace owners'. */
export function ExecutionLimitsScreen() {
  const { t } = useI18n();
  if (!useHasPermission(LIMITS_PERMISSION))
    return (
      <Page title={t("menu.limits")}>
        {/* None to choose from, so the title is the screen's own. */}
        <PartSections sections={[]} />
        <StatusScreen kind="forbidden" />
      </Page>
    );
  return (
    <Page title={t("menu.limits")} description={t("limits.description")}>
      <ToastProvider dismissLabel={t("common.dismiss")}>
        <SessionRules />
      </ToastProvider>
    </Page>
  );
}

function SessionRules() {
  const { t } = useI18n();
  const { client } = useWerft();
  const read = useQuery(installationConfigQuery(client));
  if (read.isPending)
    return <Skeleton width="50%" label={t("status.loading.title")} />;
  if (read.isError)
    return (
      <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
    );
  const config = read.data;
  const unusable = answered(config, ON_PAGE).filter((id) => config[id].blocked);
  // Absent from an API older than the field.
  const floor = config.lowest_isolation_level;

  return (
    <div className={SECTIONS}>
      <LandOnHash />
      <DiskQuotaNotice />
      {unusable.length > 0 ? (
        <Alert variant="amber" role="status">
          <AlertDescription>
            {withNodes((vars) => t("limits.unusableRows", vars), {
              names: unusable.map((id, at) => (
                <Fragment key={id}>
                  {at > 0 ? ", " : null}
                  <TextLink asChild>
                    <Link to="." hash={id}>
                      {t(`setting.${id}.name`)}
                    </Link>
                  </TextLink>
                </Fragment>
              )),
            })}
          </AlertDescription>
        </Alert>
      ) : null}
      <PartSections
        sections={[
          ...PLACES.map(
            ({ id, title }) =>
              [
                id,
                <SettingsSection
                  key={id}
                  {...sectionTarget(id)}
                  title={t(title)}
                  actions={id === "keep" ? <HiddenConversationsLink /> : null}
                  rows={
                    <>
                      <LimitRows ids={limitsIn("limits", id)} config={config} />
                      {id === "keep" ? <OutputRetention /> : null}
                    </>
                  }
                />,
              ] as const,
          ),
          ...(floor
            ? [
                [
                  "isolation",
                  <SettingsSection
                    key="isolation"
                    {...sectionTarget("isolation")}
                    title={t("session.isolation.title")}
                    rows={
                      <SettingRow
                        title={t("limits.isolation.title")}
                        description={t("limits.isolation.hint")}
                        status={t(`session.isolation.level.${floor}`)}
                      />
                    }
                  />,
                ] as const,
              ]
            : []),
          ...(hasIsolationChecks(config)
            ? [
                [
                  "isolation-checks",
                  <IsolationChecks key="checks" config={config} />,
                ] as const,
              ]
            : []),
          [
            "programs",
            <SettingsSection
              key="programs"
              {...sectionTarget("programs")}
              title={t("menu.runtimePackages")}
              rows={
                <SettingRow
                  title={t("menu.runtimePackages")}
                  actions={
                    <RowAction asChild once={false}>
                      <Link to="/settings/workspace/runtime/packages">
                        {t("runtimePackages.open")}
                      </Link>
                    </RowAction>
                  }
                />
              }
            />,
          ],
          [
            "advanced",
            // The page's part by this name: nothing is folded in it.
            <div
              key="advanced"
              {...sectionTarget("advanced")}
              className={cn(SECTION_TARGET, "flex min-w-0 flex-col gap-6")}
            >
              {ADVANCED.map(({ id, title }) => (
                <SettingsSection
                  key={id}
                  {...sectionTarget(id)}
                  title={t(title)}
                  {...(id === "slots" && {
                    description: t("limits.group.slots.description"),
                    actions: <RunningNowLink />,
                  })}
                  rows={
                    <LimitRows ids={limitsIn("limits", id)} config={config} />
                  }
                />
              ))}
            </div>,
          ],
        ]}
      />
    </div>
  );
}

function RunningNowLink() {
  const { t } = useI18n();
  return useHasPermission(INSTALLATION_READ) ? (
    <MoreLink asChild size="control" arrow>
      <Link to="/operations">{t("limits.running")}</Link>
    </MoreLink>
  ) : null;
}

function HiddenConversationsLink() {
  const { t } = useI18n();
  return useHasPermission("session.workspace_list") ? (
    <MoreLink asChild size="control" arrow>
      <Link to="/sessions/hidden">{t("menu.hiddenConversations")}</Link>
    </MoreLink>
  ) : null;
}
