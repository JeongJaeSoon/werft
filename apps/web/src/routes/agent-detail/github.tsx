import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link as RouterLink } from "@tanstack/react-router";
import { type ApiError, type components, unwrap } from "@werft-ai/client";
import type { AgentDetail } from "@werft-ai/contracts";
import {
  AGENT_GITHUB_ACTIONS_ALLOW_MAX,
  AGENT_GITHUB_REF_MAX_LENGTH,
  AGENT_GITHUB_WORKFLOW_FILE,
  githubRefNamesAgentBranch,
} from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import { shortSessionId } from "@werft-ai/react/components";
import {
  Alert,
  AlertActions,
  AlertDescription,
  Badge,
  Button,
  Code,
  ConfirmDialog,
  cn,
  DangerZone,
  DangerZoneRow,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  EmptyState,
  Field,
  FieldError,
  FieldLabel,
  formatSettingLabel,
  Input,
  IntegrationHeader,
  Link,
  RelativeTime,
  RowAction,
  RowList,
  SettingRow,
  SettingsSection,
  Skeleton,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Text,
} from "@werft-ai/ui";
import { Plus } from "lucide-react";
import {
  type FormEvent,
  Fragment,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useHasPermission, useMe } from "../../auth/guard.tsx";
import { useManagesAgent } from "../../components/agent-access.tsx";
import { GitHubTileMark } from "../../components/brand-marks.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import {
  PHONE_LINE,
  PHONE_ROW,
  WRAPPED_CELL,
} from "../../components/stacked-cells.ts";
import { type Notify, useToast } from "../../components/toast.tsx";
import {
  errorKey,
  gitHubRefusalLabel,
  type MessageKey,
  type Translate,
  useI18n,
} from "../../i18n/i18n.tsx";
import { gitHubAppsQuery } from "../github-apps-data.ts";
import { SECTIONS } from "../workspace-settings.tsx";
import {
  agentGitHubQuery,
  githubKey,
  receiptTitle,
  useAgentGitHubActivity,
} from "./github-activity.ts";
import { RepositoryList } from "./github-repositories.tsx";
import { inTurn, useRepositoryToggles } from "./github-repository-toggles.ts";
import { SectionNavLayout } from "./section-nav.tsx";

type GitHubTabData = components["schemas"]["AgentGitHubResponse"];
type Settings = NonNullable<GitHubTabData["github"]>;
type Feature = keyof Settings["features"];
type AllowEntry = Settings["actions_allow"][number];
type Receipt = components["schemas"]["Receipt"];

/**
 * An older server may still answer "ask", or its approval switch on beside
 * "allow": both now refuse a push.
 */
function pushOfRead(read: GitHubTabData) {
  const legacy =
    (read.github as { push_approval?: unknown } | null)?.push_approval ===
      true ||
    (read.push_attached !== "allow" && read.push_attached !== "deny");
  return { legacy, blocked: legacy || read.push_attached === "deny" };
}

/** An older server's settings may carry the retired approval switch. */
function withoutRetiredApproval<T extends object>(settings: T): T {
  const { push_approval: _retired, ...rest } = settings as T & {
    push_approval?: unknown;
  };
  return rest as T;
}

// The workspace's App integrations > GitHub order (GitHub with the repositories
// under it, features), then what only an agent has: its receipts and the
// danger zone.
const SECTION = {
  github: "github-overview",
  repositories: "github-repositories",
  features: "github-features",
  activity: "github-activity",
  danger: "github-danger",
} as const;
// Under the features section; not in the side nav.
const ALLOWLIST_ID = "github-allowlist";
type SectionKey = keyof typeof SECTION;
const MANAGE_KEYS: readonly SectionKey[] = ["danger"];
const FOCUS_TARGET = "scroll-mt-4 outline-none";
// Workflow edits first, then the three that start off: running workflows,
// approving reviews, merging. `checks` is saved with `workflows`; issues has
// no work behind it yet.
const FEATURES = [
  "workflows",
  "actions",
  "review",
  "merge",
] as const satisfies readonly Feature[];

const sameEntry = (a: AllowEntry, b: AllowEntry) =>
  a.workflow === b.workflow && (a.ref ?? null) === (b.ref ?? null);

