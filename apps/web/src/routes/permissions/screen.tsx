import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import { isApiError, unwrap } from "@werft-ai/client";
import type {
  PermissionPolicy,
  PermissionPolicySnapshot,
  PermissionPreview,
  WorkspacePermissions,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertActions,
  AlertDescription,
  Button,
  ConfirmDialog,
  Page,
  RefusalNote,
  RowMenu,
  RowMenuItem,
  Skeleton,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Text,
} from "@werft-ai/ui";
import { ArrowDownToLine, ArrowUpFromLine } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { meQuery, workspacePermissionsQuery } from "../../api/queries.ts";
import { useHasPermission } from "../../auth/guard.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { StatusScreen } from "../../components/status-screen.tsx";
import {
  activeTabOf,
  TAB_ROW,
  useActiveTabInView,
} from "../../components/tab-row.ts";
import { ToastProvider, useNotify } from "../../components/toast.tsx";
import { useOpened } from "../../components/window-steps.tsx";
import { useI18n } from "../../i18n/i18n.tsx";
import { MemberAccess, PermissionMatrix } from "./access.tsx";
import { Assignments } from "./assignments.tsx";
import { ExportDialog, ImportDialog } from "./documents.tsx";
import type { Pick } from "./entry.tsx";
import { failureText } from "./names.tsx";
import { Review } from "./review.tsx";
import { Roles } from "./roles.tsx";

export function WorkspacePermissionsScreen() {
  const { client } = useWerft();
  const { t } = useI18n();
  const allowed = useHasPermission("member.manage");
  const query = useQuery({
    ...workspacePermissionsQuery(client),
    enabled: allowed,
  });
  if (!allowed || isApiError(query.error, "FORBIDDEN"))
    return <StatusScreen kind="not-found" />;
  const failure = query.error && (
    <LoadFailure
      error={query.error}
      onRetry={() => void query.refetch()}
      kept={!!query.data}
    />
  );
  if (!query.data)
    return (
      <Page title={t("menu.roles")}>
        {failure || <Skeleton lines={6} label={t("status.loading.title")} />}
      </Page>
    );
  return (
    <ToastProvider dismissLabel={t("common.dismiss")}>
      <Editor
        key={query.data.policy.workspace_id}
        data={query.data}
        failure={failure}
      />
    </ToastProvider>
  );
}

/** The people this page showed of each team the policy gives something. */
const shownTeams = (data: WorkspacePermissions, policy: PermissionPolicy) =>
  data.teams.flatMap(({ id, member_ids }) =>
    member_ids &&
    policy.assignments.some(
      ({ target }) => target.kind === "team" && target.id === id,
    )
      ? [{ team_id: id, member_ids }]
      : [],
  );

const tabs = [
  ["matrix", "permissions.matrix"],
  ["edit", "permissions.edit"],
  ["assign", "permissions.assign"],
  ["effective", "permissions.effective"],
] as const;

