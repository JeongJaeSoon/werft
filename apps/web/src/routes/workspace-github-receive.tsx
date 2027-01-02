import { useMutation } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type { GitHubApp } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DisabledReason,
  Field,
  FieldDescription,
  FieldLabel,
  focusBack,
  Link,
  RefusalNote,
  SettingInput,
  Text,
} from "@werft-ai/ui";
import { type FormEvent, type RefObject, useId, useState } from "react";
import { refusalText, useMe, useRole } from "../auth/guard.tsx";
import { AddressCode } from "../components/address-code.tsx";
import { reasonKey } from "../components/refusal.ts";
import { useI18n } from "../i18n/i18n.tsx";
import {
  appSettingsUrl,
  type NamedConnection,
} from "./github-permission-table.ts";

const REFUSALS = {
  app_shared: "github.receive.shared",
  webhook_url_unset: "github.webhook.unset",
  webhook_moved: "github.receive.moved",
  github_rejected: "github.receive.rejected",
  key_unreadable: "github.webhook.reason.keyUnreadable",
  url_refused: "github.webhook.reason.urlRefused",
  github_unreachable: "github.webhook.reason.githubUnreachable",
} as const;

// As the API takes it (putGitHubAppWebhookSecretRequestSchema); contracts are
// type-only in the web app.
const SECRET = /^[\x21-\x7e]{20,256}$/;

/** Whether the App's events could arrive at once here, and do not yet. */
export const receivesLate = (app: GitHubApp | undefined): boolean =>
  app?.webhook?.url != null && !app.webhook.secret_set;

/** Says so on the App's row, and opens the dialog. */
export function LateNote({
  app,
  name,
  onOpen,
}: {
  readonly app: GitHubApp | undefined;
  readonly name: string;
  readonly onOpen: (opener: HTMLElement) => void;
}) {
  const { t } = useI18n();
  if (!receivesLate(app)) return null;
  return (
    <Text variant="meta">
      {t("github.receive.late")}{" "}
      <Button
        type="button"
        variant="link"
        className="h-auto p-0 text-[length:inherit]"
        aria-haspopup="dialog"
        aria-label={t("github.receive.turnOnFor", { name })}
        onClick={(event) => onOpen(event.currentTarget)}
      >
        {t("github.receive.turnOn")}
      </Button>
    </Text>
  );
}

/**
 * Has GitHub send an App's events here at once: Werft makes the webhook
 * secret and sets it on GitHub, or an owner enters the one GitHub has. An App
 * of several workspaces has one secret between them, so it is only entered.
 */