/** One change to the settings, made to what the server holds at its turn. */
type Change = {
  /** Where the reason shows when the server refuses it. */
  readonly at: (typeof FEATURES)[number] | "allowlist" | "push";
  readonly to: (settings: Settings) => Settings;
};

const turnFeature = (
  feature: (typeof FEATURES)[number],
  on: boolean,
): Change => ({
  at: feature,
  to: (settings) => ({
    ...settings,
    features: {
      ...settings.features,
      [feature]: on,
      // One switch: images before it still read checks.
      ...(feature === "workflows" ? { checks: on } : {}),
    },
    // The server refuses a list with Actions off.
    ...(feature === "actions" && !on ? { actions_allow: [] } : {}),
  }),
});

const UNBLOCK_PUSH: Change = { at: "push", to: (settings) => settings };

/** The changes asked about before they are saved. */
const CONFIRM = {
  review: turnFeature("review", true),
  merge: turnFeature("merge", true),
  actionsOff: turnFeature("actions", false),
  push: UNBLOCK_PUSH,
} as const;
const CONFIRM_TEXT = {
  review: {
    title: "agentGitHub.confirm.review.title",
    body: "agentGitHub.confirm.review.body",
    label: "agentGitHub.turnOnFeature",
  },
  merge: {
    title: "agentGitHub.confirm.merge.title",
    body: "agentGitHub.confirm.merge.body",
    label: "agentGitHub.turnOnFeature",
  },
  actionsOff: {
    title: "agentGitHub.confirm.actionsOff.title",
    body: "agentGitHub.confirm.actionsOff.body",
    label: "agentGitHub.disableConfirm",
  },
  push: {
    title: "agentGitHub.push.unblockTitle",
    body: "agentGitHub.push.unblockBody",
    label: "agentGitHub.push.unblock",
  },
} as const satisfies Record<
  keyof typeof CONFIRM,
  Record<"title" | "body" | "label", MessageKey>
>;

function failure(error: unknown, t: Translate): string {
  const code = (error as { code?: string } | null)?.code ?? "INTERNAL_ERROR";
  return t(errorKey(code));
}

function ReceiptRow({
  receipt,
  detail,
  repository,
}: {
  readonly receipt: Receipt;
  readonly detail: AgentDetail;
  readonly repository: string | undefined;
}) {
  const { t, locale } = useI18n();
  const admin = useHasPermission("workspace.manage");
  const result = (receipt.result ?? {}) as {
    session_id?: string;
    release_id?: string;
    purpose?: string;
    workflow?: string;
    ref?: string;
    reason_code?: string;
  };
  const settings = detail.settings_history.find(
    (saved) => saved.id === result.release_id,
  );
  const parts = [
    result.workflow
      ? result.ref
        ? `${result.workflow} @ ${result.ref}`
        : result.workflow
      : null,
    result.purpose && receipt.operation === "mint_github_token"
      ? t(`agentGitHub.purpose.${result.purpose}` as MessageKey)
      : null,
    result.reason_code ? gitHubRefusalLabel(t, result.reason_code) : null,
    result.reason_code === "ambiguous_app" ||
    result.reason_code === "pinned_app_removed"
      ? t(
          admin
            ? `agentGitHub.refusalNext.${result.reason_code}`
            : "agentGitHub.askAdmin",
        )
      : null,
    settings
      ? t("agentGitHub.activity.settings", {
          settings: formatSettingLabel(settings.label, locale),
        })
      : null,
    receipt.operation === "set_agent_github"
      ? t("agentGitHub.activity.byAdmin")
      : null,
  ].filter((part): part is string => part !== null);
  return (
    <TableRow className={PHONE_ROW}>
      <TableCell variant="nowrap" className={PHONE_LINE}>
        <RelativeTime
          value={receipt.created_at}
          locale={locale}
          className="whitespace-nowrap text-caption text-muted-foreground"
        />
      </TableCell>
      <TableCell keepOnPhone className={WRAPPED_CELL}>
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Text as="span" weight="medium">
              {receiptTitle(receipt, t)}
            </Text>
            {receipt.status === "failed" ? (
              <Badge variant="red">{t("agentGitHub.refused")}</Badge>
            ) : null}
          </div>
          {parts.length > 0 ? (
            <Text as="span" variant="sub">
              {/* Each part wraps as a whole; only a part wider than the line
                  breaks inside. */}
              {parts.map((part, index) => (
                <Fragment key={part}>
                  {index > 0 ? " · " : null}
                  <span className="inline-block max-w-full [overflow-wrap:anywhere]">
                    {part}
                  </span>
                </Fragment>
              ))}
            </Text>
          ) : null}
        </div>
      </TableCell>
      <TableCell
        keepOnPhone
        data-label={t("agentGitHub.table.repository")}
        className={WRAPPED_CELL}
      >
        {repository ?? "—"}
      </TableCell>
      <TableCell
        keepOnPhone
        variant="nowrap"
        data-label={t("agentGitHub.activity.session")}
        className={PHONE_LINE}
      >
        {result.session_id ? (
          <Link asChild variant="table">
            <RouterLink to="/sessions/$id" params={{ id: result.session_id }}>
              <Code>{shortSessionId(result.session_id)}</Code>
            </RouterLink>
          </Link>
        ) : (
          "—"
        )}
      </TableCell>
    </TableRow>
  );
}

