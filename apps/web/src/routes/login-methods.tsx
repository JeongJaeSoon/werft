import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { type ApiError, isApiError, unwrap } from "@werft-ai/client";
import type { ListMyLoginMethodsResponse } from "@werft-ai/contracts";
import { scopedKey } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  ConfirmDialog,
  EmptyState,
  Field,
  FieldLabel,
  formatTableDateTime,
  Input,
  RowLines,
  RowList,
  SettingsSection,
  StatusText,
  Text,
} from "@werft-ai/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { loginMethodsQuery, queryKeys } from "../api/queries.ts";
import { useHasPermission, useMe } from "../auth/guard.tsx";
import { useIsPrimaryOwner } from "../components/hidden-conversation.tsx";
import {
  PasswordLinkDoc,
  useIdentityProof,
} from "../components/identity-proof.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { reasonKey } from "../components/refusal.ts";
import { Action } from "../components/setting-action.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import {
  errorKey,
  type MessageKey,
  type Translate,
  useI18n,
} from "../i18n/i18n.tsx";
import { useLeave } from "../services.tsx";
import type { ReauthReason } from "./owner-transfer.ts";
import {
  CreatePasswordDialog,
  usePasswordCreated,
} from "./password-create.tsx";
import { FormDialog } from "./settings-entries.tsx";

// The hash of the links that open this section.
const SECTION_ID = "login-methods";

/**
 * The `state` of the link this tab left for the provider with, so the
 * callback of that flow, and of no other, comes back here when it fails.
 */
export const LINK_FLOW_KEY = "ap.loginMethodLink";

/** Marks the flow this tab is about to leave with; answers its address. */
export function leaveToLink(authorizationUrl: string): string {
  try {
    sessionStorage.setItem(
      LINK_FLOW_KEY,
      new URL(authorizationUrl).searchParams.get("state") ?? "",
    );
  } catch {
    // Without it a failed callback leads back to the login page.
  }
  return authorizationUrl;
}

/** Why a person's own confirmation led to no link, before leaving or after. */
export const LINK_REFUSALS: Readonly<
  Record<ReauthReason | "session_too_old", MessageKey>
> = {
  session_too_old: "loginMethods.reason.stale",
  login_time_missing: "loginMethods.confirm.stale",
  login_time_stale: "loginMethods.confirm.stale",
  other_account: "loginMethods.confirm.otherAccount",
  domain_not_allowed: "loginMethods.callback.domain",
  password_required: "workspace.transfer.passwordNow",
  method_unconfirmed: "loginMethods.callback.failed",
};

/** What a link came to, carried here by the provider callback. */
export interface LinkResult {
  readonly providerId: string;
  /** Absent for a link that went through. */
  readonly refused?: MessageKey;
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    readonly loginMethodLink?: LinkResult;
  }
}

type MyLoginMethod = ListMyLoginMethodsResponse["methods"][number];
type Linkable = ListMyLoginMethodsResponse["linkable"][number];

const REFUSALS: Readonly<Record<string, MessageKey>> = {
  session_too_old: "loginMethods.reason.stale",
  last_login_method: "loginMethods.reason.last",
  method_unconfirmed: "loginMethods.reason.unconfirmed",
  emergency_login: "loginMethods.reason.emergencyLogin",
};

/** A refused change: the server's reason first. */
const refusal = (t: Translate, error: ApiError) =>
  t(reasonKey(error, REFUSALS) ?? errorKey(error.code));

const nameOf = (t: Translate, method: MyLoginMethod) =>
  method.kind === "password"
    ? t("loginMethods.password")
    : (method.provider?.display_name ?? t("loginMethods.providerGone"));

function MethodRow({
  name,
  state,
  description,
  todo,
  action,
}: {
  readonly name: string;
  readonly state?: { readonly label: string; readonly on: boolean } | undefined;
  readonly description: ReactNode;
  readonly todo?: string | undefined;
  readonly action?: ReactNode;
}) {
  return (
    <li
      data-slot="login-method"
      className="flex min-h-[var(--werft-row-lines-min-height)] flex-wrap items-center gap-x-3 gap-y-2 px-[var(--werft-row-padding-x)] py-[var(--werft-list-row-padding-y)]"
    >
      <RowLines>
        <span className="flex flex-wrap items-center gap-2">
          <Text
            as="span"
            weight="medium"
            className="min-w-0 [overflow-wrap:anywhere]"
          >
            {name}
          </Text>
          {state ? (
            <StatusText
              status={state.on ? "done" : "idle"}
              className="text-description"
            >
              {state.label}
            </StatusText>
          ) : null}
        </span>
        <Text
          as="span"
          variant="meta"
          className="block [overflow-wrap:anywhere]"
        >
          {description}
        </Text>
        {todo ? (
          <Text as="span" className="block">
            {todo}
          </Text>
        ) : null}
      </RowLines>
      {action ? <div className="ml-auto">{action}</div> : null}
    </li>
  );
}

