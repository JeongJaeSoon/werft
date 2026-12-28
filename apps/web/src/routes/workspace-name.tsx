import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  AuthMeResponse,
  RenameWorkspaceResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Field,
  FieldLabel,
  Input,
  RowAction,
  SettingRow,
  Text,
} from "@werft-ai/ui";
import { useState } from "react";
import { queryKeys } from "../api/queries.ts";
import { refusalText, useMe, useRole } from "../auth/guard.tsx";
import { WORKSPACE_NAME_MAX } from "../auth/limits.ts";
import { useNotify } from "../components/toast.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { FormDialog } from "./settings-entries.tsx";

/** The workspace's name, changed in a dialog. */
export function WorkspaceNameRow() {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const role = useRole();
  const notify = useNotify();
  const workspace = useMe()?.workspace;
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  // The name the person is replacing: a reread behind the open dialog must
  // not swap in one they have not seen. Null while the dialog is closed.
  const [replacing, setReplacing] = useState<string | null>(null);

  const rename = useMutation<RenameWorkspaceResponse, ApiError, string>({
    mutationFn: (name) =>
      unwrap(
        client.PATCH("/v1/workspaces/{id}", {
          params: { path: { id: workspace?.id ?? "" } },
          body: { name, expected_name: replacing ?? "" },
        }),
      ),
    onSuccess: async ({ name }) => {
      await cache.invalidateQueries({ queryKey: queryKeys.me });
      notify(t("workspace.rename.done", { name }));
      setReplacing(null);
    },
    onError: async (error) => {
      if (error.code !== "VERSION_MISMATCH") return;
      await cache.invalidateQueries({ queryKey: queryKeys.me });
      const now = cache.getQueryData<AuthMeResponse>(queryKeys.me);
      setReplacing((before) => now?.workspace?.name ?? before);
    },
  });
  const refusal = (error: ApiError) => {
    if (error.code === "VERSION_MISMATCH")
      return t("workspace.rename.stale", { name: replacing ?? "" });
    if (error.code === "BAD_REQUEST") return t("workspace.rename.invalid");
    return refusalText(t, error, "workspace.manage", role);
  };

  return (
    <>
      <SettingRow
        stackOnPhone
        title={t("workspace.name")}
        description={t("workspace.nameHint")}
        actions={
          <>
            <Text as="span" className="max-w-80 wrap-anywhere">
              {workspace?.name ?? ""}
            </Text>
            <RowAction
              aria-label={t("workspace.rename.title")}
              disabled={workspace === undefined}
              onClick={(event) => {
                rename.reset();
                setOpener(event.currentTarget);
                setReplacing(workspace?.name ?? "");
              }}
            >
              {t("workspace.rename.action")}
            </RowAction>
          </>
        }
      />
      <FormDialog
        open={replacing !== null}
        onOpenChange={() => setReplacing(null)}
        opener={opener}
        pending={rename.isPending}
        title={t("workspace.rename.title")}
        description={t("workspace.rename.hint")}
        error={rename.error ? refusal(rename.error) : null}
        submitLabel={t("workspace.rename.save")}
        pendingLabel={t("workspace.rename.saving")}
        onSubmit={(form) => rename.mutate(String(form.get("name")))}
      >
        <Field>
          <FieldLabel>{t("workspace.name")}</FieldLabel>
          <Input
            name="name"
            defaultValue={replacing ?? ""}
            maxLength={WORKSPACE_NAME_MAX}
            autoComplete="organization"
            required
          />
        </Field>
      </FormDialog>
    </>
  );
}