function Activity({
  agentId,
  detail,
}: {
  readonly agentId: string;
  readonly detail: AgentDetail;
}) {
  const { t } = useI18n();
  const activity = useAgentGitHubActivity(agentId);
  const repositories = new Map(
    (activity.data?.receipt_repositories ?? []).map((held) => [
      held.receipt_id,
      held.repository,
    ]),
  );
  return (
    <div id={SECTION.activity} tabIndex={-1} className={FOCUS_TARGET}>
      <SettingsSection
        title={t("agentGitHub.section.activity")}
        description={t("agentGitHub.activityHint")}
      >
        {activity.error ? (
          <LoadFailure
            error={activity.error}
            kept={activity.data !== undefined}
            onRetry={() => void activity.refetch()}
          />
        ) : null}
        {activity.data === undefined ? (
          activity.error ? null : (
            <Skeleton
              className="h-32 w-full"
              label={t("status.loading.title")}
            />
          )
        ) : activity.data.items.length === 0 ? (
          <EmptyState framed size="sm" title={t("agentGitHub.activityEmpty")} />
        ) : (
          <TableContainer label={t("agentGitHub.section.activity")} framed>
            <Table aria-label={t("agentGitHub.section.activity")} stackOnPhone>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col" variant="nowrap" ratio={0}>
                    {t("agentGitHub.table.at")}
                  </TableHead>
                  <TableHead scope="col" ratio={3}>
                    {t("agentGitHub.table.did")}
                  </TableHead>
                  <TableHead scope="col">
                    {t("agentGitHub.table.repository")}
                  </TableHead>
                  <TableHead scope="col" variant="nowrap" ratio={0}>
                    {t("agentGitHub.activity.session")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {activity.data.items.map((receipt) => (
                  <ReceiptRow
                    key={receipt.id}
                    receipt={receipt}
                    detail={detail}
                    repository={repositories.get(receipt.id)}
                  />
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        )}
      </SettingsSection>
    </div>
  );
}

/** Turning GitHub on or off for the agent: on in the header, off in the danger zone. */
function useEnabled(agentId: string, notify: Notify) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const update = useMutation({
    mutationFn: (next: boolean) =>
      unwrap(
        client.PUT("/v1/agents/{id}/github/enabled", {
          params: { path: { id: agentId } },
          body: { enabled: next },
        }),
      ),
    onSuccess: async (saved) => {
      setConfirming(false);
      notify(
        t(saved.enabled ? "agentGitHub.enabledOn" : "agentGitHub.enabledOff"),
      );
      await cache.invalidateQueries({ queryKey: githubKey(client, agentId) });
    },
  });
  return { update, confirming, setConfirming };
}

function AllowAddDialog({
  open,
  onOpenChange,
  entries,
  onAdd,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly entries: readonly AllowEntry[];
  readonly onAdd: (entry: AllowEntry) => void;
}) {
  const { t } = useI18n();
  const ids = { workflow: useId(), ref: useId(), refHint: useId() };
  const [workflow, setWorkflow] = useState("");
  const [ref, setRef] = useState("");
  const [error, setError] = useState<MessageKey | null>(null);
  const reset = () => {
    setWorkflow("");
    setRef("");
    setError(null);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const entry: AllowEntry = {
      workflow: workflow.trim(),
      ...(ref.trim() === "" ? {} : { ref: ref.trim() }),
    };
    const refused: MessageKey | null = !AGENT_GITHUB_WORKFLOW_FILE.test(
      entry.workflow,
    )
      ? "agentGitHub.workflowInvalid"
      : entry.ref !== undefined &&
          entry.ref.length > AGENT_GITHUB_REF_MAX_LENGTH
        ? "agentGitHub.refInvalid"
        : entry.ref !== undefined && githubRefNamesAgentBranch(entry.ref)
          ? "agentGitHub.refAgent"
          : entries.some((held) => sameEntry(held, entry))
            ? "agentGitHub.duplicate"
            : entries.length >= AGENT_GITHUB_ACTIONS_ALLOW_MAX
              ? "agentGitHub.full"
              : null;
    setError(refused);
    if (refused) return;
    onAdd(entry);
    reset();
    onOpenChange(false);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("agentGitHub.add")}</DialogTitle>
          <DialogDescription>
            {t("agentGitHub.allowlistHint")}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <Field>
            <FieldLabel htmlFor={ids.workflow}>
              {t("agentGitHub.workflow")}
            </FieldLabel>
            <Input
              id={ids.workflow}
              value={workflow}
              placeholder="release.yml"
              className="font-mono"
              onChange={(event) => setWorkflow(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={ids.ref}>{t("agentGitHub.ref")}</FieldLabel>
            <Input
              id={ids.ref}
              value={ref}
              placeholder="release/*"
              className="font-mono"
              aria-describedby={ids.refHint}
              onChange={(event) => setRef(event.target.value)}
            />
            <Text as="span" variant="meta" id={ids.refHint}>
              {t("agentGitHub.refHint")}
            </Text>
          </Field>
          {error ? <FieldError>{t(error)}</FieldError> : null}
          <div data-window-foot className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                reset();
                onOpenChange(false);
              }}
            >
              {t("common.cancel")}
            </Button>
            <Button type="submit">{t("agentGitHub.addSubmit")}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The Apps the workspace's agents work as, for its admins: the API names them
 * to no one else, and a failed read only leaves the names out.
 */
function useAuthorAppNames(): readonly string[] {
  const { client } = useWerft();
  const workspaceId = useMe()?.workspace?.id ?? "";
  const admin = useHasPermission("workspace.manage");
  const apps = useQuery({
    ...gitHubAppsQuery(client, workspaceId),
    enabled: admin && workspaceId !== "",
    retry: false,
  });
  return (admin ? (apps.data?.github_apps ?? []) : [])
    .filter((app) => app.role !== "reviewer")
    .map((app) => app.name);
}

function GitHubSettings({
  agentId,
  detail,
  data,
  notify,
  sectionKeys,
}: {
  readonly agentId: string;
  readonly detail: AgentDetail;
  readonly data: GitHubTabData;
  readonly notify: Notify;
  readonly sectionKeys: (keys: readonly SectionKey[]) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const manages = useManagesAgent();
  const admin = useHasPermission("workspace.manage");
  const apps = useAuthorAppNames();
  const toggles = useRepositoryToggles(agentId);
  // The settings the server holds, or what a first save starts from.
  const base = data.github ?? data.legacy_defaults;
  const push = pushOfRead(data);
  const editable = manages && data.enabled && base !== null;
  const save = useMutation<unknown, ApiError, Change>({
    mutationFn: (change) =>
      inTurn(agentId, async () => {
        const key = githubKey(client, agentId);
        // Read now, not at the click: a repository switch ahead of this one
        // raised the revision.
        const read = cache.getQueryData<GitHubTabData>(key) ?? data;
        // The tab shows nothing to change without one of the two.
        const held = (read.github ?? read.legacy_defaults) as Settings;
        try {
          return await unwrap(
            client.PUT("/v1/agents/{id}/github/settings", {
              params: { path: { id: agentId } },
              body: {
                expected_revision: read.settings_revision,
                settings: withoutRetiredApproval(change.to(held)),
                // Read by nothing now, but an API from before requires it.
                start_repository_id: null,
                // Left out when untouched: the server keeps the saved policy,
                // or on a first save takes the active settings'. A retired
                // value is written as what it does, so that dropping the
                // approval switch does not open pushes.
                ...(change === UNBLOCK_PUSH
                  ? { push_attached: "allow" as const }
                  : pushOfRead(read).legacy
                    ? { push_attached: "deny" as const }
                    : {}),
              },
            }),
          );
        } finally {
          await cache.invalidateQueries({ queryKey: key });
        }
      }),
    onSuccess: (_saved, change) =>
      notify(
        t(
          change === UNBLOCK_PUSH
            ? "agentGitHub.push.unblocked"
            : "agentGitHub.saved",
        ),
      ),
  });
  const settings =
    base && save.isPending && save.variables ? save.variables.to(base) : base;
  const change = (next: Change) => {
    if (!save.isPending) save.mutate(next);
  };
  const refusalAt = (at: Change["at"]) =>
    save.error && save.variables?.at === at ? (
      <FieldError>
        {t("agentGitHub.saveRefused", { reason: failure(save.error, t) })}
      </FieldError>
    ) : null;
  const [confirming, setConfirming] = useState(false);
  const [asked, setAsked] = useState<keyof typeof CONFIRM>("review");
  const ask = (next: keyof typeof CONFIRM) => {
    if (save.isPending) return;
    setAsked(next);
    setConfirming(true);
  };
  const actionsOn = settings?.features.actions ?? false;
  const keys: SectionKey[] = [
    "github",
    ...(settings ? (["repositories", "features"] as const) : []),
    "activity",
    ...(manages && data.enabled ? (["danger"] as const) : []),
  ];
  // Joined, so a new array with the same sections does not report again.
  const joined = keys.join();
  useLayoutEffect(
    () => sectionKeys(joined.split(",") as SectionKey[]),
    [sectionKeys, joined],
  );
  const enabled = useEnabled(agentId, notify);
  const [adding, setAdding] = useState(false);
  const titleId = useId();
  // The page opens to admins only; anyone else is told whom to ask.
  const settingsLink = admin ? (
    <Link asChild>
      <RouterLink to="/settings/workspace/integrations/github">
        {t("agentGitHub.settingsLink")}
      </RouterLink>
    </Link>
  ) : null;
  const next = settingsLink ?? t("agentGitHub.askAdmin");
  const onOff = (on: boolean) => (
    <Text as="span" variant="sub">
      {t(on ? "agentGitHub.on" : "agentGitHub.off")}
    </Text>
  );
  // Turning on fails under the header; turning off, in the danger zone.
  const enableError =
    enabled.update.error && !enabled.confirming && !data.enabled ? (
      <FieldError>{failure(enabled.update.error, t)}</FieldError>
    ) : null;

  return (
    <>
      {/* The workspace's GitHub card: the connection, then the repositories. */}
      <section
        id={SECTION.github}
        tabIndex={-1}
        aria-labelledby={titleId}
        className={cn(SECTIONS, FOCUS_TARGET)}
      >
        <IntegrationHeader
          icon={GitHubTileMark}
          title="GitHub"
          titleId={titleId}
          status={
            <Badge variant={data.enabled ? "green" : "gray"}>
              {t(
                data.enabled ? "agentGitHub.state.on" : "agentGitHub.state.off",
              )}
            </Badge>
          }
          summary={[
            ...(apps.length > 0
              ? [t("agentGitHub.status.app", { name: apps.join(", ") })]
              : []),
            base === null || data.github === null
              ? t("agentGitHub.status.repositoriesLegacy")
              : t("agentGitHub.status.repositories", {
                  count: data.github.repositories.length,
                }),
          ].join(" · ")}
          action={
            manages && !data.enabled ? (
              <Button
                type="button"
                size="sm"
                aria-disabled={enabled.update.isPending || undefined}
                once={true}
                onClick={() => {
                  if (!enabled.update.isPending) enabled.update.mutate(true);
                }}
              >
                {t("agentGitHub.turnOn")}
              </Button>
            ) : null
          }
          description={t("agentGitHub.overviewHint")}
        >
          {enableError}
          {data.enabled ? null : (
            <Text as="span" variant="sub">
              {t("agentGitHub.offNote")}
            </Text>
          )}
        </IntegrationHeader>
        {data.github === null && base ? (
          <Alert>
            <AlertDescription>{t("agentGitHub.legacy")}</AlertDescription>
          </Alert>
        ) : null}
        {settings ? (
          <div id={SECTION.repositories} tabIndex={-1} className={FOCUS_TARGET}>
            <SettingsSection
              titleAs="h3"
              title={t("agentGitHub.section.repositories")}
              description={t("agentGitHub.repositoriesHint")}
            >
              {data.options.repository_ceiling_unset ? (
                <Text as="span" variant="sub">
                  {t("agentGitHub.ceilingUnset")}
                </Text>
              ) : null}
              <RepositoryList
                agentId={agentId}
                data={data}
                chosen={
                  (data.github ?? data.legacy_defaults)?.repositories ?? []
                }
                manages={manages}
                editable={editable}
                toggles={toggles}
              />
              <Text as="span" variant="meta">
                {t("agentGitHub.repositoriesFoot")}
              </Text>
            </SettingsSection>
          </div>
        ) : null}
      </section>

      {settings ? (
        <div id={SECTION.features} tabIndex={-1} className={FOCUS_TARGET}>
          <SettingsSection
            title={t("agentGitHub.section.features")}
            description={t("agentGitHub.permissionsHint")}
          >
            {push.blocked ? (
              <Alert variant="amber">
                <AlertDescription>
                  {t("agentGitHub.push.blocked")}
                  {refusalAt("push")}
                </AlertDescription>
                {editable ? (
                  <AlertActions>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      aria-haspopup="dialog"
                      onClick={() => ask("push")}
                    >
                      {t("agentGitHub.push.unblock")}
                    </Button>
                  </AlertActions>
                ) : null}
              </Alert>
            ) : null}
            <RowList variant="joined">
              <SettingRow
                title={t("agentGitHub.base")}
                badge={
                  push.blocked ? (
                    <Badge variant="amber">
                      {t("agentGitHub.push.blockedState")}
                    </Badge>
                  ) : undefined
                }
                description={t("agentGitHub.baseHint")}
                actions={
                  <Text as="div" variant="meta">
                    {t("agentGitHub.baseState")}
                  </Text>
                }
              />
              {FEATURES.map((feature) => {
                // A server from before a switch answers no option for it.
                const option = data.options.features[feature] ?? {
                  available: false,
                  reason: null,
                };
                const on = settings.features[feature] ?? false;
                // GitHub refuses a review where the reviewer App is not installed.
                const uninstalled =
                  feature === "review" && option.available
                    ? data.options.repositories
                        .filter(
                          (repository) =>
                            settings.repositories.includes(repository.id) &&
                            repository.installed.reviewer === false,
                        )
                        .map(
                          (repository) =>
                            repository.repository ?? repository.url,
                        )
                    : [];
                return (
                  <SettingRow
                    key={feature}
                    title={t(`agentGitHub.feature.${feature}`)}
                    badge={
                      uninstalled.length > 0 ? (
                        <Badge variant="amber">
                          {t("agentGitHub.appNotInstalled")}
                        </Badge>
                      ) : undefined
                    }
                    // A locked feature shows why in place of its hint, so
                    // every row keeps one detail line.
                    description={
                      option.reason ? (
                        <>
                          {t(`agentGitHub.featureReason.${option.reason}`)}{" "}
                          {admin && option.reason === "app_permission_missing"
                            ? `${t("agentGitHub.appPermissionNext")} `
                            : null}
                          {option.reason === "github_host_unsupported"
                            ? null
                            : next}
                        </>
                      ) : uninstalled.length > 0 ? (
                        <>
                          {t("agentGitHub.reviewerNotInstalled", {
                            repositories: uninstalled.join(", "),
                          })}{" "}
                          {next}
                        </>
                      ) : (
                        t(`agentGitHub.feature.${feature}Hint`)
                      )
                    }
                    meta={refusalAt(feature)}
                    status={onOff(on)}
                    control={
                      <Switch
                        aria-label={t(`agentGitHub.feature.${feature}`)}
                        checked={on}
                        disabled={!editable || (!option.available && !on)}
                        aria-disabled={save.isPending || undefined}
                        onCheckedChange={(checked) => {
                          if (
                            checked &&
                            (feature === "review" || feature === "merge")
                          )
                            ask(feature);
                          else if (
                            !checked &&
                            feature === "actions" &&
                            settings.actions_allow.length > 0
                          )
                            ask("actionsOff");
                          else change(turnFeature(feature, checked));
                        }}
                      />
                    }
                  />
                );
              })}
            </RowList>
            {settings.features.workflows && settings.features.actions ? (
              <Alert variant="amber">
                <AlertDescription>
                  {t("agentGitHub.workflowsActions")}
                </AlertDescription>
              </Alert>
            ) : null}
            <Text as="span" variant="meta">
              {t("agentGitHub.ceilingNote")} {settingsLink}
            </Text>
            {actionsOn ? (
              <div id={ALLOWLIST_ID} tabIndex={-1} className={FOCUS_TARGET}>
                <SettingsSection
                  titleAs="h3"
                  title={t("agentGitHub.section.allowlist")}
                  description={t("agentGitHub.allowlistHint")}
                  actions={
                    manages ? (
                      <Button
                        type="button"
                        size="sm"
                        aria-haspopup="dialog"
                        disabled={!editable}
                        onClick={() => setAdding(true)}
                      >
                        <Plus aria-hidden="true" strokeWidth={1.5} />
                        {t("agentGitHub.add")}
                      </Button>
                    ) : null
                  }
                >
                  {settings.actions_allow.length === 0 ? (
                    <EmptyState
                      framed
                      size="sm"
                      title={t("agentGitHub.allowlistEmpty")}
                    />
                  ) : (
                    <TableContainer
                      label={t("agentGitHub.section.allowlist")}
                      framed
                    >
                      <Table aria-label={t("agentGitHub.section.allowlist")}>
                        <TableHeader>
                          <TableRow>
                            <TableHead scope="col" ratio={1}>
                              {t("agentGitHub.table.workflow")}
                            </TableHead>
                            <TableHead
                              scope="col"
                              ratio={1}
                              className="max-md:hidden"
                            >
                              {t("agentGitHub.table.ref")}
                            </TableHead>
                            {manages ? (
                              <TableHead scope="col" variant="actions">
                                {t("agentGitHub.table.remove")}
                              </TableHead>
                            ) : null}
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {settings.actions_allow.map((entry) => {
                            const refText =
                              entry.ref === undefined
                                ? t("agentGitHub.refDefault")
                                : t("agentGitHub.refPattern", {
                                    ref: entry.ref,
                                  });
                            return (
                              <TableRow
                                key={`${entry.workflow}@${entry.ref ?? ""}`}
                              >
                                <TableCell className="whitespace-normal py-2">
                                  <div className="flex min-w-0 flex-col gap-1">
                                    <Code className="font-medium text-control [overflow-wrap:anywhere]">
                                      {entry.workflow}
                                    </Code>
                                    <Text
                                      as="span"
                                      variant="meta"
                                      className="md:hidden"
                                    >
                                      {refText}
                                    </Text>
                                  </div>
                                </TableCell>
                                <TableCell className="whitespace-normal max-md:hidden">
                                  <Text
                                    as="span"
                                    variant="sub"
                                    className="[overflow-wrap:anywhere]"
                                  >
                                    {refText}
                                  </Text>
                                </TableCell>
                                {manages ? (
                                  <TableCell variant="actions">
                                    <RowAction
                                      disabled={!editable}
                                      aria-disabled={
                                        save.isPending || undefined
                                      }
                                      aria-label={t("agentGitHub.removeLabel", {
                                        workflow: entry.workflow,
                                      })}
                                      onClick={() => {
                                        if (save.isPending) return;
                                        // The row and this button go at once.
                                        document
                                          .getElementById(ALLOWLIST_ID)
                                          ?.focus({ preventScroll: true });
                                        change({
                                          at: "allowlist",
                                          to: (held) => ({
                                            ...held,
                                            actions_allow:
                                              held.actions_allow.filter(
                                                (one) => !sameEntry(one, entry),
                                              ),
                                          }),
                                        });
                                      }}
                                    >
                                      {t("agentGitHub.remove")}
                                    </RowAction>
                                  </TableCell>
                                ) : null}
                              </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    </TableContainer>
                  )}
                  {refusalAt("allowlist")}
                  <Alert>
                    <AlertDescription>
                      {t("agentGitHub.allowlistNote")}
                    </AlertDescription>
                  </Alert>
                </SettingsSection>
                <AllowAddDialog
                  open={adding}
                  onOpenChange={setAdding}
                  entries={settings.actions_allow}
                  onAdd={(entry) =>
                    change({
                      at: "allowlist",
                      to: (held) => ({
                        ...held,
                        actions_allow: [
                          ...held.actions_allow.filter(
                            (one) => !sameEntry(one, entry),
                          ),
                          entry,
                        ],
                      }),
                    })
                  }
                />
              </div>
            ) : null}
          </SettingsSection>
        </div>
      ) : null}

      <Activity agentId={agentId} detail={detail} />

      {manages && data.enabled ? (
        <DangerZone
          id={SECTION.danger}
          tabIndex={-1}
          className={FOCUS_TARGET}
          title={t("workspace.danger")}
        >
          <DangerZoneRow
            stackOnPhone
            title={t("agentGitHub.disableRow")}
            description={t("agentGitHub.enabledHint")}
            actionLabel={t("agentGitHub.disableConfirm")}
            disabled={enabled.update.isPending}
            onAction={() => enabled.setConfirming(true)}
          />
        </DangerZone>
      ) : null}
      {enabled.update.error && !enabled.confirming && data.enabled ? (
        <FieldError>{failure(enabled.update.error, t)}</FieldError>
      ) : null}
      <ConfirmDialog
        open={enabled.confirming}
        onOpenChange={enabled.setConfirming}
        title={t("agentGitHub.disableTitle")}
        consequence={t("agentGitHub.disableBody")}
        confirmLabel={t("agentGitHub.disableConfirm")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        busy={enabled.update.isPending}
        onConfirm={() => enabled.update.mutate(false)}
      >
        {enabled.update.error ? (
          <FieldError>{failure(enabled.update.error, t)}</FieldError>
        ) : null}
      </ConfirmDialog>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t(CONFIRM_TEXT[asked].title)}
        consequence={t(CONFIRM_TEXT[asked].body, {
          count: base?.actions_allow.length ?? 0,
        })}
        confirmLabel={t(CONFIRM_TEXT[asked].label)}
        cancelLabel={t("common.cancel")}
        busy={save.isPending}
        // A refusal shows where the change was made.
        onConfirm={() =>
          save.mutate(CONFIRM[asked], { onSettled: () => setConfirming(false) })
        }
        // [Unblock] goes with the block.
        fallbackFocus={() => document.getElementById(SECTION.features)}
      />
    </>
  );
}

const SECTION_LABEL = {
  github: "agentGitHub.section.github",
  repositories: "agentGitHub.section.repositories",
  features: "agentGitHub.section.features",
  activity: "agentGitHub.section.activity",
  danger: "workspace.danger",
} as const satisfies Record<SectionKey, MessageKey>;

export default function GitHubTab({
  detail,
}: {
  readonly detail: AgentDetail;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const { notify, toast } = useToast();
  const agentId = detail.agent.id;
  const github = useQuery(agentGitHubQuery(client, agentId));
  const [keys, setKeys] = useState<readonly SectionKey[]>([
    "github",
    "activity",
  ]);
  const sectionKeys = useRef((next: readonly SectionKey[]) =>
    setKeys((held) => (held.join() === next.join() ? held : next)),
  ).current;

  if (github.isPending) {
    return (
      <div className="flex min-h-96 flex-col gap-6" aria-busy="true">
        <Skeleton className="h-10 w-64" label={t("status.loading.title")} />
        <Skeleton className="h-32 w-full" decorative />
        <Skeleton className="h-40 w-full" decorative />
      </div>
    );
  }
  if (github.data === undefined) {
    return (
      <LoadFailure error={github.error} onRetry={() => void github.refetch()} />
    );
  }
  const item = (key: SectionKey) => ({
    id: SECTION[key],
    label: t(SECTION_LABEL[key]),
  });
  return (
    <>
      <SectionNavLayout
        label={t("integrations.sectionNav")}
        groups={[
          { items: keys.filter((k) => !MANAGE_KEYS.includes(k)).map(item) },
          {
            label: t("agentGitHub.manage"),
            items: keys.filter((k) => MANAGE_KEYS.includes(k)).map(item),
          },
        ]}
      >
        {github.error ? (
          <LoadFailure
            error={github.error}
            kept
            onRetry={() => void github.refetch()}
          />
        ) : null}
        <GitHubSettings
          agentId={agentId}
          detail={detail}
          data={github.data}
          notify={notify}
          sectionKeys={sectionKeys}
        />
      </SectionNavLayout>
      {toast}
    </>
  );
}