/**
 * The signed-in person's own ways to sign in: connecting a company login and
 * removing one. The server allows a change only from a session made in the
 * last ten minutes and says so in `can_change`.
 */
export function LoginMethods() {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const me = useMe();
  // The first password is an owner's to make, as the server judges.
  const makesPassword = useHasPermission("workspace.manage");
  const primaryOwner = useIsPrimaryOwner();
  const closed =
    useQuery(loginMethodsQuery(client)).data?.password === "emergency_only";
  // An owner's password still confirms it is them while it signs nobody in.
  const onlyConfirms = (method: MyLoginMethod) =>
    method.kind === "password" &&
    makesPassword &&
    !primaryOwner &&
    !method.usable;
  const [held, leaveFor] = useLeave();
  const queryClient = useQueryClient();
  const key = scopedKey(client, "my-login-methods");
  const { methods: list, byPassword, needsPassword } = useIdentityProof();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [removing, setRemoving] = useState<MyLoginMethod | null>(null);
  const [linking, setLinking] = useState<Linkable | null>(null);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const secret = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const { came: created, forget: forgetCreated } = usePasswordCreated();
  const [creating, setCreating] = useState(false);

  // Back from the provider. Read from the history entry and not from a mark
  // taken once: on its way in from the callback this screen mounts twice.
  // Said after the render, so the live region has a change to announce.
  const came = useLocation({
    select: (location) => location.state.loginMethodLink,
  });
  const refused = came?.refused;
  const linked = list.data?.methods.find(
    (method) => method.provider?.id === came?.providerId,
  );
  const linkedName = came && !refused ? linked?.provider?.display_name : null;
  const unconfirmed = linked?.confirmed === false;
  useEffect(() => {
    if (refused) setOutcome({ kind: "error", text: t(refused) });
    else if (linkedName)
      setOutcome({
        kind: "notice",
        text: t(
          unconfirmed
            ? "loginMethods.done.linkedUnconfirmed"
            : "loginMethods.done.linked",
          { name: linkedName },
        ),
      });
  }, [refused, linkedName, unconfirmed, t]);
  useEffect(() => {
    if (!created) return;
    setOutcome(
      created.refused
        ? { kind: "error", text: t(created.refused) }
        : { kind: "notice", text: t("loginMethods.create.done") },
    );
  }, [created, t]);
  // The entry stops saying it with the first thing the person does here, so
  // Back or a reload after that does not bring it over newer news.
  const acted = () => {
    setOutcome(null);
    forgetCreated();
    if (came)
      void navigate({
        to: ".",
        replace: true,
        resetScroll: false,
        state: ({ loginMethodLink: _, ...rest }) => rest,
      });
  };
  // A refusal is often news: the session grew old, a provider went off.
  const reread = () => queryClient.invalidateQueries({ queryKey: key });
  const refuse = (text: string) => {
    setOutcome({ kind: "error", text });
    void reread();
  };

  const link = useMutation<void, ApiError, string | null>({
    // The variables hold the password; keep it nowhere once the attempt ends.
    gcTime: 0,
    mutationFn: (current_password) =>
      leaveFor(async () => {
        const provider_id = linking?.id ?? "";
        const { authorization_url } = await unwrap(
          current_password === null
            ? client.POST("/v1/auth/me/reauth/start", {
                body: { action: { kind: "link_login_method", provider_id } },
              })
            : client.POST(
                "/v1/auth/me/login-methods/{provider_id}/link/start",
                {
                  params: { path: { provider_id } },
                  body: { current_password },
                },
              ),
        );
        return leaveToLink(authorization_url);
      }),
    onError: () => {
      if (secret.current) secret.current.value = "";
      void reread();
    },
  });
  const linkRefusal = (error: ApiError) => {
    if (error.code === "NOT_FOUND") return t("loginMethods.error.providerOff");
    const reason = reasonKey(error, LINK_REFUSALS);
    if (reason) return t(reason);
    return t(
      byPassword && error.code === "FORBIDDEN"
        ? "loginMethods.confirm.wrong"
        : errorKey(error.code),
    );
  };
  const unlink = useMutation<
    { readonly sessions_revoked: number },
    ApiError,
    MyLoginMethod
  >({
    mutationFn: (method) =>
      unwrap(
        client.DELETE("/v1/auth/me/login-methods/{id}", {
          params: { path: { id: method.id } },
        }),
      ),
    onSuccess: (answer, method) => {
      setOutcome({
        kind: "notice",
        text: t("loginMethods.done.unlinked", {
          name: nameOf(t, method),
          count: answer.sessions_revoked,
        }),
      });
      void reread();
      // Their photo may have gone with it, and the notice above tells of it.
      void queryClient.invalidateQueries({ queryKey: queryKeys.me });
    },
    onError: (error) =>
      refuse(
        isApiError(error, "NOT_FOUND")
          ? t("loginMethods.error.gone")
          : refusal(t, error),
      ),
    // The row the dialog was opened from may be gone or withheld by now: the
    // keyboard goes to the section it was in.
    onSettled: () => {
      setRemoving(null);
      document.getElementById(SECTION_ID)?.focus();
    },
  });
  const busy = held || unlink.isPending;
  // Signed in with one that is unconfirmed, a person removes that one alone.
  const unconfirmedHere =
    list.data?.methods.some(
      (method) => method.current && method.confirmed === false,
    ) ?? false;

  const rows = () => {
    if (!list.data) return null;
    const { methods, linkable, can_change: canChange } = list.data;
    const stale = canChange ? undefined : t("loginMethods.reason.stale");
    const usable = methods.filter((method) => method.usable);
    // The server refuses to remove the last way that works; so does this.
    const isLast = (method: MyLoginMethod) =>
      usable.every((other) => other.id === method.id);
    const withheld = (method: MyLoginMethod) => {
      if (unconfirmedHere && !method.current)
        return t("loginMethods.reason.unconfirmed");
      return isLast(method) ? t("loginMethods.reason.last") : undefined;
    };
    const passwordUse = (method: MyLoginMethod) => {
      if (onlyConfirms(method)) return t("loginMethods.passwordConfirms");
      if (!method.usable) return t("loginMethods.passwordClosed");
      return closed && primaryOwner
        ? t("loginMethods.passwordConfirmsAndEmergency")
        : null;
    };
    return (
      <RowList variant="joined" aria-label={t("loginMethods.section")}>
        {methods.map((method) => {
          const isPassword = method.kind === "password";
          return (
            <MethodRow
              key={method.id}
              name={nameOf(t, method)}
              state={
                onlyConfirms(method)
                  ? undefined
                  : {
                      on: method.usable,
                      label: t(
                        method.usable
                          ? isPassword
                            ? "loginMethods.state.inUse"
                            : "loginMethods.state.linked"
                          : "loginMethods.state.unusable",
                      ),
                    }
              }
              description={
                isPassword
                  ? passwordUse(method)
                  : [
                      method.email_at_link ?? method.issuer,
                      t("loginMethods.linkedAt", {
                        at: formatTableDateTime(method.created_at, locale, {
                          dateAlone: true,
                        }),
                      }),
                      method.confirmed === false &&
                        t("loginMethods.state.unconfirmed"),
                    ]
                      .filter(Boolean)
                      .join(" · ")
              }
              // Of the one in use, said above the list.
              todo={
                method.confirmed === false && !method.current
                  ? t("loginMethods.unconfirmed")
                  : undefined
              }
              action={
                <Action
                  label={t("loginMethods.unlink")}
                  name={t("loginMethods.unlinkNamed", {
                    name: nameOf(t, method),
                  })}
                  reason={stale ?? withheld(method)}
                  busy={busy}
                  onClick={() => {
                    acted();
                    setRemoving(method);
                  }}
                />
              }
            />
          );
        })}
        {byPassword || !makesPassword ? null : (
          <MethodRow
            name={t("loginMethods.password")}
            state={{ on: false, label: t("loginMethods.state.none") }}
            description={
              needsPassword ? (
                <>
                  {t("loginMethods.passwordFirstHint")} <PasswordLinkDoc />
                </>
              ) : (
                t("loginMethods.create.hint")
              )
            }
            action={
              needsPassword ? null : (
                <Action
                  label={t("loginMethods.create")}
                  name={t("loginMethods.create.title")}
                  reason={
                    unconfirmedHere
                      ? t("loginMethods.reason.unconfirmed")
                      : undefined
                  }
                  busy={busy}
                  onClick={() => {
                    acted();
                    setOpener(document.activeElement as HTMLElement | null);
                    setCreating(true);
                  }}
                />
              )
            }
          />
        )}
        {linkable.map((provider) => (
          <MethodRow
            key={provider.id}
            name={provider.display_name}
            state={{ on: false, label: t("loginMethods.state.notLinked") }}
            description={t("loginMethods.notLinkedHint")}
            action={
              <Action
                variant="default"
                label={t("loginMethods.link")}
                name={t("loginMethods.linkNamed", {
                  name: provider.display_name,
                })}
                reason={stale}
                busy={busy}
                onClick={() => {
                  acted();
                  link.reset();
                  setOpener(document.activeElement as HTMLElement | null);
                  setLinking(provider);
                }}
              />
            }
          />
        ))}
        {linkable.length === 0 &&
        methods.every((method) => method.kind === "password") ? (
          <li>
            <EmptyState
              title={t("loginMethods.none.title")}
              description={t("loginMethods.none.detail")}
            />
          </li>
        ) : null}
      </RowList>
    );
  };

  return (
    <SettingsSection
      id={SECTION_ID}
      tabIndex={-1}
      title={t("loginMethods.title")}
      description={t("loginMethods.sectionHint", {
        email: me?.user?.email ?? "",
      })}
    >
      <OutcomeLine outcome={outcome} live />
      {list.isPending ? (
        <StatusScreen kind="loading" />
      ) : list.error ? (
        isApiError(list.error, "FORBIDDEN") ? (
          <StatusScreen kind="forbidden" />
        ) : (
          <LoadFailure error={list.error} onRetry={() => void list.refetch()} />
        )
      ) : (
        <>
          {list.data.can_change ? null : (
            <Text as="p" role="status">
              {t("loginMethods.stale")}
            </Text>
          )}
          {/* Said here too: a phone shows no reason on a withheld button. */}
          {unconfirmedHere ? (
            <Text as="p">{t("loginMethods.reason.unconfirmed")}</Text>
          ) : null}
          {rows()}
        </>
      )}
      <FormDialog
        open={linking !== null}
        onOpenChange={(open) => {
          if (!open) setLinking(null);
        }}
        opener={opener}
        pending={held}
        title={t("loginMethods.linkNamed", {
          name: linking?.display_name ?? "",
        })}
        description={t(
          byPassword
            ? "loginMethods.confirm.password"
            : "loginMethods.confirm.signIn",
          { name: linking?.display_name ?? "" },
        )}
        error={link.error ? linkRefusal(link.error) : null}
        submitLabel={t(
          byPassword
            ? "loginMethods.confirm.passwordAction"
            : "loginMethods.confirm.signInAction",
        )}
        pendingLabel={t("loginMethods.starting")}
        onSubmit={(form) =>
          link.mutate(byPassword ? String(form.get("current_password")) : null)
        }
      >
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
        ) : null}
      </FormDialog>
      <CreatePasswordDialog
        open={creating}
        onClose={() => setCreating(false)}
        opener={opener}
        place="account"
        title={t("loginMethods.create.title")}
        description={t("loginMethods.create.description")}
        refused={undefined}
        onRefused={reread}
      />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={t(
          removing?.kind === "password"
            ? "loginMethods.unlinkTitle.password"
            : "loginMethods.unlinkTitle",
        )}
        consequence={[
          t(
            removing?.kind === "password"
              ? "loginMethods.unlinkConsequence.password"
              : "loginMethods.unlinkConsequence",
          ),
          ...(removing?.kind === "password" && makesPassword && closed
            ? [t("loginMethods.unlinkConsequence.confirms")]
            : []),
          ...(removing?.photo_source ? [t("loginMethods.unlinkPhoto")] : []),
          t("loginMethods.unlinkRemaining"),
        ].join(" ")}
        target={
          removing?.kind === "oidc"
            ? [nameOf(t, removing), removing.email_at_link]
                .filter(Boolean)
                .join(" · ")
            : undefined
        }
        confirmLabel={t("loginMethods.unlink")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        busy={unlink.isPending}
        onConfirm={() => {
          if (removing) unlink.mutate(removing);
        }}
      />
    </SettingsSection>
  );
}
