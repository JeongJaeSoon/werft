import { queryOptions, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ApiClient, unwrap } from "@werft-ai/client";
import type { SettingsTodoItem } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  buttonVariants,
  Code,
  Field,
  FieldDescription,
  FieldLabel,
  Input,
  ItemCount,
  SettingRow,
  SettingsSection,
} from "@werft-ai/ui";
import { type Ref, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { refusalText } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { useScreenWrite } from "../components/screen-write.ts";
import { useNotify } from "../components/toast.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { workspaceSecretsQuery } from "./secrets-data.ts";
import { FormDialog, SecretInput } from "./settings-entries.tsx";
import { useApiAddressText } from "./settings-transfer-values.ts";

const todoKey = (client: ApiClient) => scopedKey(client, "settings-todo");

/** What is here and waits for a person, whenever it was imported. */
export const settingsTodoQuery = (client: ApiClient) =>
  queryOptions({
    queryKey: todoKey(client),
    queryFn: () => unwrap(client.GET("/v1/installation/settings/todo")),
    retry: false,
    // A key entered on another screen is off the list on the way back.
    staleTime: 0,
  });

export const TODO_ID = "settings-transfer-todo";

/** Every imported entry nothing uses yet, each with the way to finish it. */
export function TodoSection({
  items,
  last4,
  titleRef,
  onSaved,
}: {
  readonly items: readonly SettingsTodoItem[];
  /** Of the key where the file came from, by `<kind>:<id>`. */
  readonly last4: ReadonlyMap<string, string>;
  readonly titleRef: Ref<HTMLHeadingElement>;
  /** An entry's key is saved, and its row is about to go. */
  readonly onSaved: () => void;
}) {
  const { t } = useI18n();
  const apiText = useApiAddressText();
  const [entering, setEntering] = useState<{
    readonly item: SettingsTodoItem;
    readonly opener: HTMLElement;
  } | null>(null);
  const close = () => setEntering(null);
  const EntryDialog =
    entering?.item.kind === "repository" ? PrivateKeyDialog : ApiKeyDialog;
  return (
    <SettingsSection
      id={TODO_ID}
      tabIndex={-1}
      className="scroll-mt-4"
      title={t("settingsTransfer.todo")}
      titleRef={titleRef}
      badge={<ItemCount count={items.length} countLabel={undefined} />}
      description={t("settingsTransfer.todo.hint")}
      rows={items.map((item) => {
        const was = last4.get(`${item.kind}:${item.id}`);
        return (
          <SettingRow
            key={`${item.kind}:${item.id}`}
            title={<Code className="wrap-anywhere">{item.id}</Code>}
            description={[
              t(`settingsTransfer.kind.${item.kind}`),
              item.address,
              apiText(item),
              t(`settingsTransfer.need.${item.need}`),
              was === undefined
                ? null
                : t("settingsTransfer.todo.lastFour", { last4: was }),
            ]
              .filter((part) => part !== null)
              .join(" · ")}
            actions={
              <Way
                item={item}
                onEnter={(opener) => setEntering({ item, opener })}
              />
            }
          />
        );
      })}
    >
      {entering === null ? null : (
        <EntryDialog
          id={entering.item.id}
          api={apiText(entering.item)}
          opener={entering.opener}
          onClose={close}
          onSaved={() => {
            close();
            onSaved();
          }}
        />
      )}
    </SettingsSection>
  );
}

/** Where an entry is finished: its own screen, or a dialog here if it has none. */
function Way({
  item,
  onEnter,
}: {
  readonly item: SettingsTodoItem;
  readonly onEnter: (opener: HTMLElement) => void;
}) {
  const { t } = useI18n();
  const named = (action: string) =>
    t("settingsTransfer.todo.for", { id: item.id, action });
  if (item.kind === "connection" || item.kind === "mcp_server") {
    const action = t(
      item.kind === "connection"
        ? "settingsTransfer.todo.goKey"
        : "settingsTransfer.todo.goConnect",
    );
    return (
      <Link
        to={
          item.kind === "connection"
            ? "/settings/workspace/model-connections"
            : "/settings/workspace/mcp-servers"
        }
        className={buttonVariants({ variant: "outline" })}
        aria-label={named(action)}
      >
        {action}
      </Link>
    );
  }
  const action = t(
    item.need === "private_key"
      ? "settingsTransfer.todo.enterPrivateKey"
      : "settingsTransfer.todo.enterKey",
  );
  return (
    <Button
      type="button"
      variant="outline"
      aria-label={named(action)}
      onClick={(event) => onEnter(event.currentTarget)}
    >
      {action}
    </Button>
  );
}

interface KeyDialogProps {
  readonly id: string;
  /** Where requests signed with the key go, in words. */
  readonly api: string | null;
  readonly opener: HTMLElement;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}

/** Saves one entry's key; `keep` puts it where the entry keeps it. */
function useKeyWrite<V>(
  { id, onSaved }: KeyDialogProps,
  keep: (client: ApiClient, value: V) => Promise<unknown>,
) {
  const { t } = useI18n();
  const notify = useNotify();
  const [error, setError] = useState<string | null>(null);
  const write = useScreenWrite(
    keep,
    {
      refusal: (_, refused, role) =>
        refused.code === "BAD_REQUEST"
          ? t("settingsTransfer.key.refused")
          : refused.code === "NOT_FOUND"
            ? t("settingsTransfer.key.gone")
            : refusalText(t, refused, "installation.settings.manage", role),
      reread: (client) => [
        todoKey(client),
        scopedKey(client, "workspace-api-connections"),
        scopedKey(client, "installation-settings"),
      ],
      after: "done",
    },
    {
      onDone: () => {
        notify(t("settingsTransfer.key.saved", { id }));
        onSaved();
      },
      onRefused: setError,
    },
  );
  return {
    error,
    pending: write.isPending,
    save: (value: V) => {
      setError(null);
      write.mutate(value);
    },
  };
}

/** Saves the private key of a repository's own GitHub App: its first, or a new one. */
export function PrivateKeyDialog({
  action,
  ...props
}: KeyDialogProps & {
  /** What the button that opened it says, where it is not the first key. */
  readonly action?: string;
}) {
  const { t } = useI18n();
  const [file, setFile] = useState<File | null>(null);
  const { error, pending, save } = useKeyWrite(
    props,
    async (client, file: File) =>
      unwrap(
        client.POST("/v1/installation/settings/repositories/{id}/credential", {
          params: { path: { id: props.id } },
          body: { value: await file.text() },
        }),
      ),
  );
  return (
    <FormDialog
      open
      onOpenChange={props.onClose}
      opener={props.opener}
      pending={pending}
      title={t("settingsTransfer.todo.for", {
        id: props.id,
        action: action ?? t("settingsTransfer.todo.enterPrivateKey"),
      })}
      description={
        props.api === null
          ? t("settingsTransfer.key.hint")
          : `${t("settingsTransfer.key.hint")} ${t("settingsTransfer.key.api", { api: props.api })}`
      }
      error={error}
      submitLabel={t("settingsTransfer.key.save")}
      pendingLabel={t("settingsTransfer.key.saving")}
      blocked={file === null}
      onSubmit={() => {
        if (file !== null) save(file);
      }}
    >
      <Field>
        <FieldLabel>{t("settingsTransfer.key.file")}</FieldLabel>
        <Input
          type="file"
          accept=".pem,application/x-pem-file"
          onChange={(event) => setFile(event.target.files?.[0] ?? null)}
        />
        <FieldDescription>
          {t("settingsTransfer.key.fileHint")}
        </FieldDescription>
      </Field>
    </FormDialog>
  );
}

/** One field for each value the connection sends. */
function ApiKeyDialog(props: KeyDialogProps) {
  const { t } = useI18n();
  const { client } = useWerft();
  const listed = useQuery(workspaceSecretsQuery(client));
  const connection = listed.data?.connections.find(
    ({ name }) => name === props.id,
  );
  const fields = (connection?.fields ?? []).flatMap(({ field_no, env_name }) =>
    field_no === undefined ? [] : [{ field_no, env_name }],
  );
  const { error, pending, save } = useKeyWrite(props, (api, form: FormData) =>
    unwrap(
      api.PUT("/v1/workspace/api-connections/{id}/key", {
        params: { path: { id: connection?.id ?? "" } },
        body: {
          fields: fields.map(({ field_no }) => ({
            field_no,
            value: String(form.get(`field-${field_no}`)),
          })),
        },
      }),
    ),
  );
  return (
    <FormDialog
      open
      onOpenChange={props.onClose}
      opener={props.opener}
      pending={pending}
      title={t("settingsTransfer.todo.for", {
        id: props.id,
        action: t("settingsTransfer.todo.enterKey"),
      })}
      description={t("settingsTransfer.key.hint")}
      error={
        error ??
        (listed.isSuccess && fields.length === 0
          ? t("settingsTransfer.key.gone")
          : null)
      }
      submitLabel={t("settingsTransfer.key.save")}
      pendingLabel={t("settingsTransfer.key.saving")}
      blocked={fields.length === 0}
      onSubmit={save}
    >
      {listed.isError ? (
        <LoadFailure
          error={listed.error}
          onRetry={() => void listed.refetch()}
        />
      ) : null}
      {fields.map(({ field_no, env_name }) => (
        <SecretInput
          key={field_no}
          name={`field-${field_no}`}
          label={env_name}
        />
      ))}
    </FormDialog>
  );
}