export function ReceiveDialog({
  target,
  opener,
  fallback,
  onClose,
  onSaved,
}: {
  /** Null: closed. */
  readonly target: {
    readonly connection: NamedConnection;
    readonly webhook: NonNullable<GitHubApp["webhook"]>;
  } | null;
  readonly opener: HTMLElement | null;
  /** Takes the focus when the opener has gone: its row no longer says late. */
  readonly fallback: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}) {
  const [running, setRunning] = useState(false);
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open && !running) onClose();
      }}
    >
      <DialogContent
        className="sm:max-w-[32rem]"
        onCloseAutoFocus={(event) =>
          focusBack(opener?.isConnected ? opener : fallback.current)(event)
        }
      >
        {target ? (
          <Receive {...target} onSaved={onSaved} onRunning={setRunning} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function Receive({
  connection,
  webhook,
  onSaved,
  onRunning,
}: {
  readonly connection: NamedConnection;
  readonly webhook: NonNullable<GitHubApp["webhook"]>;
  readonly onSaved: () => void;
  readonly onRunning: (running: boolean) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const workspaceId = useMe()?.workspace?.id ?? "";
  // As it was when the window opened: saving turns it on behind the window.
  const [renewing] = useState(webhook.secret_set);
  const [byHand, setByHand] = useState(webhook.shared === true);
  const [entered, setEntered] = useState("");
  const [refused, setRefused] = useState<string | null>(null);
  const ids = { field: useId(), hint: useId() };
  const name = connection.name;
  const save = useMutation<unknown, ApiError, string | null>({
    gcTime: 0,
    mutationFn: (typed) => {
      const params = {
        path: { id: workspaceId, role: connection.connection_id },
      };
      const path = "/v1/workspaces/{id}/github-apps/{role}/webhook-secret";
      return typed === null
        ? unwrap(client.POST(path, { params }))
        : unwrap(client.PUT(path, { params, body: { secret: typed } }));
    },
    onMutate: () => {
      setRefused(null);
      onRunning(true);
    },
    onSuccess: () => {
      setEntered("");
      onSaved();
    },
    onError: (error) => {
      const known = reasonKey(error, REFUSALS);
      setRefused(
        known ? t(known) : refusalText(t, error, "workspace.manage", role),
      );
    },
    onSettled: () => onRunning(false),
  });
  const settings = (
    <Link
      href={appSettingsUrl(connection) ?? connection.html_url}
      target="_blank"
      newTabLabel={t("github.newTab")}
      className="w-fit"
    >
      {t("github.receive.openApp")}
    </Link>
  );
  if (save.isSuccess) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>{t("github.receive.done", { name })}</DialogTitle>
          <DialogDescription>{t("github.receive.check")}</DialogDescription>
        </DialogHeader>
        {settings}
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button">{t("common.close")}</Button>
          </DialogClose>
        </DialogFooter>
      </>
    );
  }
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (save.isPending || (byHand && !SECRET.test(entered))) return;
    save.mutate(byHand ? entered : null);
  };
  return (
    <form className="contents" noValidate onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>
          {t(renewing ? "github.receive.renewTitle" : "github.receive.title", {
            name,
          })}
        </DialogTitle>
        <DialogDescription>
          {t(
            byHand
              ? webhook.shared
                ? "github.receive.shared"
                : "github.receive.manualHint"
              : renewing
                ? "github.receive.renewHint"
                : "github.receive.hint",
          )}
        </DialogDescription>
      </DialogHeader>
      {byHand ? (
        <>
          <div className="flex min-w-0 flex-col gap-1">
            <Text variant="sub">{t("github.receive.url")}</Text>
            <AddressCode address={webhook.url ?? ""} />
          </div>
          <Field>
            <FieldLabel htmlFor={ids.field}>
              {t("github.receive.field")}
            </FieldLabel>
            <SettingInput
              kind="secret"
              id={ids.field}
              autoComplete="new-password"
              autoFocus
              value={entered}
              onChange={(event) => setEntered(event.currentTarget.value)}
              aria-describedby={ids.hint}
            />
            <FieldDescription id={ids.hint}>
              {t("github.receive.fieldHint")}
            </FieldDescription>
          </Field>
          {settings}
        </>
      ) : (
        <Text variant="sub">{t("github.receive.other")}</Text>
      )}
      <RefusalNote>{refused}</RefusalNote>
      {webhook.shared ? null : (
        <Button
          type="button"
          variant="link"
          className="h-auto w-fit p-0"
          aria-disabled={save.isPending || undefined}
          onClick={() => {
            if (save.isPending) return;
            setRefused(null);
            setEntered("");
            setByHand(!byHand);
          }}
        >
          {t(byHand ? "github.receive.auto" : "github.receive.manual")}
        </Button>
      )}
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="ghost">
            {t("common.cancel")}
          </Button>
        </DialogClose>
        <DisabledReason
          mode="control"
          reason={
            byHand && !SECRET.test(entered)
              ? t("github.receive.short")
              : undefined
          }
        >
          <Button
            type="submit"
            busy={
              save.isPending &&
              t(byHand ? "settings.saving" : "github.receive.busy")
            }
          >
            {t(
              byHand
                ? "github.webhook.save"
                : renewing
                  ? "github.receive.renewOk"
                  : "github.receive.turnOn",
            )}
          </Button>
        </DisabledReason>
      </DialogFooter>
    </form>
  );
}
