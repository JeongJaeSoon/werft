import { queryOptions, useQuery } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { type ApiClient, type ApiError, unwrap } from "@werft-ai/client";
import type {
  DirectoryBrokenReason,
  DirectoryConnectRefusal,
  LoginDirectoryResponse,
  LoginDirectoryView,
  LoginProviderView,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Badge,
  Code,
  ConfirmDialog,
  CopyButton,
  DisabledReason,
  RefusalNote,
  SettingRow,
  SettingsSection,
  Skeleton,
  Switch,
  TableTime,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import { useEffect, useState } from "react";
import { queryKeysOf, scopedKey } from "../api/queries.ts";
import { MemberPhoto } from "../components/agent-avatar.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { reasonKey, reasonRefusal } from "../components/refusal.ts";
import { useScreenWrite } from "../components/screen-write.ts";
import { Action } from "../components/setting-action.tsx";
import { docsSiteUrl } from "../docs-site.ts";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { useLeave } from "../services.tsx";

/** The `state` this tab left for a Google administrator's consent with. */
export const DIRECTORY_FLOW_KEY = "ap.loginDirectory";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** What the consent this tab came back from ended in. */
    readonly loginDirectory?: { readonly refused?: MessageKey };
  }
}

const FIRST_CHECK_POLL_MS = 3_000;

/** Why a consent connected nothing. */
export function connectRefusalKey(error: ApiError): MessageKey {
  if (error.code === "BACKEND_UNAVAILABLE")
    return "loginDirectory.refused.unavailable";
  return (
    reasonKey(error, CONNECT_REFUSALS) ??
    "loginDirectory.refused.consent_not_proven"
  );
}

const CONNECT_REFUSALS: Readonly<Record<DirectoryConnectRefusal, MessageKey>> =
  {
    consent_not_proven: "loginDirectory.refused.consent_not_proven",
    permission_missing: "loginDirectory.refused.permission_missing",
    consent_not_lasting: "loginDirectory.refused.consent_not_lasting",
    not_an_administrator: "loginDirectory.refused.not_an_administrator",
    admin_api_off: "loginDirectory.refused.admin_api_off",
  };

const REFUSALS: Readonly<Record<string, MessageKey>> = {
  provider_off: "loginDirectory.providerOff",
  directory_people_changed: "loginDirectory.peopleChanged",
};

const STATE_BADGE = {
  on: ["green", "loginDirectory.state.on"],
  checking: ["gray", "loginDirectory.state.checking"],
  confirm: ["amber", "loginDirectory.state.confirm"],
  broken: ["amber", "loginDirectory.state.broken"],
} as const satisfies Record<LoginDirectoryView["state"], [string, MessageKey]>;

const BROKEN = {
  refused: "loginDirectory.google.refused",
  unreachable: "loginDirectory.google.unreachable",
} as const satisfies Record<DirectoryBrokenReason, MessageKey>;

const directoryKey = (client: ApiClient, id: string) =>
  scopedKey(client, "login-directory", id);

/**
 * Who has to connect an account elsewhere themselves once the provider is
 * deleted, read as its dialog opens.
 */
export const toConnectQuery = (client: ApiClient, id: string) =>
  queryOptions({
    queryKey: [...directoryKey(client, id), "to-connect"],
    queryFn: async () => {
      const read = (await unwrap(
        client.GET("/v1/login-providers/{id}/directory", {
          params: { path: { id } },
        }),
      )) as Partial<LoginDirectoryResponse>;
      // An older server does not say.
      return read.to_connect ?? [];
    },
    retry: false,
    gcTime: 0,
  });