function Editor({
  data,
  failure,
}: {
  readonly data: WorkspacePermissions;
  /** The latest read again failed; `data` is from before it. */
  readonly failure: ReactNode;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const notify = useNotify();
  const importOff = useId();
  // "roles:…", or the assigned "user:…" and "team:…".
  const opened = useOpened("entry");
  const [kind, id] = opened.id?.split(/:(.*)/s) ?? [];
  const [tab, setTab] = useState(
    kind === undefined ? "matrix" : kind === "roles" ? "edit" : "assign",
  );
  const definition: Pick = {
    id: kind === "roles" ? id : undefined,
    open: opened.open,
  };
  const setAssigned = (next: Pick) =>
    next.open && next.id !== undefined
      ? opened.show(next.id)
      : opened.setOpen(false);
  const setDefinition = (next: Pick) =>
    setAssigned({ ...next, id: next.id && `roles:${next.id}` });
  const [attempt, setAttempt] = useState(0);
  const [draft, setDraft] = useState<PermissionPolicySnapshot | null>(null);
  const [preview, setPreview] = useState<PermissionPreview | null>(null);
  /** An import, held to the revision it was opened over. */
  const [imported, setImported] = useState<{
    readonly revision: number;
    readonly text: string;
  } | null>(null);
  const [exporting, setExporting] = useState(false);
  const [resetting, setResetting] = useState(false);
  const importButton = useRef<HTMLButtonElement>(null);
  const exportButton = useRef<HTMLButtonElement>(null);
  const reviewTitle = useRef<HTMLHeadingElement>(null);
  const tabList = useActiveTabInView(tab);
  const problem = useRef<HTMLDivElement>(null);
  const key = workspacePermissionsQuery(client).queryKey;
  const policy = draft?.policy ?? data.policy;

  const review = useMutation({
    mutationFn: (body: {
      revision: number;
      document: string | PermissionPolicy;
    }) =>
      unwrap(
        client.POST("/v1/workspace/permissions/preview", { body }),
      ) as Promise<PermissionPreview>,
    onSuccess: (result) => {
      setPreview(result);
      setDraft({ revision: result.revision, policy: result.policy });
      setImported(null);
    },
  });
  const save = useMutation({
    mutationFn: ({ revision, policy }: PermissionPreview) =>
      unwrap(
        client.PUT("/v1/workspace/permissions", {
          body: { revision, policy, shown_teams: shownTeams(data, policy) },
        }),
      ),
    onSuccess: async (result) => {
      reset();
      notify(t("permissions.saved"));
      cache.setQueryData(key, { ...data, ...result });
      await Promise.all([
        cache.invalidateQueries({ queryKey: key }),
        cache.invalidateQueries(meQuery(client)),
      ]);
    },
  });
  const error = save.error ?? review.error;
  const held = draft?.revision ?? imported?.revision ?? data.revision;
  const stale =
    held !== data.revision || isApiError(error, "REVISION_CONFLICT");
  const pending = save.isPending || review.isPending;
  const unsaved = !!draft || !!imported?.text.trim();
  const leaving = useBlocker({
    shouldBlockFn: ({ current, next }) =>
      unsaved && current.pathname !== next.pathname,
    enableBeforeUnload: () => unsaved,
    withResolver: true,
  });

  // The buttons that opened and closed the review are gone once it does.
  const reviewing = preview !== null;
  const reviewed = useRef(reviewing);
  useEffect(() => {
    if (reviewed.current === reviewing) return;
    reviewed.current = reviewing;
    if (reviewing) reviewTitle.current?.focus();
    else activeTabOf(tabList)?.focus();
  }, [reviewing, tabList]);
  // The button that was pressed is off now, and far below the reason. Any
  // other refusal is said beside its button.
  useEffect(() => {
    if (stale) problem.current?.focus();
  }, [stale]);

  function reset() {
    setDraft(null);
    setPreview(null);
    setImported(null);
    setAttempt(0);
    review.reset();
    save.reset();
  }
  function update(policy: PermissionPolicy) {
    setDraft({ revision: held, policy });
    review.reset();
  }
  function startReview() {
    const nameless = policy.roles.find(({ name }) => !name.trim());
    if (nameless) {
      setAttempt(attempt + 1);
      setDefinition({ id: nameless.id, open: true });
      setTab("edit");
      return;
    }
    review.mutate({ revision: held, document: policy });
  }
  const props = { data, policy, update };
  return (
    <Page
      title={t("menu.roles")}
      actions={
        preview ? null : (
          <>
            {draft ? (
              <Text as="span" id={importOff} variant="sub">
                {t("permissions.importOff")}
              </Text>
            ) : null}
            <Button
              ref={exportButton}
              type="button"
              variant="outline"
              onClick={() => setExporting(true)}
            >
              <ArrowDownToLine aria-hidden="true" />
              {t("permissions.export")}
            </Button>
            <Button
              ref={importButton}
              type="button"
              variant="outline"
              disabled={!!draft}
              aria-describedby={draft ? importOff : undefined}
              onClick={() => setImported({ revision: data.revision, text: "" })}
            >
              <ArrowUpFromLine aria-hidden="true" />
              {t("permissions.import")}
            </Button>
          </>
        )
      }
      phoneActions={
        preview ? null : (
          <RowMenu label={t("agentSkills.actions")}>
            {(close) => (
              <>
                <RowMenuItem
                  onSelect={() => {
                    exportButton.current = close();
                    setExporting(true);
                  }}
                >
                  {t("permissions.export")}
                </RowMenuItem>
                <RowMenuItem
                  reason={draft ? t("permissions.importOff") : undefined}
                  onSelect={() => {
                    importButton.current = close();
                    setImported({ revision: data.revision, text: "" });
                  }}
                >
                  {t("permissions.import")}
                </RowMenuItem>
              </>
            )}
          </RowMenu>
        )
      }
    >
      <ConfirmDialog
        open={leaving.status === "blocked"}
        onOpenChange={(open) => {
          if (!open) leaving.reset?.();
        }}
        title={t("agents.flow.leaveTitle")}
        consequence={t("permissions.leaveConsequence")}
        confirmLabel={t("agents.flow.leave")}
        cancelLabel={t("agents.flow.stay")}
        tone="danger"
        onConfirm={() => leaving.proceed?.()}
      />
      <ConfirmDialog
        open={resetting}
        onOpenChange={setResetting}
        title={t("permissions.resetTitle")}
        consequence={t("permissions.resetBody")}
        confirmLabel={t("permissions.reset")}
        cancelLabel={t("permissions.keep")}
        tone="danger"
        onConfirm={() => {
          setResetting(false);
          reset();
        }}
        fallbackFocus={() => importButton.current}
      />
      <ImportDialog
        open={!!imported && !stale}
        onOpenChange={(open) => {
          if (open) return;
          setImported(null);
          review.reset();
        }}
        opener={importButton.current}
        text={imported?.text ?? ""}
        onText={(text) => {
          // A file may finish reading after the dialog closed.
          setImported((now) => now && { ...now, text });
          review.reset();
        }}
        pending={review.isPending}
        error={review.error ? failureText(t, review.error) : null}
        onReview={() =>
          review.mutate({ revision: held, document: imported?.text ?? "" })
        }
      />
      <ExportDialog
        open={exporting}
        onOpenChange={setExporting}
        opener={exportButton.current}
      />
      {failure}
      {stale ? (
        <Alert
          ref={problem}
          tabIndex={-1}
          variant="amber"
          role="alert"
          className="outline-none"
        >
          <AlertDescription>{t("permissions.stale")}</AlertDescription>
          <AlertActions>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                reset();
                void cache.invalidateQueries({ queryKey: key });
              }}
            >
              {t("permissions.load")}
            </Button>
          </AlertActions>
        </Alert>
      ) : null}
      {/* The column is a box inside: Chromium up to 158 gives a container query
          in a flex fieldset no height once the fieldset gains a child. */}
      <fieldset disabled={pending || stale} className="min-w-0">
        <div className="flex min-w-0 flex-col gap-6">
          {preview ? (
            <Review data={data} preview={preview} titleRef={reviewTitle} />
          ) : (
            <Tabs
              value={tab}
              onValueChange={setTab}
              className="gap-(--werft-space-tab-gap)"
            >
              <TabsList ref={tabList} variant="line" className={TAB_ROW}>
                {tabs.map(([id, label]) => (
                  <TabsTrigger key={id} value={id}>
                    {t(label)}
                  </TabsTrigger>
                ))}
              </TabsList>
              <TabsContent value="matrix">
                <PermissionMatrix matrix={data.matrix} />
              </TabsContent>
              <TabsContent value="edit">
                <Roles
                  {...props}
                  picked={definition}
                  onPick={setDefinition}
                  attempt={attempt}
                />
              </TabsContent>
              <TabsContent value="assign">
                <Assignments {...props} picked={opened} onPick={setAssigned} />
              </TabsContent>
              <TabsContent value="effective">
                <MemberAccess data={data} />
              </TabsContent>
            </Tabs>
          )}
          {draft ? (
            // Last and sticky, so it stays at the screen's foot while there is
            // something to save.
            <section
              aria-label={t(
                preview ? "permissions.review" : "permissions.pending",
              )}
              className="sticky bottom-(--werft-shell-foot) z-10 flex flex-wrap items-center justify-end gap-2 border-t bg-background py-3"
            >
              {preview ? (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setPreview(null);
                      save.reset();
                    }}
                  >
                    {t("permissions.keep")}
                  </Button>
                  <Button
                    type="button"
                    disabled={!preview.changes.length}
                    once={true}
                    busy={save.isPending && t("permissions.saving")}
                    onClick={() => save.mutate(preview)}
                  >
                    {t("permissions.save")}
                  </Button>
                  {save.error && !stale ? (
                    <RefusalNote>
                      {isApiError(save.error, "BAD_REQUEST") ||
                      isApiError(save.error, "FORBIDDEN")
                        ? failureText(t, save.error)
                        : t("permissions.saveFailed")}
                    </RefusalNote>
                  ) : null}
                </>
              ) : (
                <>
                  <output className="mr-auto">
                    {t("permissions.pending")}
                  </output>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setResetting(true)}
                  >
                    {t("permissions.reset")}
                  </Button>
                  <Button
                    type="button"
                    once={true}
                    busy={review.isPending && t("permissions.reviewing")}
                    onClick={startReview}
                  >
                    {t("permissions.review")}
                  </Button>
                  {review.error && !stale && !imported ? (
                    <RefusalNote>{failureText(t, review.error)}</RefusalNote>
                  ) : null}
                </>
              )}
            </section>
          ) : null}
        </div>
      </fieldset>
    </Page>
  );
}
