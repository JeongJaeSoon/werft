import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  MoreLink,
  Page,
  RowAction,
  SettingRow,
  SettingsSection,
  Skeleton,
} from "@werft-ai/ui";
import { useHasPermission } from "../auth/guard.tsx";
import { Advanced } from "../components/advanced.tsx";
import {
  DiskQuotaNotice,
  LowDiskNotice,
  WorkspaceDiskRow,
} from "../components/installation-notices.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { ToastProvider } from "../components/toast.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { limitsIn, SETTING_PLACES } from "../menu/setting-places.ts";
import { LandOnHash } from "./agent-detail/placement.tsx";
import { SectionNavLayout } from "./agent-detail/section-nav.tsx";
import { installationConfigQuery } from "./audit-export-status.tsx";
import { INSTALLATION_READ } from "./execution-now.tsx";
import { hasIsolationChecks, IsolationChecks } from "./isolation-checks.tsx";
import { answered, LIMITS_PERMISSION, LimitRows } from "./limit-row.tsx";
import { OutputRetention } from "./output-retention.tsx";
import { sectionTarget } from "./section-target.ts";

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
  const advancedIds = ADVANCED.flatMap(({ id, rows }) => [id, ...rows]);

  return (
    <SectionNavLayout
      label={t("limits.sections")}
      groups={[
        {
          items: [
            ...PLACES.map(({ id, title }) => ({ id, label: t(title) })),
            ...(floor
              ? [{ id: "isolation", label: t("session.isolation.title") }]
              : []),
            ...(hasIsolationChecks(config)
              ? [{ id: "isolation-checks", label: t("isolationChecks.title") }]
              : []),
            { id: "programs", label: t("menu.runtimePackages") },
            { id: "advanced", label: t("connection.advanced") },
          ],
        },
      ]}
    >
      <LandOnHash />
      <LowDiskNotice />
      <DiskQuotaNotice />
      {unusable.length > 0 ? (
        <Alert variant="amber" role="status">
          <AlertDescription>
            {t("limits.unusableRows", {
              names: unusable.map((id) => t(`setting.${id}.name`)).join(", "),
            })}
          </AlertDescription>
        </Alert>
      ) : null}
      {PLACES.map(({ id, title }) => (
        <SettingsSection
          key={id}
          {...sectionTarget(id)}
          title={t(title)}
          actions={id === "keep" ? <HiddenConversationsLink /> : null}
          rows={
            <>
              <LimitRows ids={limitsIn("limits", id)} config={config} />
              {id === "keep" ? (
                <>
                  <OutputRetention />
                  <WorkspaceDiskRow />
                </>
              ) : null}
            </>
          }
        />
      ))}
      {floor ? (
        <SettingsSection
          {...sectionTarget("isolation")}
          title={t("session.isolation.title")}
          rows={
            <SettingRow
              title={t("limits.isolation.title")}
              description={t("limits.isolation.hint")}
              status={t(`session.isolation.level.${floor}`)}
            />
          }
        />
      ) : null}
      <IsolationChecks config={config} />
      <SettingsSection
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
      />
      <Advanced
        id="advanced"
        parts={ADVANCED.map(({ title }) => t(title))}
        ids={advancedIds}
      >
        <div className="flex min-w-0 flex-col gap-6">
          {ADVANCED.map(({ id, title }) => (
            <SettingsSection
              key={id}
              {...sectionTarget(id)}
              titleAs="h3"
              title={t(title)}
              {...(id === "slots" && {
                description: t("limits.group.slots.description"),
                actions: <RunningNowLink />,
              })}
              rows={<LimitRows ids={limitsIn("limits", id)} config={config} />}
            />
          ))}
        </div>
      </Advanced>
    </SectionNavLayout>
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