/** What the delete dialog says of them; nothing where there is nobody. */
export function ToConnectOnceDeleted({
  people,
  unknown,
}: {
  readonly people: LoginDirectoryResponse["to_connect"];
  /** They could not be read. */
  readonly unknown: boolean;
}) {
  const { t } = useI18n();
  if (unknown) return <Text>{t("loginProviders.toConnect.unknown")}</Text>;
  if (people.length === 0) return null;
  return (
    <div
      className="flex flex-col gap-2 text-control leading-5"
      data-slot="to-connect"
    >
      <Text weight="medium">{t("loginProviders.toConnect.title")}</Text>
      <ul className="max-h-40 list-disc overflow-y-auto pl-5 [overflow-wrap:anywhere]">
        {people.map((person) => (
          <li key={person.user_id}>
            {t(
              person.stuck
                ? "loginProviders.toConnect.personStuck"
                : "loginProviders.toConnect.person",
              { name: person.display_name, email: person.email },
            )}
          </li>
        ))}
      </ul>
      <Text>{t("loginProviders.toConnect.how")}</Text>
      {people.some(({ stuck }) => stuck) ? (
        <Text weight="medium">{t("loginProviders.toConnect.first")}</Text>
      ) : null}
    </div>
  );
}

type Asking = "off" | "token" | "confirm" | null;

