import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiError } from "@werft-ai/client";
import type {
  ConnectMonitoringResponse,
  MonitoringConnection,
  MonitoringDestination,
  MonitoringFailure,
  MonitoringResponse,
  MonitoringSignal,
  MonitoringTestResult,
  TestMonitoringResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  Checkbox,
  ConfirmDialog,
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
  FormActions,
  formatTimestamp,
  NativeSelectOption,
  Page,
  RadioGroup,
  RadioGroupItem,
  RefusalNote,
  RowAction,
  RowList,
  RowListItem,
  RowMenu,
  RowMenuItem,
  SettingInput,
  SettingRow,
  SettingsSection,
  Skeleton,
  StatusText,
  Switch,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import { type FormEvent, useEffect, useId, useState } from "react";
import { refusalText, useHasPermission, useRole } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { type Outcome, ResultLine } from "../components/outcome.tsx";
import { reasonCode } from "../components/refusal.ts";
import { SettingsConflict } from "../components/settings-conflict.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { ToastProvider, useNotify } from "../components/toast.tsx";
import { docsSiteUrl } from "../docs-site.ts";
import { type Translate, useI18n } from "../i18n/i18n.tsx";
import { LandOnHash } from "./agent-detail/placement.tsx";
import { SectionNavLayout } from "./agent-detail/section-nav.tsx";
import {
  accountOf,
  type ConnectBody,
  chosenSignals,
  connectionIn,
  DESTINATION_NAMES,
  DESTINATIONS,
  type Draft,
  draftOf,
  type ErrorAt,
  FIELD_CHOICES,
  FIELD_LABELS,
  type FieldName,
  keepsCredential,
  monitoringCalls,
  monitoringQuery,
  problemsOf,
  rebased,
  requestOf,
  type Source,
  withConnection,
} from "./monitoring-data.ts";
import { sectionTarget } from "./section-target.ts";

const PERMISSION = "installation.settings.manage";

export function MonitoringScreen() {
  const { t } = useI18n();
  if (!useHasPermission(PERMISSION))
    return (
      <Page title={t("menu.monitoring")}>
        <StatusScreen kind="forbidden" />
      </Page>
    );
  return (
    <Page
      title={t("menu.monitoring")}
      description={t("monitoring.description")}
    >
      <ToastProvider dismissLabel={t("common.dismiss")}>
        <LandOnHash />
        <Connections />
      </ToastProvider>
    </Page>
  );
}

const SERVER: Source = { beta: [] };

function Connections() {
  const { t } = useI18n();
  const { client } = useWerft();
  const read = useQuery(monitoringQuery(client));
  if (read.isPending)
    return <Skeleton width="50%" label={t("status.loading.title")} />;
  const retry = () => void read.refetch();
  if (!read.data) return <LoadFailure error={read.error} onRetry={retry} />;
  const { connection, engines } = read.data;
  const server = t("monitoring.server.title");
  return (
    <>
      {read.isError ? (
        <LoadFailure error={read.error} onRetry={retry} kept />
      ) : null}
      <SectionNavLayout
        label={t("integrations.sectionNav")}
        groups={[
          {
            items: [
              { id: "server", label: server },
              ...engines.map(({ engine, name }) => ({
                id: engine,
                label: name,
              })),
            ],
          },
        ]}
      >
        <Connection
          anchor="server"
          title={server}
          description={t("monitoring.server.description")}
          source={SERVER}
          connection={connection}
        />
        {engines.map((one) => (
          <Connection
            key={one.engine}
            anchor={one.engine}
            title={one.name}
            description={t("monitoring.engine.description")}
            source={{ engine: one.engine, beta: one.beta_signals }}
            connection={one.connection}
          />
        ))}
      </SectionNavLayout>
    </>
  );
}

function Connection({
  anchor,
  title,
  description,
  source,
  connection,
}: {
  readonly anchor: string;
  readonly title: string;
  readonly description: string;
  readonly source: Source;
  readonly connection: MonitoringConnection | null;
}) {
  const { t } = useI18n();
  const id = useId();
  const [editing, setEditing] = useState(false);
  const opener = `${id}-open`;
  const row = `monitoring_${anchor}`;
  // How many times the focus went back to the row.
  const [returns, setReturns] = useState(0);
  const back = () => setReturns((count) => count + 1);
  useEffect(() => {
    // After the page above has taken what changed, which may redraw the place.
    if (returns > 0)
      setTimeout(() =>
        // On a phone the button stands in the row's window; the row takes it.
        (
          document.getElementById(opener) ?? document.getElementById(row)
        )?.focus(),
      );
  }, [returns, opener, row]);
  const close = () => {
    setEditing(false);
    back();
  };

  return (
    <SettingsSection
      {...sectionTarget(anchor)}
      title={title}
      description={description}
      box
      rows={
        editing ? undefined : connection ? (
          <ConnectionRow
            id={row}
            disconnectTitle={
              source.engine
                ? t("monitoring.disconnect.engineTitle", { name: title })
                : t("monitoring.disconnect.title")
            }
            source={source}
            connection={connection}
            changeId={opener}
            onChange={() => setEditing(true)}
            onDisconnected={back}
          />
        ) : (
          <SettingRow
            id={row}
            title={t("monitoring.destination.none")}
            status={
              <StatusText status="idle">
                {t("monitoring.state.none")}
              </StatusText>
            }
            actions={
              <RowAction id={opener} onClick={() => setEditing(true)}>
                {t("monitoring.connect")}
              </RowAction>
            }
          />
        )
      }
    >
      {editing ? (
        <ConnectionForm
          source={source}
          connection={connection}
          onClose={close}
        />
      ) : null}
    </SettingsSection>
  );
}

/** The destination's credential, named inside a sentence. */
const credentialWords = (t: Translate, destination: MonitoringDestination) => ({
  key: t(`monitoring.key.${DESTINATIONS[destination].credential}`),
});

/** Why it did not go and what to do, in Werft's words. */
function useFailureText(destination: MonitoringDestination) {
  const { t, locale } = useI18n();
  return (
    { reason, status }: Pick<MonitoringFailure, "reason" | "status">,
    /** The signal, when others went through with the same credential. */
    alone?: MonitoringSignal,
  ): string => {
    const words = {
      ...credentialWords(t, destination),
      status: status ?? "",
    };
    if (reason === "credential_refused" && alone)
      return t("monitoring.failure.credential_refused.one", {
        ...words,
        signal: t(`monitoring.signal.${alone}`).toLocaleLowerCase(locale),
      });
    if (reason === "credential_required" && destination !== "custom")
      return t("monitoring.credential.required", words);
    return t(`monitoring.failure.${reason}`, words);
  };
}

const useSignalNames = () => {
  const { t } = useI18n();
  return (signals: readonly MonitoringSignal[]) =>
    signals.map((one) => t(`monitoring.signal.${one}`)).join(", ");
};

/** The signals as a source's own list names them, a beta said to be one. */
const useSourceSignal = ({ beta }: Source) => {
  const { t } = useI18n();
  return (signal: MonitoringSignal) => {
    const name = t(`monitoring.signal.${signal}`);
    return beta.includes(signal) ? t("monitoring.beta", { name }) : name;
  };
};

/** Keeps what the server answered as what the page shows. */
function useKeepConnection(source: Source) {
  const { client } = useWerft();
  const cache = useQueryClient();
  const { queryKey } = monitoringQuery(client);
  return {
    keep: async (connection: MonitoringConnection | null) => {
      // A read begun before the change would put the old one back.
      await cache.cancelQueries({ queryKey });
      cache.setQueryData<MonitoringResponse>(
        queryKey,
        (shown) => shown && withConnection(shown, source, connection),
      );
    },
    reread: () => void cache.invalidateQueries({ queryKey }),
  };
}

const STATE_DOTS = {
  connected: "done",
  partly_failing: "failed",
  failing: "failed",
} as const;

/** One connection: where to, what, how it goes, and below it what went wrong. */
function ConnectionRow({
  id,
  disconnectTitle,
  source,
  connection,
  changeId,
  onChange,
  onDisconnected,
}: {
  readonly id: string;
  readonly disconnectTitle: string;
  readonly source: Source;
  readonly connection: MonitoringConnection;
  readonly changeId: string;
  readonly onChange: () => void;
  readonly onDisconnected: () => void;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const notify = useNotify();
  const names = useSignalNames();
  const signalName = useSourceSignal(source);
  const calls = monitoringCalls(client, source);
  const { keep, reread } = useKeepConnection(source);
  const { target, signals, state } = connection;
  const failureText = useFailureText(target.destination);
  const [confirming, setConfirming] = useState(false);
  const tool = t(`monitoring.destination.${target.destination}`);
  const name = `${tool} · ${accountOf(target)}`;
  const [tested, setTested] = useState<Outcome | null>(null);

  const test = useMutation<TestMonitoringResponse, ApiError>({
    mutationFn: calls.test,
    onSuccess: async ({ results, connection: next }) => {
      await keep(next);
      const failed = results.flatMap(({ signal, failure }) =>
        failure ? [signal] : [],
      );
      setTested(
        failed.length === 0
          ? { kind: "notice", text: t("monitoring.tested") }
          : {
              kind: "error",
              text:
                failed.length === results.length
                  ? t("monitoring.testFailed")
                  : t("monitoring.testPartlyFailed", {
                      signals: names(failed),
                    }),
            },
      );
    },
    onError: (error) => {
      setTested({
        kind: "error",
        text: refusalText(t, error, PERMISSION, role),
      });
      reread();
    },
  });
  const disconnect = useMutation<MonitoringResponse, ApiError>({
    mutationFn: calls.disconnect,
    onSuccess: async () => {
      setConfirming(false);
      await keep(null);
      notify(t("monitoring.disconnected"));
      onDisconnected();
    },
    onError: () => {
      setConfirming(false);
      reread();
    },
  });

  const at = (time: string) =>
    t("monitoring.lastSent", { at: formatTimestamp(time, locale) });
  const failing = signals.flatMap(({ failure, ...rest }) =>
    failure ? [{ ...rest, failure }] : [],
  );
  // One line when nothing goes and for one reason; else one for each.
  const same =
    state === "failing" &&
    new Set(failing.map(({ failure }) => `${failure.reason} ${failure.status}`))
      .size === 1;
  const busy = test.isPending;
  const { error } = disconnect;

  return (
    <>
      <SettingRow
        id={id}
        title={name}
        description={signals.map(({ signal }) => signalName(signal)).join(", ")}
        meta={
          connection.last_sent_at && (same || state !== "failing")
            ? at(connection.last_sent_at)
            : undefined
        }
        details={
          connection.from_environment ? t("monitoring.carried") : undefined
        }
        status={
          <StatusText role="status" status={busy ? "run" : STATE_DOTS[state]}>
            {t(busy ? "monitoring.state.testing" : `monitoring.state.${state}`)}
          </StatusText>
        }
        warning={
          connection.include_content ? t("monitoring.content") : undefined
        }
        actions={
          <>
            <RowAction
              id={changeId}
              // Not `disabled`, which would drop the keyboard to the page.
              aria-disabled={busy || undefined}
              onClick={() => busy || onChange()}
            >
              {t("monitoring.change")}
            </RowAction>
            <RowMenu label={t("monitoring.menu", { name })} disabled={busy}>
              {(close) => (
                <>
                  <RowMenuItem
                    onSelect={() => {
                      close();
                      test.mutate();
                    }}
                  >
                    {t("monitoring.test")}
                  </RowMenuItem>
                  <RowMenuItem
                    tone="danger"
                    onSelect={() => {
                      close();
                      setConfirming(true);
                    }}
                  >
                    {t("monitoring.disconnect")}
                  </RowMenuItem>
                </>
              )}
            </RowMenu>
          </>
        }
        result={
          <>
            <ResultLine
              outcome={tested}
              pending={busy && t("monitoring.testing")}
            />
            {error ? (
              <RefusalNote>
                {refusalText(t, error, PERMISSION, role)}
              </RefusalNote>
            ) : null}
            {same && failing[0] ? (
              <FieldError>{failureText(failing[0].failure)}</FieldError>
            ) : failing.length > 0 ? (
              <ul className="m-0 grid list-none gap-x-3 gap-y-2 p-0 sm:grid-cols-[auto_minmax(0,1fr)]">
                {failing.map(({ signal, failure, last_sent_at }) => (
                  <li
                    key={signal}
                    className="sm:col-span-2 sm:grid sm:grid-cols-subgrid"
                  >
                    <Text weight="medium">{signalName(signal)}</Text>
                    <div>
                      <FieldError>
                        {failureText(
                          failure,
                          state === "partly_failing" ? signal : undefined,
                        )}
                      </FieldError>
                      {last_sent_at ? (
                        <Text variant="sub">{at(last_sent_at)}</Text>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        }
      />
      <ConfirmDialog
        open={confirming}
        onOpenChange={(open) => {
          if (!disconnect.isPending) setConfirming(open);
        }}
        title={disconnectTitle}
        consequence={t(
          connection.has_credential
            ? "monitoring.disconnect.consequence"
            : "monitoring.disconnect.noKey",
          {
            ...credentialWords(t, target.destination),
            name,
            place:
              target.destination === "custom"
                ? t("monitoring.disconnect.receiver")
                : tool,
          },
        )}
        confirmLabel={t("monitoring.disconnect")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        busy={disconnect.isPending}
        onConfirm={() => disconnect.mutate()}
      />
    </>
  );
}

function ConnectionForm({
  source,
  connection: opened,
  onClose,
}: {
  readonly source: Source;
  readonly connection: MonitoringConnection | null;
  readonly onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const id = useId();
  const role = useRole();
  const notify = useNotify();
  const { keep, reread } = useKeepConnection(source);
  const queryClient = useQueryClient();
  const signalName = useSourceSignal(source);
  // The one being changed, which a read in the background does not move.
  const [connection, setConnection] = useState(opened);
  const [draft, setDraft] = useState<Draft>(() => draftOf(connection));
  const [errors, setErrors] = useState<ReadonlyMap<ErrorAt, string>>(new Map());
  const [results, setResults] = useState<readonly MonitoringTestResult[]>([]);
  const [refused, setRefused] = useState(false);
  const { destination } = draft;
  const { credential, fields, signals } = DESTINATIONS[destination];
  const failureText = useFailureText(destination);
  const words = credentialWords(t, destination);

  // The choice made is where the form starts.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as it opens
  useEffect(() => {
    document.getElementById(`${id}-${destination}`)?.focus();
  }, []);

  const connect = useMutation<ConnectMonitoringResponse, ApiError, ConnectBody>(
    {
      mutationFn: monitoringCalls(client, source).connect,
      onSuccess: async (answer) => {
        if (answer.outcome === "connected") {
          await keep(answer.connection);
          notify(t(connection ? "monitoring.saved" : "monitoring.connected"));
          onClose();
        } else if (answer.outcome === "failed") setResults(answer.results);
        else {
          setRefused(true);
          setErrors(
            new Map([
              [
                answer.field,
                failureText({ reason: answer.reason, status: null }),
              ],
            ]),
          );
        }
      },
      onError: (error) => {
        setConflict(reasonCode(error) === "monitoring_connection_changed");
        reread();
      },
    },
  );
  const busy = connect.isPending;
  const [conflict, setConflict] = useState(false);

  /** What was said of the last try is not about what is typed now. */
  const change = (next: Partial<Draft>, at?: ErrorAt) => {
    setDraft({ ...draft, ...next });
    connect.reset();
    setRefused(false);
    if (at === undefined) {
      setErrors(new Map());
      setResults([]);
    } else setErrors(new Map([...errors].filter(([name]) => name !== at)));
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy || conflict) return;
    setResults([]);
    setRefused(false);
    const found = problemsOf(draft, connection);
    if (found.size > 0)
      return setErrors(
        new Map([...found].map(([name, key]) => [name, t(key, words)])),
      );
    setErrors(new Map());
    connect.mutate(requestOf(draft, connection));
  };

  const text = (name: FieldName) => draft.fields[destination][name] ?? "";
  const typed = (name: FieldName, value: string) =>
    change(
      {
        fields: {
          ...draft.fields,
          [destination]: { ...draft.fields[destination], [name]: value },
        },
      },
      name,
    );
  const kept = keepsCredential(draft, connection);
  const dropped =
    destination === "custom" &&
    connection?.has_credential === true &&
    connection.target.destination === "custom" &&
    !kept;
  const chosen = chosenSignals(draft);
  const partly = results.some(({ failure }) => failure === null);
  const failed = results.length > 0;

  const field = (name: FieldName) => {
    const choices = FIELD_CHOICES[name];
    const shared = {
      id: `${id}-${name}`,
      name,
      value: text(name),
      disabled: busy,
      onChange: (event: { target: { value: string } }) =>
        typed(name, event.target.value),
    };
    return (
      <Field key={name}>
        <FieldLabel htmlFor={shared.id}>{t(FIELD_LABELS[name])}</FieldLabel>
        {choices ? (
          <SettingInput kind="choice" {...shared}>
            {choices.map(({ value, label }) => (
              <NativeSelectOption key={value} value={value}>
                {label ? t(label) : value}
              </NativeSelectOption>
            ))}
          </SettingInput>
        ) : (
          <SettingInput
            kind={name === "endpoint" ? "address" : "text"}
            {...shared}
            placeholder={name === "endpoint" ? "https://" : undefined}
            autoComplete="off"
            autoCapitalize="off"
          />
        )}
        <FieldError>{errors.get(name)}</FieldError>
      </Field>
    );
  };
  const credentialField = (
    <Field>
      <FieldLabel htmlFor={`${id}-credential`}>
        {t(`monitoring.credential.${credential}`)}
      </FieldLabel>
      <SettingInput
        kind="secret"
        id={`${id}-credential`}
        name="credential"
        value={draft.credentials[destination] ?? ""}
        disabled={busy}
        placeholder={kept ? t("monitoring.credential.keep") : undefined}
        // Not the reader's own password, which the browser would offer.
        autoComplete="new-password"
        onChange={(event) =>
          change(
            {
              credentials: {
                ...draft.credentials,
                [destination]: event.target.value,
              },
            },
            "credential",
          )
        }
      />
      {destination === "custom" && !kept ? (
        <FieldDescription>
          {t(
            dropped
              ? "monitoring.credential.dropped"
              : "monitoring.credential.optional",
          )}
        </FieldDescription>
      ) : null}
      <FieldError>{errors.get("credential")}</FieldError>
    </Field>
  );

  const signalBox = (signal: MonitoringSignal) =>
    signals.length > 1 ? (
      <Field orientation="horizontal" className="w-auto">
        <Checkbox
          id={`${id}-${signal}`}
          checked={draft.signals.includes(signal)}
          disabled={busy}
          aria-invalid={errors.has("signals") || undefined}
          aria-describedby={
            errors.has("signals") ? `${id}-signals-error` : undefined
          }
          onCheckedChange={(on) =>
            change(
              {
                signals: on
                  ? [...draft.signals, signal]
                  : draft.signals.filter((one) => one !== signal),
              },
              "signals",
            )
          }
        />
        <FieldLabel htmlFor={`${id}-${signal}`} className="font-normal">
          {signalName(signal)}
        </FieldLabel>
      </Field>
    ) : (
      <Text>{signalName(signal)}</Text>
    );
  const resultOf = (signal: MonitoringSignal) =>
    chosen.includes(signal)
      ? results.find((one) => one.signal === signal)
      : undefined;

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      {connection ? (
        <Text variant="sub">{t("monitoring.keepsSending")}</Text>
      ) : null}
      <div className="flex flex-col gap-2">
        <Text as="div" id={`${id}-destination`} weight="medium">
          {t("monitoring.destination")}
        </Text>
        <RadioGroup
          aria-labelledby={`${id}-destination`}
          value={destination}
          disabled={busy}
          onValueChange={(value) =>
            change({ destination: value as MonitoringDestination })
          }
          className="grid-cols-2 gap-2 md:grid-cols-4"
        >
          {DESTINATION_NAMES.map((name) => (
            <FieldLabel key={name} htmlFor={`${id}-${name}`}>
              <Field orientation="horizontal">
                <RadioGroupItem id={`${id}-${name}`} value={name} />
                {t(`monitoring.destination.${name}`)}
              </Field>
            </FieldLabel>
          ))}
        </RadioGroup>
      </div>
      {fields.map(field)}
      {credentialField}
      <fieldset
        aria-labelledby={`${id}-signals`}
        className="flex min-w-0 flex-col gap-2"
      >
        <Text as="div" id={`${id}-signals`} weight="medium">
          {t("monitoring.signals")}
        </Text>
        {failed ? (
          <RowList variant="joined" aria-labelledby={`${id}-signals`}>
            {signals.map((signal) => {
              const result = resultOf(signal);
              return (
                <RowListItem key={signal} className="justify-between">
                  {signalBox(signal)}
                  {result ? (
                    <StatusText status={result.failure ? "failed" : "done"}>
                      {t(
                        result.failure
                          ? "monitoring.result.failed"
                          : "monitoring.result.ok",
                      )}
                    </StatusText>
                  ) : null}
                  {result?.failure ? (
                    // What the test found, read here once it is over.
                    <FieldError
                      inPlace={true}
                      className={
                        signals.length > 1 ? "basis-full sm:pl-6" : "basis-full"
                      }
                    >
                      {failureText(result.failure, partly ? signal : undefined)}
                    </FieldError>
                  ) : null}
                </RowListItem>
              );
            })}
          </RowList>
        ) : (
          <div className="flex flex-wrap gap-x-6 gap-y-3">
            {signals.map((signal) => (
              <div key={signal}>{signalBox(signal)}</div>
            ))}
          </div>
        )}
        <FieldError id={`${id}-signals-error`}>
          {errors.get("signals")}
        </FieldError>
        {source.engine === undefined &&
        signals.some((one) => one === "logs") ? (
          <Text as="div" variant="sub">
            <TextLink
              href={`${docsSiteUrl(locale)}run-server/self-hosting/data-locations/#sent-logs`}
              target="_blank"
              newTabLabel={t("monitoring.newTab")}
            >
              {t("monitoring.logs.contents")}
            </TextLink>
          </Text>
        ) : null}
      </fieldset>
      {source.engine === undefined ? null : (
        <Field orientation="horizontal" className="border-t pt-4">
          <FieldContent>
            <FieldLabel htmlFor={`${id}-content`}>
              {t("monitoring.content")}
            </FieldLabel>
            {draft.includeContent ? (
              <FieldDescription id={`${id}-content-note`}>
                {t(`monitoring.content.${destination}`)}{" "}
                {t("monitoring.content.except")}
              </FieldDescription>
            ) : null}
          </FieldContent>
          <Switch
            id={`${id}-content`}
            checked={draft.includeContent}
            disabled={busy}
            aria-describedby={
              draft.includeContent ? `${id}-content-note` : undefined
            }
            onCheckedChange={(includeContent) =>
              setDraft({ ...draft, includeContent })
            }
          />
        </Field>
      )}
      {failed || (refused && errors.size === 0) ? (
        <RefusalNote>
          {t(connection ? "monitoring.notSaved" : "monitoring.notConnected")}
          {locale === "ja" ? "" : " "}
          {t(
            failed && signals.length > 1
              ? "monitoring.fixOrUncheck"
              : "monitoring.fix",
          )}
        </RefusalNote>
      ) : null}
      {conflict ? (
        <SettingsConflict
          read={() =>
            queryClient.fetchQuery({ ...monitoringQuery(client), staleTime: 0 })
          }
          refusal={(error) => refusalText(t, error, PERMISSION, role)}
          onReloaded={(latest) => {
            const now = connectionIn(latest, source);
            setDraft(rebased(draft, connection, now));
            setConnection(now);
            setConflict(false);
            connect.reset();
          }}
        />
      ) : connect.error ? (
        <RefusalNote>
          {refusalText(t, connect.error, PERMISSION, role)}
        </RefusalNote>
      ) : null}
      <FormActions>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={onClose}
        >
          {t("common.cancel")}
        </Button>
        <Button
          type="submit"
          aria-disabled={busy || conflict || undefined}
          busy={busy && t("monitoring.testing")}
        >
          {t(
            connection ? "monitoring.testAndSave" : "monitoring.testAndConnect",
          )}
        </Button>
      </FormActions>
    </form>
  );
}
