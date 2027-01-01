import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import type { MemberView } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  Combobox,
  DangerZone,
  DangerZoneRow,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  focusBack,
  Input,
  RowAction,
  SettingRow,
  Text,
} from "@werft-ai/ui";
import {
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { memberPagesQuery, queryKeys } from "../api/queries.ts";
import { refusalText, useMe, useRole } from "../auth/guard.tsx";
import {
  PasswordLinkDoc,
  useIdentityProof,
} from "../components/identity-proof.tsx";
import { ReasonDialog } from "../components/reason-dialog.tsx";
import { SEARCH_MAX, SEARCH_SETTLE_MS } from "../components/search-term.ts";
import { useNotify } from "../components/toast.tsx";
import { errorKey, type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { useLeave } from "../services.tsx";
import {
  PASSWORD_FIRST,
  TRANSFER_FLOW_KEY,
  transferRefusalKey,
} from "./owner-transfer.ts";
import { sectionTarget } from "./section-target.ts";
import { FormDialog } from "./settings-entries.tsx";

/** What an owner can do to the whole workspace at once. */
export function WorkspaceDanger() {
  const { t } = useI18n();
  const zone = useRef<HTMLElement>(null);
  const owner = useMe()?.user?.primary_owner === true;
  return (
    <DangerZone
      {...sectionTarget("danger")}
      ref={zone}
      title={t("workspace.danger")}
    >
      <EmergencyStopRow landing={zone} />
      {owner ? <TransferRow landing={zone} /> : null}
      <TransferReturn landing={zone} />
    </DangerZone>
  );
}

/** Says what signing in again to hand the role on came to, once back. */
function TransferReturn({
  landing,
}: {
  readonly landing: RefObject<HTMLElement | null>;
}) {
  const { t } = useI18n();
  const notify = useNotify();
  const navigate = useNavigate();
  const came = useLocation({
    select: (location) => location.state.ownerTransfer,
  });
  const refused = came?.refused;
  const name = useMe()?.workspace_primary_owner?.display_name;
  // Said once: Back or a reload does not bring it over newer news.
  const forget = useCallback(
    () =>
      navigate({
        to: ".",
        replace: true,
        resetScroll: false,
        state: ({ ownerTransfer: _, ...rest }) => rest,
      }),
    [navigate],
  );
  useEffect(() => {
    if (!came || refused || !name) return;
    notify(t("workspace.transfer.done", { name }));
    void forget();
  }, [came, refused, name, notify, t, forget]);
  const { methods, provider } = useIdentityProof(refused !== undefined);
  return (
    <NoTransferDialog
      // Its text names the provider.
      refused={methods.isPending ? undefined : refused}
      provider={provider}
      onClose={() => void forget()}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        landing.current?.focus();
      }}
    />
  );
}

