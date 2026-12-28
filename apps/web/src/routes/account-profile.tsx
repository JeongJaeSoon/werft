import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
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
  DialogTrigger,
  DisabledReason,
  Field,
  FieldLabel,
  Input,
  RefusalNote,
  RowAction,
  SettingRow,
  SettingsSection,
} from "@werft-ai/ui";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { useMe, useOwnRoleLabel } from "../auth/guard.tsx";
import { DISPLAY_NAME_MAX } from "../auth/limits.ts";
import { MyAvatar } from "../components/agent-avatar.tsx";
import { ToastProvider, useNotify } from "../components/toast.tsx";
import { errorKey, useI18n } from "../i18n/i18n.tsx";

// The hash of the links that open this section.
const SECTION_ID = "profile";

/**
 * What the workspace knows the signed-in person by. Only the name is theirs
 * to change here; the photo comes with a Google sign-in.
 */
export function AccountProfile() {
  const { t } = useI18n();
  return (
    <ToastProvider dismissLabel={t("common.dismiss")}>
      <ProfileSection />
    </ToastProvider>
  );
}

function ProfileSection() {
  const { t } = useI18n();
  const me = useMe();
  const role = useOwnRoleLabel();
  const user = me?.user;
  return (
    <SettingsSection
      id={SECTION_ID}
      tabIndex={-1}
      title={t("preferences.account")}
      rows={
        <>
          <SettingRow
            stackOnPhone
            title={t("preferences.name")}
            description={t("preferences.nameHint")}
            actions={
              <>
                <Value>{user?.display_name}</Value>
                {user ? <RenameDialog name={user.display_name} /> : null}
              </>
            }
          />
          <SettingRow
            stackOnPhone
            title={t("preferences.photo")}
            description={t("preferences.photoHint")}
            actions={<MyAvatar />}
          />
          <SettingRow
            stackOnPhone
            title={t("preferences.email")}
            actions={
              <Value>
                {user ? <span className="font-mono">{user.email}</span> : null}
              </Value>
            }
          />
          <SettingRow
            stackOnPhone
            title={t("preferences.role")}
            actions={<Value>{role}</Value>}
          />
          <SettingRow
            stackOnPhone
            title={t("preferences.workspace")}
            actions={<Value>{me?.workspace?.name}</Value>}
          />
        </>
      }
    />
  );
}

/** A row's value. A long one breaks instead of pushing the row's title out. */
function Value({ children }: { readonly children: ReactNode }) {
  const { t } = useI18n();
  return (
    <span className="text-control [overflow-wrap:anywhere] sm:max-w-96 sm:text-right">
      {children ?? t("sessions.none")}
    </span>
  );
}

function RenameDialog({ name: current }: { readonly name: string }) {
  const { t } = useI18n();
  const notify = useNotify();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(current);
  const refusedId = useId();
  const [fieldError, setFieldError] = useState<string>();
  const [error, setError] = useState<string>();

  const rename = useMutation<unknown, ApiError, string>({
    mutationFn: (display_name) =>
      unwrap(client.PATCH("/v1/auth/me", { body: { display_name } })),
    onSuccess: async (_, saved) => {
      setOpen(false);
      notify(t("preferences.nameSaved", { name: saved }));
      // The name is part of nearly every answer: members, teams, sessions.
      await queryClient.invalidateQueries();
    },
    onError: (failure) => {
      if (failure.code === "BAD_REQUEST") {
        setFieldError(t("preferences.nameRefused", { max: DISPLAY_NAME_MAX }));
      } else {
        setError(t(errorKey(failure.code)));
      }
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (rename.isPending) return;
    const next = name.trim();
    if (next === "") return;
    if (next === current) {
      setOpen(false);
    } else {
      setError(undefined);
      rename.mutate(next);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // Open until the request answers, so its answer lands in this opening.
        if (rename.isPending) return;
        setName(current);
        setFieldError(undefined);
        setError(undefined);
        setOpen(next);
      }}
    >
      {/* As the trigger, the button gets the focus back when the dialog closes. */}
      <DialogTrigger asChild>
        <RowAction aria-label={t("preferences.nameChangeLabel")}>
          {t("preferences.nameChange")}
        </RowAction>
      </DialogTrigger>
      <DialogContent>
        {/* noValidate: a refused name says why under its box. */}
        <form className="flex flex-col gap-4" noValidate onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{t("preferences.nameChangeLabel")}</DialogTitle>
            <DialogDescription>{t("preferences.nameHint")}</DialogDescription>
          </DialogHeader>
          <RefusalNote id={refusedId}>{fieldError ?? error}</RefusalNote>
          <Field>
            <FieldLabel>{t("preferences.name")}</FieldLabel>
            <Input
              name="display-name"
              required
              maxLength={DISPLAY_NAME_MAX}
              autoComplete="name"
              value={name}
              readOnly={rename.isPending}
              aria-invalid={fieldError ? true : undefined}
              aria-describedby={fieldError ? refusedId : undefined}
              onChange={(event) => {
                setFieldError(undefined);
                setName(event.target.value);
              }}
            />
          </Field>
          <DialogFooter>
            <DialogClose asChild>
              <Button
                type="button"
                variant="outline"
                aria-disabled={rename.isPending || undefined}
              >
                {t("common.cancel")}
              </Button>
            </DialogClose>
            <DisabledReason
              mode="control"
              reason={
                name.trim() === "" ? t("preferences.nameRequired") : undefined
              }
            >
              <Button
                type="submit"
                busy={rename.isPending && t("settings.saving")}
              >
                {t("settings.save")}
              </Button>
            </DisabledReason>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