/** Whether people this provider turns off are turned off here too. */
export function AutomaticDeactivation({
  provider,
  on,
  withheld,
}: {
  readonly provider: LoginProviderView;
  /** The provider itself signs people in. */
  readonly on: boolean;
  readonly withheld: string | undefined;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const navigate = useNavigate();
  const [held, leaveFor] = useLeave();
  const name = provider.display_name;
  const id = { params: { path: { id: provider.id } } };
  const read = useQuery({
    queryKey: directoryKey(client, provider.id),
    queryFn: () =>
      unwrap(
        client.GET("/v1/login-providers/{id}/directory", id),
      ) as Promise<LoginDirectoryResponse>,
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.directory?.state === "checking" && FIRST_CHECK_POLL_MS,
  });
  const [asking, setAsking] = useState<Asking>(null);
  // Shown until this screen is left: the server has only its hash.
  const [token, setToken] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);

  // Back from Google, said once the live region is there to change.
  const came = useLocation({
    select: (location) => location.state.loginDirectory,
  });
  useEffect(() => {
    if (!came) return;
    setOutcome(
      came.refused
        ? { kind: "error", text: t(came.refused) }
        : { kind: "notice", text: t("loginDirectory.done.connected") },
    );
  }, [came, t]);
  const acted = () => {
    setOutcome(null);
    setDialogError(null);
    if (came)
      void navigate({
        to: ".",
        replace: true,
        resetScroll: false,
        state: ({ loginDirectory: _, ...rest }) => rest,
      });
  };
  const ask = (next: Asking) => {
    acted();
    setAsking(next);
  };

  const rules = {
    refusal: (translate, error, role) =>
      reasonRefusal(translate, error, REFUSALS, "login_method.manage", role),
    reread: (api) => [directoryKey(api, provider.id), queryKeysOf(api).members],
    after: "settled",
    // The answer to a new token is that token.
    gcTime: 0,
  } satisfies Parameters<typeof useScreenWrite>[1];
  const refused = (text: string) =>
    asking === null
      ? setOutcome({ kind: "error", text })
      : setDialogError(text);
  const make = useScreenWrite(
    (api, _: undefined) =>
      unwrap(api.POST("/v1/login-providers/{id}/directory/scim-token", id)),
    rules,
    {
      onDone: (made) => {
        setToken(made.token);
        setAsking(null);
      },
      onRefused: refused,
    },
  );
  const connect = useScreenWrite(
    (api, _: undefined) =>
      leaveFor(async () => {
        const { authorization_url } = await unwrap(
          api.POST("/v1/login-providers/{id}/directory/google/start", id),
        );
        sessionStorage.setItem(
          DIRECTORY_FLOW_KEY,
          new URL(authorization_url).searchParams.get("state") ?? "",
        );
        return authorization_url;
      }),
    rules,
    { onDone: () => {}, onRefused: refused },
  );
  const stop = useScreenWrite(
    (api, _: undefined) =>
      unwrap(api.DELETE("/v1/login-providers/{id}/directory", id)),
    rules,
    {
      onDone: () => {
        setToken(null);
        setAsking(null);
        setOutcome({ kind: "notice", text: t("loginDirectory.done.off") });
      },
      onRefused: refused,
    },
  );
  const agree = useScreenWrite(
    (api, user_ids: string[]) =>
      unwrap(
        api.POST("/v1/login-providers/{id}/directory/confirm", {
          ...id,
          body: { user_ids },
        }),
      ),
    rules,
    {
      onDone: (_, { length }) => {
        setAsking(null);
        setOutcome({
          kind: "notice",
          text: t("loginDirectory.done.confirmed", { count: length }),
        });
      },
      onRefused: refused,
    },
  );
  const busy =
    make.isPending || connect.isPending || stop.isPending || agree.isPending;

  const { kind, scim_url, directory } = read.data ?? {};
  const toConfirm = directory?.to_confirm ?? [];
  // What the first check found is asked about as soon as it is in.
  const asks = directory?.state === "confirm" && on && withheld === undefined;
  useEffect(() => {
    if (asks) setAsking("confirm");
  }, [asks]);

  const copy = (value: string, description: string) => (
    <CopyButton
      value={value}
      variant="outline"
      size="sm"
      label={t("loginProviders.copy")}
      description={description}
      copiedMessage={t("loginProviders.copied")}
      icon="copy"
      onResult={(ok) => {
        if (!ok)
          setOutcome({ kind: "error", text: t("loginProviders.copyFailed") });
      }}
    />
  );
  const at = (value: string) => <TableTime value={value} locale={locale} />;
  const row = t("loginDirectory.row", { name });
  const reason = withheld ?? (on ? undefined : t("loginDirectory.providerOff"));

  const scimRows = () => {
    const toggle = (
      <Switch
        aria-label={row}
        aria-disabled={busy || undefined}
        checked={Boolean(directory) && on}
        disabled={reason !== undefined}
        onCheckedChange={(next) => {
          if (busy) return;
          if (!next) return ask("off");
          acted();
          make.mutate(undefined);
        }}
      />
    );
    return (
      <>
        <SettingRow
          title={row}
          description={
            on
              ? directory
                ? undefined
                : t("loginDirectory.off")
              : t("loginDirectory.providerOff")
          }
          actions={
            reason === undefined ? (
              toggle
            ) : (
              <DisabledReason reason={reason} label={row}>
                {toggle}
              </DisabledReason>
            )
          }
        />
        {directory && on ? (
          <>
            <SettingRow
              title={t("loginDirectory.url")}
              meta={
                scim_url ? (
                  <Code className="max-w-full truncate" title={scim_url}>
                    {scim_url}
                  </Code>
                ) : (
                  t("loginProviders.redirectUriNone")
                )
              }
              actions={scim_url && copy(scim_url, t("loginDirectory.url"))}
            />
            <SettingRow
              title={t("loginDirectory.token")}
              meta={token && <Code className="wrap-anywhere">{token}</Code>}
              description={t(
                token ? "loginDirectory.tokenOnce" : "loginDirectory.tokenKept",
                { name },
              )}
              actions={
                token ? (
                  copy(token, t("loginDirectory.token"))
                ) : (
                  <Action
                    label={t("loginDirectory.tokenNew")}
                    reason={withheld}
                    busy={busy}
                    onClick={() => ask("token")}
                  />
                )
              }
            />
            <SettingRow
              title={t("loginDirectory.heard")}
              meta={
                directory.heard_at
                  ? at(directory.heard_at)
                  : t("loginDirectory.heardNone", { name })
              }
            />
          </>
        ) : null}
      </>
    );
  };

  const googleRows = () => {
    const connecting = (label: string) => (
      <Action
        label={label}
        working={connect.isPending && t("loginProviders.testStarting")}
        reason={reason}
        busy={busy || held}
        onClick={() => {
          acted();
          connect.mutate(undefined);
        }}
      />
    );
    if (!directory || !on)
      return (
        <SettingRow
          title={row}
          description={t(
            on ? "loginDirectory.google.off" : "loginDirectory.providerOff",
          )}
          actions={connecting(t("loginDirectory.google.connect"))}
        />
      );
    const { state, broken, heard_at } = directory;
    const [tone, said] = STATE_BADGE[state];
    return (
      <>
        <SettingRow
          title={row}
          badge={<Badge variant={tone}>{t(said)}</Badge>}
          actions={
            <>
              {broken ? connecting(t("loginDirectory.google.again")) : null}
              {state === "confirm" ? (
                <Action
                  label={t("loginDirectory.google.review")}
                  reason={withheld}
                  busy={busy}
                  onClick={() => ask("confirm")}
                />
              ) : null}
              <Action
                label={t("loginDirectory.google.disconnect")}
                reason={withheld}
                busy={busy}
                onClick={() => ask("off")}
              />
            </>
          }
        />
        <SettingRow
          title={t("loginDirectory.google.account")}
          meta={
            <span className="wrap-anywhere">{directory.account_email}</span>
          }
        />
        <SettingRow
          title={t("loginDirectory.google.checked")}
          meta={
            <>
              {heard_at
                ? at(heard_at)
                : broken
                  ? null
                  : t("loginDirectory.google.checking")}
              {broken ? (
                <Text variant="sub">{t(BROKEN[broken.reason])}</Text>
              ) : null}
            </>
          }
        />
      </>
    );
  };

  return (
    <SettingsSection
      title={t("loginDirectory.title")}
      description={t("loginDirectory.description", { name })}
      rows={
        read.data ? (kind === "google" ? googleRows() : scimRows()) : undefined
      }
      actions={
        <Text variant="sub">
          <TextLink
            underline="always"
            href={`${docsSiteUrl(locale)}run-server/self-hosting/sso/#auto-deactivation`}
            target="_blank"
            newTabLabel={t("shell.docsNewTab")}
          >
            {t("loginDirectory.howTo")}
          </TextLink>
        </Text>
      }
    >
      <OutcomeLine outcome={outcome} live />
      {read.isPending ? (
        <Skeleton width="60%" label={t("status.loading.title")} />
      ) : read.isError ? (
        <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
      ) : null}
      <ConfirmDialog
        open={asking === "off"}
        onOpenChange={(next) => ask(next ? "off" : null)}
        title={t("loginDirectory.offTitle")}
        consequence={
          <>
            <span className="block">{t("loginDirectory.offStays")}</span>
            <span className="block">
              {t("loginDirectory.offByHand", { name })}
            </span>
          </>
        }
        confirmLabel={t(
          kind === "google"
            ? "loginDirectory.google.disconnect"
            : "loginDirectory.turnOff",
        )}
        cancelLabel={t("common.cancel")}
        tone="danger"
        busy={stop.isPending}
        onConfirm={() => stop.mutate(undefined)}
      >
        <RefusalNote>{dialogError}</RefusalNote>
      </ConfirmDialog>
      <ConfirmDialog
        open={asking === "token"}
        onOpenChange={(next) => ask(next ? "token" : null)}
        title={t("loginDirectory.tokenNewTitle")}
        consequence={
          <>
            <span className="block">{t("loginDirectory.tokenNewStops")}</span>
            <span className="block">
              {t("loginDirectory.tokenNewUntil", { name })}
            </span>
          </>
        }
        confirmLabel={t("loginDirectory.tokenNew")}
        cancelLabel={t("common.cancel")}
        busy={make.isPending}
        onConfirm={() => make.mutate(undefined)}
      >
        <RefusalNote>{dialogError}</RefusalNote>
      </ConfirmDialog>
      <ConfirmDialog
        open={asking === "confirm" && toConfirm.length > 0}
        onOpenChange={(next) => ask(next ? "confirm" : null)}
        title={t("loginDirectory.confirmTitle", {
          name,
          count: toConfirm.length,
        })}
        consequence={
          <>
            <span className="block">{t("loginDirectory.confirmPeople")}</span>
            <span className="my-2 grid max-h-48 gap-2 overflow-y-auto text-foreground">
              {toConfirm.map(({ user_id, display_name, photo_url }) => (
                <span key={user_id} className="flex items-center gap-2">
                  <MemberPhoto name={display_name} photo={photo_url} />
                  <span className="min-w-0 wrap-anywhere">{display_name}</span>
                </span>
              ))}
            </span>
            <span className="block">{t("loginDirectory.confirmAfter")}</span>
          </>
        }
        confirmLabel={t("loginDirectory.confirm")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        busy={agree.isPending}
        onConfirm={() => agree.mutate(toConfirm.map((one) => one.user_id))}
      >
        <RefusalNote>{dialogError}</RefusalNote>
      </ConfirmDialog>
    </SettingsSection>
  );
}