/** Why the role cannot be, or was not, handed on; closed without a reason. */
function NoTransferDialog({
  refused,
  provider,
  onClose,
  onCloseAutoFocus,
}: {
  readonly refused: MessageKey | undefined;
  readonly provider: string;
  readonly onClose: () => void;
  readonly onCloseAutoFocus: (event: Event) => void;
}) {
  const { t } = useI18n();
  return (
    <Dialog
      open={refused !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {refused ? (
        <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
          <DialogHeader>
            <DialogTitle>
              {t(
                refused === PASSWORD_FIRST
                  ? "loginMethods.passwordFirst"
                  : "workspace.transfer.refusedTitle",
              )}
            </DialogTitle>
            <DialogDescription>{t(refused, { provider })}</DialogDescription>
          </DialogHeader>
          {refused === PASSWORD_FIRST ? (
            <Text>
              <PasswordLinkDoc />
            </Text>
          ) : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {t("common.close")}
              </Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

function EmergencyStopRow({
  landing,
}: {
  readonly landing: RefObject<HTMLElement | null>;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const role = useRole();
  const notify = useNotify();
  const workspace = useMe()?.workspace;
  const stopped = workspace?.settings.kill_switch === true;
  // What was pressed: the dialog keeps it when a reread turns the row over.
  const [kind, setKind] = useState<"stop" | "resume" | null>(null);
  const stop = kind === "stop";
  return (
    <>
      {stopped ? (
        <SettingRow
          danger
          id="kill_switch"
          title={t("workspace.estop.stopped")}
          description={t("workspace.estop.stoppedHint")}
          actions={
            <RowAction onClick={() => setKind("resume")}>
              {t("agent.estop.resumeAction")}
            </RowAction>
          }
        />
      ) : (
        <DangerZoneRow
          id="kill_switch"
          title={t("setting.kill_switch.name")}
          description={t("workspace.estop.rowHint")}
          actionLabel={t("agent.estop.action")}
          disabled={workspace === undefined}
          onAction={() => setKind("stop")}
        />
      )}
      <ReasonDialog
        open={kind !== null}
        landing={landing}
        onClose={() => setKind(null)}
        onDone={notify}
        title={t(
          stop ? "setting.kill_switch.name" : "workspace.estop.resumeTitle",
        )}
        body={
          stop ? (
            <>
              <p>{t("workspace.estop.what")}</p>
              <p>{t("workspace.estop.new")}</p>
              <p>{t("workspace.estop.undo")}</p>
            </>
          ) : (
            <p>{t("workspace.estop.resumeBody")}</p>
          )
        }
        reasonHint={t("agent.estop.resumeReasonHint")}
        danger={stop}
        submitLabel={t(
          stop ? "agent.estop.action" : "agent.estop.resumeAction",
        )}
        pendingLabel={t(
          stop ? "agent.estop.submitting" : "agent.estop.resumeSubmitting",
        )}
        refusal={(error) =>
          error.code === "REVISION_CONFLICT"
            ? t("workspace.estop.already")
            : refusalText(t, error, "workspace.manage", role)
        }
        write={async (reason) => {
          const path = {
            params: { path: { id: workspace?.id ?? "" } },
            body: { reason },
          };
          if (stop) {
            const done = await unwrap(
              client.POST("/v1/workspaces/{id}/emergency-stop", path),
            );
            return t("workspace.estop.done", done.stopped);
          }
          await unwrap(client.POST("/v1/workspaces/{id}/reenable", path));
          return t("workspace.estop.resumed");
        }}
        reread={() => cache.invalidateQueries({ queryKey: queryKeys.me })}
      />
    </>
  );
}

function TransferRow({
  landing,
}: {
  readonly landing: RefObject<HTMLElement | null>;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const role = useRole();
  const notify = useNotify();
  const [held, leaveFor] = useLeave();
  const workspaceId = useMe()?.workspace?.id ?? "";
  const [open, setOpen] = useState(false);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [to, setTo] = useState<MemberView | null>(null);
  const [typed, setTyped] = useState("");
  const secret = useRef<HTMLInputElement>(null);
  // Read ahead of the press, which opens one of two dialogs by it.
  const { methods, byPassword, provider, needsPassword } = useIdentityProof();

  const signIn = useMutation<void, ApiError>({
    mutationFn: () =>
      leaveFor(async () => {
        const { authorization_url } = await unwrap(
          client.POST("/v1/auth/me/reauth/start", {
            body: {
              action: {
                kind: "transfer_primary_owner",
                user_id: to?.user_id ?? "",
              },
            },
          }),
        );
        try {
          sessionStorage.setItem(
            TRANSFER_FLOW_KEY,
            new URL(authorization_url).searchParams.get("state") ?? "",
          );
        } catch {
          // Without it a refused callback leads back to the login page.
        }
        return authorization_url;
      }),
    onError: () => {
      void methods.refetch();
      void cache.invalidateQueries({ queryKey: queryKeys.me });
    },
  });
  const transfer = useMutation<unknown, ApiError, string>({
    // The variables hold the password; keep it nowhere once the attempt ends.
    gcTime: 0,
    mutationFn: (current_password) =>
      unwrap(
        client.POST("/v1/workspaces/{id}/primary-owner", {
          params: { path: { id: workspaceId } },
          body: { user_id: to?.user_id ?? "", current_password },
        }),
      ),
    onSuccess: () => {
      notify(t("workspace.transfer.done", { name: to?.display_name ?? "" }));
      // The button leaves with the role: the focus goes to the zone.
      setOpener(landing.current);
      setOpen(false);
    },
    onError: () => {
      if (secret.current) secret.current.value = "";
    },
    onSettled: () => cache.invalidateQueries({ queryKey: queryKeys.me }),
  });
  const refusal = (error: ApiError) => {
    if (error.code === "FORBIDDEN") return t("workspace.transfer.wrong");
    if (error.code === "REVISION_CONFLICT") return t(transferRefusalKey(error));
    return refusalText(t, error, "workspace.manage", role);
  };
  const error = transfer.error
    ? refusal(transfer.error)
    : signIn.error
      ? t(transferRefusalKey(signIn.error))
      : methods.error
        ? t(errorKey((methods.error as ApiError).code))
        : null;

  return (
    <>
      <DangerZoneRow
        title={t("workspace.transfer.row")}
        description={t("workspace.transfer.rowHint")}
        actionLabel={t("workspace.transfer.action")}
        onAction={() => {
          transfer.reset();
          signIn.reset();
          setTo(null);
          setTyped("");
          setOpener(document.activeElement as HTMLElement | null);
          setOpen(true);
          void methods.refetch();
        }}
      />
      <NoTransferDialog
        refused={open && needsPassword ? PASSWORD_FIRST : undefined}
        provider={provider}
        onClose={() => setOpen(false)}
        onCloseAutoFocus={focusBack(opener)}
      />
      <FormDialog
        open={open && !needsPassword}
        onOpenChange={setOpen}
        opener={opener}
        pending={transfer.isPending || held}
        title={t("workspace.transfer.row")}
        description={
          <>
            {t("workspace.transfer.now")} {t("workspace.transfer.after")}{" "}
            {t("workspace.transfer.undo")}
          </>
        }
        error={error}
        submitLabel={t(
          byPassword === false
            ? "workspace.transfer.signInAction"
            : "workspace.transfer.action",
        )}
        pendingLabel={t(
          held ? "loginMethods.starting" : "workspace.transfer.pending",
        )}
        destructive
        blocked={
          byPassword === undefined || to === null || typed !== to.display_name
        }
        onSubmit={(form) =>
          byPassword
            ? transfer.mutate(String(form.get("current_password")))
            : signIn.mutate()
        }
      >
        <AdminPicker
          picked={to}
          onPick={(next) => {
            setTo(next);
            setTyped("");
          }}
        />
        {byPassword ? (
          <Field>
            <FieldLabel>{t("workspace.transfer.password")}</FieldLabel>
            <Input
              ref={secret}
              name="current_password"
              type="password"
              autoComplete="current-password"
              required
            />
          </Field>
        ) : byPassword === false ? (
          <div className="grid gap-2">
            <Text weight="medium">{t("workspace.transfer.signIn")}</Text>
            <Text variant="meta">{t("workspace.transfer.signInHint")}</Text>
          </div>
        ) : null}
        <Field>
          <FieldLabel>{t("workspace.transfer.type")}</FieldLabel>
          <Input
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            autoComplete="off"
            spellCheck={false}
            disabled={to === null}
            required
          />
          <FieldDescription>
            {to === null
              ? t("workspace.transfer.typeFirst")
              : t("workspace.transfer.typeHint", { name: to.display_name })}
          </FieldDescription>
        </Field>
      </FormDialog>
    </>
  );
}

/** One active owner other than the caller, found by name or email. */
function AdminPicker({
  picked,
  onPick,
}: {
  readonly picked: MemberView | null;
  readonly onPick: (member: MemberView | null) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const self = useMe()?.user?.id;
  const id = useId();
  const [term, setTerm] = useState("");
  const members = useInfiniteQuery(
    memberPagesQuery(client, term.trim() || undefined),
  );
  const admins =
    members.data?.pages
      .flatMap((page) => page.items)
      .filter(
        (member) =>
          member.role === "owner" &&
          member.disabled_at === null &&
          member.user_id !== self,
      ) ?? [];
  return (
    <Field>
      <FieldLabel htmlFor={id}>{t("workspace.transfer.to")}</FieldLabel>
      <Combobox
        id={id}
        options={admins.map((member) => ({
          value: member.user_id,
          label: member.display_name,
          description: member.email,
        }))}
        value={picked?.user_id ?? null}
        maxLength={SEARCH_MAX}
        filter="none"
        onQueryChange={setTerm}
        debounceMs={SEARCH_SETTLE_MS}
        hasMore={members.hasNextPage}
        onLoadMore={() => void members.fetchNextPage()}
        onValueChange={(value) =>
          onPick(admins.find((member) => member.user_id === value) ?? null)
        }
        loading={members.isPending}
        loadingMessage={t("teams.pickLoading")}
        emptyMessage={t("workspace.transfer.noAdmin")}
        resultCountMessage={(count) => t("teams.pickCount", { count })}
      />
      <FieldDescription>{t("workspace.transfer.toHint")}</FieldDescription>
      {members.error ? (
        <FieldError>
          {refusalText(t, members.error as ApiError, "member.manage", role)}
        </FieldError>
      ) : null}
    </Field>
  );
}
