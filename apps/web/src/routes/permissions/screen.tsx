import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isApiError, unwrap } from "@werft-ai/client";
import type {
  EffectivePermissions,
  PermissionPolicy,
  PermissionPolicySnapshot,
  PermissionPreview,
  WorkspacePermissions,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  NativeSelect,
  Page,
  SettingsSection,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from "@werft-ai/ui";
import { ArrowDownToLine, ArrowUpFromLine } from "lucide-react";
import { useState } from "react";
import { queryKeys, scopedKey } from "../../api/queries.ts";
import { useHasPermission } from "../../auth/guard.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { StatusScreen } from "../../components/status-screen.tsx";
import { errorKey, useI18n } from "../../i18n/i18n.tsx";
import {
  Assignments,
  Changes,
  Definitions,
  EffectiveAccess,
  PermissionMatrix,
} from "./policy.tsx";

export function WorkspacePermissionsScreen() {
  const { client } = useWerft();
  const allowed = useHasPermission("member.manage");
  const query = useQuery({
    queryKey: scopedKey(client, "permissions"),
    queryFn: () =>
      unwrap(
        client.GET("/v1/workspace/permissions"),
      ) as Promise<WorkspacePermissions>,
    enabled: allowed,
    retry: false,
  });
  if (!allowed || isApiError(query.error, "FORBIDDEN"))
    return <StatusScreen kind="not-found" />;
  if (query.isPending) return <StatusScreen kind="loading" />;
  if (query.error)
    return (
      <LoadFailure error={query.error} onRetry={() => void query.refetch()} />
    );
  return <Editor key={query.data.policy.workspace_id} data={query.data} />;
}

function MemberAccess({ data }: { data: WorkspacePermissions }) {
  const { client } = useWerft();
  const { t } = useI18n();
  const [selected, select] = useState(data.users[0]?.id ?? "");
  const result = useQuery({
    queryKey: scopedKey(
      client,
      "permissions",
      "effective",
      data.revision,
      selected,
    ),
    queryFn: () =>
      unwrap(
        client.GET("/v1/members/{user_id}/permissions", {
          params: { path: { user_id: selected } },
        }),
      ) as Promise<EffectivePermissions>,
    retry: false,
    enabled: Boolean(selected),
  });
  return (
    <>
      <NativeSelect
        aria-label={t("permissions.user")}
        value={selected}
        onChange={(e) => select(e.target.value)}
      >
        {data.users.map((u) => (
          <option key={u.id} value={u.id}>
            {u.name} · {u.id.slice(-8)}
          </option>
        ))}
      </NativeSelect>
      {result.isPending ? (
        <StatusScreen kind="loading" />
      ) : result.error ? (
        <LoadFailure
          error={result.error}
          onRetry={() => void result.refetch()}
        />
      ) : result.data.revision !== data.revision ? (
        <p role="alert">{t("permissions.stale")}</p>
      ) : (
        <EffectiveAccess data={data} result={result.data} />
      )}
    </>
  );
}

const tabs = ["matrix", "edit", "assign", "effective"] as const;

function Editor({ data }: { data: WorkspacePermissions }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const [tab, setTab] = useState("matrix");
  const [draft, setDraft] = useState<PermissionPolicySnapshot | null>(null);
  const [stage, setStage] = useState<"import" | "export" | null>(null);
  const [documentText, setDocument] = useState("");
  const [preview, setPreview] = useState<PermissionPreview | null>(null);
  const [saved, setSaved] = useState(false);
  const key = scopedKey(client, "permissions");
  const policy = draft?.policy ?? data.policy;
  const revision = draft?.revision ?? data.revision;
  const review = useMutation({
    mutationFn: (document: string | PermissionPolicy) =>
      unwrap(
        client.POST("/v1/workspace/permissions/preview", {
          body: { revision, document },
        }),
      ) as Promise<PermissionPreview>,
    onSuccess: setPreview,
  });
  const save = useMutation({
    mutationFn: ({ revision, policy }: PermissionPreview) =>
      unwrap(
        client.PUT("/v1/workspace/permissions", { body: { revision, policy } }),
      ),
    onSuccess: async (result) => {
      reset();
      setSaved(true);
      cache.setQueryData(key, { ...data, ...result });
      await Promise.all([
        cache.invalidateQueries({ queryKey: key }),
        cache.invalidateQueries({ queryKey: queryKeys.me }),
      ]);
    },
  });
  const download = useMutation({
    mutationFn: (format: "json" | "yaml") =>
      unwrap(
        client.GET("/v1/workspace/permissions/export", {
          params: { query: { format } },
        }),
      ),
    onSuccess: ({ document: text }, format) => {
      const url = URL.createObjectURL(
        new Blob([text], { type: `application/${format}` }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = `permissions.${format}`;
      link.click();
      URL.revokeObjectURL(url);
      setStage(null);
    },
  });
  const error = save.error ?? review.error ?? download.error;
  const stale =
    revision !== data.revision ||
    (preview && preview.revision !== data.revision) ||
    isApiError(error, "REVISION_CONFLICT");
  const pending = save.isPending || review.isPending || download.isPending;
  function back() {
    setStage(null);
    setPreview(null);
    setDocument("");
    review.reset();
    save.reset();
    download.reset();
  }
  function reset() {
    back();
    setDraft(null);
    setSaved(false);
    if (stale) void cache.invalidateQueries({ queryKey: key });
  }
  function update(policy: PermissionPolicy) {
    setSaved(false);
    setDraft({ revision, policy });
    review.reset();
  }
  const props = { data, policy, update };
  return (
    <Page
      title={t("permissions.title")}
      description={t("permissions.description")}
      actions={
        !stage &&
        !preview && (
          <>
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => setStage("export")}
            >
              <ArrowDownToLine />
              {t("permissions.export")}
            </Button>
            <Button
              variant="outline"
              disabled={!!draft || pending}
              onClick={() => {
                setStage("import");
                setSaved(false);
                setDraft({ policy, revision });
              }}
            >
              <ArrowUpFromLine />
              {t("permissions.import")}
            </Button>
          </>
        )
      }
    >
      {saved && <output>{t("permissions.saved")}</output>}
      {stale ? (
        <div role="alert">
          <p>{t("permissions.stale")}</p>
          <Button onClick={reset}>{t("permissions.reset")}</Button>
        </div>
      ) : (
        error && (
          <p role="alert">
            {t(
              isApiError(error, "BAD_REQUEST")
                ? "permissions.invalid"
                : errorKey(isApiError(error) ? error.code : "UNKNOWN"),
            )}
          </p>
        )
      )}
      <fieldset
        disabled={pending || !!stale}
        className="flex min-w-0 flex-col gap-6"
      >
        {preview ? (
          <>
            <Changes before={data.policy} preview={preview} />
            <div className="flex gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  setPreview(null);
                  save.reset();
                }}
              >
                {t("common.cancel")}
              </Button>
              <Button
                disabled={!preview.changes.length}
                onClick={() => save.mutate(preview)}
              >
                {t("workspace.save")}
              </Button>
            </div>
          </>
        ) : stage ? (
          <SettingsSection
            title={t(`permissions.${stage}`)}
            description={
              stage === "import"
                ? t("permissions.replace")
                : t("permissions.savedAccess")
            }
          >
            {stage === "import" && (
              <Textarea
                rows={12}
                aria-label={t("permissions.document")}
                placeholder={t("permissions.document")}
                value={documentText}
                onChange={(e) => {
                  setDocument(e.target.value);
                  review.reset();
                }}
              />
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                onClick={stage === "import" ? reset : back}
              >
                {t("common.cancel")}
              </Button>
              {stage === "import" ? (
                <Button
                  disabled={!documentText.trim()}
                  onClick={() => review.mutate(documentText)}
                >
                  {t("permissions.review")}
                </Button>
              ) : (
                (["json", "yaml"] as const).map((format) => (
                  <Button key={format} onClick={() => download.mutate(format)}>
                    {format.toUpperCase()}
                  </Button>
                ))
              )}
            </div>
          </SettingsSection>
        ) : (
          <>
            <Tabs value={tab} onValueChange={setTab}>
              <div className="border-b">
                <TabsList
                  variant="line"
                  className="max-w-full flex-wrap justify-start gap-y-1"
                >
                  {tabs.map((id) => (
                    <TabsTrigger key={id} value={id}>
                      {t(`permissions.${id}`)}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </div>
              <TabsContent value="matrix">
                <PermissionMatrix matrix={data.matrix} />
              </TabsContent>
              <TabsContent value="edit">
                <Definitions {...props} />
              </TabsContent>
              <TabsContent value="assign">
                <Assignments {...props} />
              </TabsContent>
              <TabsContent value="effective">
                <MemberAccess data={data} />
              </TabsContent>
            </Tabs>
            {draft && (
              <div className="flex flex-wrap items-center gap-2">
                <output>{t("permissions.pending")}</output>
                <Button variant="outline" onClick={reset}>
                  {t("permissions.reset")}
                </Button>
                <Button onClick={() => review.mutate(policy)}>
                  {t("permissions.review")}
                </Button>
              </div>
            )}
          </>
        )}
      </fieldset>
    </Page>
  );
}
