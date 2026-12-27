import { queryOptions, useQuery } from "@tanstack/react-query";
import { type ApiClient, ApiError, unwrap } from "@werft-ai/client";
import type {
  CreateSettingsConnectionRequest,
  DiscoverConnectionModelsResponse,
  SettingsConnection,
  SettingsModelBilling,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Checkbox,
  Code,
  ConfirmDialog,
  EmptyState,
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
  Input,
  KeyValueList,
  NativeSelect,
  NativeSelectOption,
  Page,
  PHONE_QUERY,
  RelativeTime,
  SettingsSection,
  Sheet,
  SheetContent,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFacts,
  TableHead,
  TableHeader,
  TableRow,
  Text,
  useMediaQuery,
} from "@werft-ai/ui";
import { Plus, RefreshCw } from "lucide-react";
import { useRef, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { refusalText, useRole } from "../auth/guard.tsx";
import { INACTIVE_ROW_CLASS } from "../components/inactive-member.tsx";
import { KeyServiceNotice } from "../components/installation-notices.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { reasonCode } from "../components/refusal.ts";
import { useOpened } from "../components/window-steps.tsx";
import { withNodes } from "../components/with-nodes.tsx";
import { type MessageKey, type Translate, useI18n } from "../i18n/i18n.tsx";
import { SectionNavLayout } from "./agent-detail/section-nav.tsx";
import { sectionTarget } from "./integration-sections.tsx";
import {
  ModelBillingDialog,
  unlisted,
  zeroedByAdmin,
} from "./model-billing.tsx";
import { ModelPrices } from "./model-prices.tsx";
import {
  UNPRICED_SECTION,
  UnpricedModels,
  unpricedModels,
} from "./model-unpriced.tsx";
import {
  credentialText,
  entryActions,
  FormDialog,
  SecretInput,
  StateText,
  settingsConnectionsQuery,
  useRowActions,
  useSettingsWrite,
} from "./settings-entries.tsx";

const CONNECTION_BILLING_TEXT: Record<
  SettingsConnection["billing"],
  MessageKey
> = {
  per_token: "settings.connections.billing.per_token",
  none: "settings.connections.billing.none",
};

const PROVIDER_NAME: Record<SettingsConnection["kind"], string> = {
  anthropic: "Anthropic",
  litellm: "LiteLLM",
  openai_decisions: "OpenAI",
};

/** A newer API's kind reaches here too, and is shown as it is. */
const providerName = (kind: SettingsConnection["kind"]) =>
  PROVIDER_NAME[kind] ?? kind;

/** Whether calls on the connection are billed: any one of its models is enough. */
function costText({ billing, model_billing }: SettingsConnection): MessageKey {
  if (model_billing?.length)
    return model_billing.some((entry) => entry.billing === "per_token")
      ? "settings.connections.billed"
      : "settings.connections.notBilled";
  return Object.hasOwn(CONNECTION_BILLING_TEXT, billing)
    ? CONNECTION_BILLING_TEXT[billing]
    : "settings.connections.billing.unknown";
}

/** By which price one model's use is counted. */
function modelCostText(entry: SettingsModelBilling): MessageKey {
  if (entry.rates !== undefined) return "settings.prices.operator";
  if (unlisted(entry)) return "settings.connections.cost.unpriced";
  if (zeroedByAdmin(entry)) return "settings.connections.cost.zeroed";
  return entry.billing === "none"
    ? "settings.connections.cost.converted"
    : "settings.connections.cost.list";
}

/** The connections agents reach a model through, the models without a price and the price table. */
export function ModelConnections() {
  const { t } = useI18n();
  const { client } = useWerft();
  const connections = useQuery(settingsConnectionsQuery(client));
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [adding, setAdding] = useState(false);
  const [listing, setListing] = useState<string | null>(null);
  const [charging, setCharging] = useState<string | null>(null);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const managing = useOpened("connection");
  const phone = useMediaQuery(PHONE_QUERY, false);
  const rows = useRowActions("connection", setOutcome);
  const retry = useSettingsWrite(
    "connection",
    (client, id: string) =>
      unwrap(
        client.POST("/v1/installation/settings/connections/{id}/retry", {
          params: { path: { id } },
        }),
      ),
    {
      onDone: (answer) =>
        setOutcome({
          kind: "notice",
          text: t("settings.connections.refused.done", { id: answer.id }),
        }),
      onRefused: (text) => setOutcome({ kind: "error", text }),
    },
  );
  // The judge's connections are managed on the achievement rules screen.
  const items = connections.data?.items.filter(
    (item) => item.kind !== DECISION_KIND,
  );
  const managed = managing.open
    ? items?.find((item) => item.id === managing.id)
    : undefined;
  const unpriced = unpricedModels(items ?? []);

  return (
    <Page
      title={t("settings.connections.title")}
      description={t("settings.connections.description")}
    >
      <KeyServiceNotice />
      <SectionNavLayout
        label={t("settings.connections.sections")}
        groups={[
          {
            items: [
              { id: "connections", label: t("settings.connections.section") },
              ...(unpriced.length === 0
                ? []
                : [
                    {
                      id: UNPRICED_SECTION,
                      label: t("settings.unpriced.title"),
                    },
                  ]),
              { id: "prices", label: t("settings.prices.title") },
            ],
          },
        ]}
      >
        <SettingsSection
          {...sectionTarget("connections")}
          title={t("settings.connections.section")}
          actions={
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setOutcome(null);
                setAdding(true);
              }}
            >
              <Plus aria-hidden="true" />
              {t("settings.connections.add")}
            </Button>
          }
        >
          <OutcomeLine outcome={outcome} live />
          {/* The judge's connections too: no other screen says it of them. */}
          {connections.data?.items.map((item) => (
            <ConnectionRefusals
              key={item.id}
              item={item}
              busy={retry.isPending}
              onRetry={() => {
                setOutcome(null);
                retry.mutate(item.id);
              }}
            />
          ))}
          {connections.isPending ? (
            <Skeleton width="60%" label={t("status.loading.title")} />
          ) : connections.isError ? (
            <LoadFailure
              error={connections.error}
              onRetry={() => void connections.refetch()}
            />
          ) : items === undefined || items.length === 0 ? (
            <EmptyState framed title={t("settings.connections.empty")} />
          ) : (
            <TableContainer label={t("settings.connections.section")} framed>
              <Table
                aria-label={t("settings.connections.section")}
                stackOnPhone
              >
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col" ratio={0}>
                      {t("settings.column.id")}
                    </TableHead>
                    <TableHead scope="col" ratio={0}>
                      {t("settings.connections.provider")}
                    </TableHead>
                    <TableHead scope="col" ratio={1}>
                      {t("settings.connections.address")}
                    </TableHead>
                    <TableHead scope="col" ratio={0}>
                      {t("settings.connections.keyColumn")}
                    </TableHead>
                    <TableHead scope="col" ratio={0}>
                      {t("settings.connections.modelCount")}
                    </TableHead>
                    <TableHead scope="col" ratio={0}>
                      {t("settings.connections.cost")}
                    </TableHead>
                    <TableHead scope="col" ratio={0}>
                      {t("settings.column.state")}
                    </TableHead>
                    <TableHead scope="col" ratio={0} variant="actions">
                      <span className="sr-only">
                        {t("settings.column.actions")}
                      </span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((item) => (
                    <ConnectionRow
                      key={item.id}
                      item={item}
                      onManage={(button) => {
                        setOutcome(null);
                        setOpener(button);
                        managing.show(item.id);
                      }}
                    />
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )}
          {items?.some((item) =>
            item.model_billing?.some((entry) => entry.billing === "none"),
          ) ? (
            <Text variant="meta">{t("budgetSpend.convertedNote")}</Text>
          ) : null}
        </SettingsSection>
        <UnpricedModels rows={unpriced} onOutcome={setOutcome} />
        <ModelPrices />
      </SectionNavLayout>
      <Sheet
        modal={phone}
        open={managed !== undefined}
        onOpenChange={managing.setOpen}
      >
        {managed === undefined ? null : (
          <ConnectionSheet
            item={managed}
            busy={rows.busy}
            opener={opener}
            // On a phone it waits under the action's window, which goes back to it.
            onClose={phone ? undefined : () => managing.setOpen(false)}
            onValue={() => rows.openValue(managed.id, opener)}
            onModels={() => setListing(managed.id)}
            onBilling={() => setCharging(managed.id)}
            onDisable={() => rows.openDisable(managed.id)}
            onEnable={() => rows.openEnable(managed.id)}
          />
        )}
      </Sheet>
      <AddConnection
        open={adding}
        onOpenChange={setAdding}
        defaults={connections.data?.endpoint_defaults ?? {}}
        onOutcome={setOutcome}
        onCreated={(id) => {
          setOpener(null);
          setListing(id);
        }}
      />
      <ModelsDialog
        // Keyed so each connection opens on its own saved list.
        key={listing ?? ""}
        id={listing}
        opener={opener}
        item={connections.data?.items.find((item) => item.id === listing)}
        onClose={() => setListing(null)}
        onOutcome={setOutcome}
      />
      <ModelBillingDialog
        // Keyed so each opening starts from the saved charges.
        key={`billing:${charging ?? ""}`}
        opener={opener}
        item={
          charging === null
            ? undefined
            : connections.data?.items.find((item) => item.id === charging)
        }
        onClose={() => setCharging(null)}
        onOutcome={setOutcome}
      />
      {rows.dialogs}
    </Page>
  );
}

/** What the connection's provider refuses, since when, and trying it again. */
function ConnectionRefusals({
  item: { id, state, refusals = [] },
  busy,
  onRetry,
}: {
  readonly item: SettingsConnection;
  readonly busy: boolean;
  readonly onRetry: () => void;
}) {
  const { t, locale } = useI18n();
  // A refused key refuses every model.
  const key = refusals.find((refusal) => refusal.model === null);
  const said = key === undefined ? refusals : [key];
  const since = said.map((refusal) => refusal.since).sort()[0];
  if (since === undefined || state === "disabled") return null;
  return (
    <Alert variant="red">
      <AlertTitle>
        {key === undefined
          ? t("settings.connections.refused.models", {
              id,
              models: said.map((refusal) => refusal.model).join(", "),
            })
          : t("settings.connections.refused.key", { id })}
      </AlertTitle>
      <AlertDescription className="flex flex-col gap-2">
        <Text as="span" variant="sub">
          {withNodes((vars) => t("settings.connections.refused.since", vars), {
            since: <RelativeTime value={since} locale={locale} />,
          })}{" "}
          {key === undefined
            ? t("settings.connections.refused.stoppedModels")
            : t("settings.connections.refused.stopped")}
        </Text>
        <AlertActions>
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-label={t("settings.connections.refused.retryFor", { id })}
            disabled={busy}
            onClick={onRetry}
          >
            {t("common.retry")}
          </Button>
        </AlertActions>
      </AlertDescription>
    </Alert>
  );
}

/** Everything about one connection a row has no room for, and what can be done to it. */
function ConnectionSheet({
  item,
  busy,
  opener,
  onClose,
  onValue,
  onModels,
  onBilling,
  onDisable,
  onEnable,
}: {
  readonly item: SettingsConnection;
  readonly busy: boolean;
  /** The row's button, which gets the keyboard back. */
  readonly opener: HTMLElement | null;
  /** Closes it before an action's own window; without one it stays under it. */
  readonly onClose: (() => void) | undefined;
  readonly onValue: () => void;
  readonly onModels: () => void;
  readonly onBilling: () => void;
  readonly onDisable: () => void;
  readonly onEnable: () => void;
}) {
  const { t } = useI18n();
  const actions = entryActions(item);
  const disabled = item.state === "disabled";
  const credentialKind = t(`settings.connections.authKind.${item.auth_kind}`);
  const credential = `${credentialKind} · ${credentialText(t, item.credential)}`;
  // A disabled connection with no value takes its first, so it can be
  // enabled again.
  const firstValue =
    disabled &&
    item.credential.source === "stored" &&
    item.credential.last4 === null;
  // The action's dialog opens once the sheet is gone and the keyboard is back
  // on the row's button, which the dialog then gives it back to.
  const chosen = useRef<(() => void) | null>(null);
  const action = (label: string, run: () => void, danger = false) => (
    <Button
      type="button"
      size="sm"
      variant={danger ? "danger" : "outline"}
      aria-disabled={busy || undefined}
      onClick={() => {
        if (busy) return;
        if (!onClose) return run();
        chosen.current = run;
        onClose();
      }}
    >
      {label}
    </Button>
  );
  return (
    <SheetContent
      side="right"
      phone="page"
      title={item.id}
      closeLabel={t("settings.connections.closeManage")}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        opener?.focus({ preventScroll: true });
        chosen.current?.();
      }}
    >
      <div className="flex flex-col gap-4 pt-2">
        <div className="flex flex-col gap-1">
          <StateText state={item.state} />
          {disabled ? (
            <Text variant="sub">{t("settings.connections.disabledNote")}</Text>
          ) : null}
        </div>
        <KeyValueList
          items={[
            {
              label: t("settings.connections.provider"),
              value: providerName(item.kind),
            },
            {
              label: t("settings.connections.address"),
              value: <Code className="wrap-anywhere">{item.endpoint}</Code>,
            },
            { label: t("settings.column.credential"), value: credential },
            { label: t("settings.connections.cost"), value: t(costText(item)) },
          ]}
        />
        <ModelCosts item={item} />
        <div className="flex flex-wrap gap-2">
          {actions.setValue || firstValue
            ? action(
                t("settings.connections.changeCredential", {
                  kind: credentialKind,
                }),
                onValue,
              )
            : null}
          {disabled ? null : action(t("settings.models.title"), onModels)}
          {!disabled && item.model_billing?.length
            ? action(t("settings.billing.set"), onBilling)
            : null}
          {actions.enable ? action(t("settings.enable"), onEnable) : null}
          {actions.disable
            ? action(t("settings.disable"), onDisable, true)
            : null}
        </div>
      </div>
    </SheetContent>
  );
}

/** Each model on the connection, with how its use is charged where the API says. */
function ModelCosts({ item }: { readonly item: SettingsConnection }) {
  const { t } = useI18n();
  const title = t("settings.connections.models");
  if (item.models.length === 0)
    return <Text variant="sub">{t("settings.connections.noModels")}</Text>;
  return (
    <TableContainer label={title} framed>
      <Table aria-label={title}>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" ratio={1}>
              {title}
            </TableHead>
            {item.model_billing === undefined ? null : (
              <TableHead scope="col" ratio={0}>
                {t("settings.connections.costRule")}
              </TableHead>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {item.model_billing === undefined
            ? item.models.map((model) => (
                <TableRow key={model}>
                  <TableCell className="whitespace-normal">
                    <Code className="wrap-anywhere">{model}</Code>
                  </TableCell>
                </TableRow>
              ))
            : item.model_billing.map((entry) => (
                <TableRow key={entry.model}>
                  <TableCell className="whitespace-normal">
                    <Code className="wrap-anywhere">{entry.model}</Code>
                  </TableCell>
                  <TableCell>
                    <Text as="span" variant="meta">
                      {t(modelCostText(entry))}
                    </Text>
                  </TableCell>
                </TableRow>
              ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

function ConnectionRow({
  item,
  onManage,
}: {
  readonly item: SettingsConnection;
  readonly onManage: (opener: HTMLElement) => void;
}) {
  const { t } = useI18n();
  // Only a plain-text address is worth its scheme here; the sheet has it whole.
  const address = item.endpoint.replace(/^https:\/\//, "").replace(/\/$/, "");
  const provider = providerName(item.kind);
  return (
    <TableRow
      className={item.state === "disabled" ? INACTIVE_ROW_CLASS : undefined}
    >
      <TableCell
        summary={
          <TableFacts
            facts={[
              provider,
              address,
              t(costText(item)),
              <StateText key="state" state={item.state} />,
            ]}
          />
        }
      >
        <span title={item.id}>{item.id}</span>
      </TableCell>
      <TableCell>{provider}</TableCell>
      <TableCell>
        <Text as="span" variant="meta" truncate title={item.endpoint}>
          {address}
        </Text>
      </TableCell>
      <TableCell>
        <Text as="span" variant="meta">
          {item.credential.source === "stored" && item.credential.last4 !== null
            ? `••••${item.credential.last4}`
            : credentialText(t, item.credential)}
        </Text>
      </TableCell>
      <TableCell>{item.models.length}</TableCell>
      <TableCell>{t(costText(item))}</TableCell>
      <TableCell>
        <StateText state={item.state} />
      </TableCell>
      <TableCell variant="actions" keepOnPhone>
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-label={t("settings.connections.manageFor", { id: item.id })}
          onClick={(event) => onManage(event.currentTarget)}
        >
          {t("settings.connections.manage")}
        </Button>
      </TableCell>
    </TableRow>
  );
}

/** The server's cap on a connection's saved models. */
const MAX_MODELS = 64;

const DISCOVERY_REASONS = [
  "url_insecure",
  "address_not_allowed",
  "provider_unauthorized",
  "provider_answered",
  "provider_unreachable",
  "provider_failed",
  "credential_reflected",
  "credential_unresolved",
  "kind_unsupported",
] as const;

/**
 * The client does not validate a 200, so a body of another shape (an older
 * or newer server) fails here and reads as a failed load.
 */
function discoveredOf(body: unknown): DiscoverConnectionModelsResponse {
  const answer = body as Partial<DiscoverConnectionModelsResponse> | null;
  if (
    answer === null ||
    typeof answer !== "object" ||
    !Array.isArray(answer.models) ||
    !Array.isArray(answer.missing) ||
    answer.models.some((model) => typeof model?.id !== "string")
  ) {
    throw new Error("unexpected model list");
  }
  return {
    models: answer.models,
    missing: answer.missing,
    skipped: typeof answer.skipped === "number" ? answer.skipped : 0,
    truncated: answer.truncated === true,
  };
}

/** Read from the provider each time the dialog opens, never reused. */
function connectionModelsQuery(
  client: ApiClient,
  id: string,
  enabled: boolean,
) {
  return queryOptions({
    queryKey: scopedKey(client, "connection-model-discovery", id),
    queryFn: async () =>
      discoveredOf(
        await unwrap(
          client.POST(
            "/v1/installation/settings/connections/{id}/models/discover",
            { params: { path: { id } } },
          ),
        ),
      ),
    enabled,
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
}

function discoveryFailure(
  t: Translate,
  error: unknown,
  role: string | undefined,
): string {
  if (
    !(error instanceof ApiError) ||
    error.code === "CLIENT_CONTRACT_MISMATCH"
  ) {
    return t("settings.models.error.unknown");
  }
  const details = error.details as { provider_status?: unknown } | null;
  const reason = reasonCode(error);
  const known = DISCOVERY_REASONS.find((item) => item === reason);
  if (known === "provider_answered") {
    return t("settings.models.error.provider_answered", {
      status:
        typeof details?.provider_status === "number"
          ? details.provider_status
          : "?",
    });
  }
  if (known !== undefined) return t(`settings.models.error.${known}`);
  if (reason === "disabled" || reason === "needs_value") {
    return t(`settings.error.${reason}`);
  }
  if (error.code === "NOT_FOUND" && reason === undefined) {
    return t("settings.models.error.unknown");
  }
  return refusalText(t, error, "installation.settings.manage", role);
}

/**
 * The models an agent's card may name on a connection, picked from what the
 * provider lists. Saved models the provider no longer lists stay checked
 * until unchecked; only saving changes the list.
 */
function ModelsDialog({
  id,
  opener,
  item,
  onClose,
  onOutcome,
}: {
  readonly id: string | null;
  readonly opener: HTMLElement | null;
  /** The listed row, which may lag just after a create. */
  readonly item: SettingsConnection | undefined;
  readonly onClose: () => void;
  readonly onOutcome: (outcome: Outcome) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const [error, setError] = useState<string | null>(null);
  // Null until an admin toggles one, so the saved list shows through.
  const [checked, setChecked] = useState<ReadonlySet<string> | null>(null);
  const discovery = useQuery(
    connectionModelsQuery(client, id ?? "", id !== null),
  );
  const saved = item?.models ?? [];
  const picked = checked ?? new Set(saved);
  const listed = discovery.isSuccess ? discovery.data.models : [];
  const listedIds = new Set(listed.map((model) => model.id));
  // A pick the provider stopped listing after a refresh stays, like a saved one.
  const unlisted = [
    ...new Set([...saved, ...(discovery.data?.missing ?? []), ...picked]),
  ].filter((model) => !listedIds.has(model));
  const toggle = (model: string, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(model);
    else next.delete(model);
    setChecked(next);
  };
  const save = useSettingsWrite(
    "connection",
    (client, variables: { readonly id: string; readonly models: string[] }) =>
      unwrap(
        client.POST("/v1/installation/settings/connections/{id}/models", {
          params: { path: { id: variables.id } },
          body: { models: variables.models },
        }),
      ),
    {
      onDone: (_answer, variables) => {
        onClose();
        onOutcome({
          kind: "notice",
          text: t("settings.done.models", {
            id: variables.id,
            count: variables.models.length,
          }),
        });
      },
      onRefused: setError,
    },
  );

  const pickedCount = picked.size;

  return (
    <FormDialog
      open={id !== null}
      opener={opener}
      onOpenChange={(next) => {
        if (next) return;
        setError(null);
        onClose();
      }}
      pending={save.isPending}
      title={t("settings.models.title")}
      description={t("settings.models.description")}
      error={error}
      submitLabel={t("settings.models.save")}
      pendingLabel={t("settings.models.saving")}
      onSubmit={() => {
        if (id === null) return;
        setError(null);
        if (pickedCount > MAX_MODELS) {
          setError(
            t("settings.models.tooMany", {
              max: MAX_MODELS,
              count: pickedCount,
            }),
          );
          return;
        }
        // Saved ones keep their order; new picks follow in the provider's.
        const kept = saved.filter((model) => picked.has(model));
        const added = [...listed.map((model) => model.id), ...unlisted].filter(
          (model) => picked.has(model) && !saved.includes(model),
        );
        save.mutate({ id, models: [...kept, ...added] });
      }}
    >
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1">
        <Text as="span" variant="meta">
          {t("settings.models.connection")}
        </Text>
        <Code className="wrap-anywhere">{id}</Code>
        <Text as="span" variant="meta">
          {t("settings.connections.endpoint")}
        </Text>
        {item === undefined ? (
          <Skeleton width="60%" label={t("status.loading.title")} />
        ) : (
          <Code className="wrap-anywhere">{item.endpoint}</Code>
        )}
      </div>
      <FieldSet className="w-full gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <FieldLegend variant="label" className="mb-0">
            {t("settings.models.list")}
          </FieldLegend>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-disabled={discovery.isFetching || undefined}
            onClick={() => {
              if (!discovery.isFetching) void discovery.refetch();
            }}
          >
            <RefreshCw aria-hidden="true" />
            {t("settings.models.refresh")}
          </Button>
        </div>
        {discovery.isFetching ? (
          <Text as="span" variant="meta" role="status">
            {t("settings.models.loading")}
          </Text>
        ) : discovery.isError ? (
          <Alert variant="red" role="alert">
            <AlertDescription>
              {discoveryFailure(t, discovery.error, role)}
            </AlertDescription>
          </Alert>
        ) : discovery.isSuccess ? (
          <>
            {listed.length === 0 ? (
              <FieldDescription>{t("settings.models.empty")}</FieldDescription>
            ) : null}
            {discovery.data.skipped > 0 ? (
              <FieldDescription>
                {t("settings.models.skipped", {
                  count: discovery.data.skipped,
                })}
              </FieldDescription>
            ) : null}
            {discovery.data.truncated ? (
              <FieldDescription>
                {t("settings.models.truncated")}
              </FieldDescription>
            ) : null}
          </>
        ) : null}
        {/* -m-1 p-1 keeps the checkboxes' focus ring (4px out) from being cut by the scroll box. */}
        <div className="-m-1 flex max-h-72 flex-col gap-2 overflow-y-auto p-1">
          {discovery.isSuccess && !discovery.isFetching
            ? listed.map((model) => (
                <ModelChoice
                  key={model.id}
                  id={model.id}
                  name={model.display_name}
                  checked={picked.has(model.id)}
                  onChange={(on) => toggle(model.id, on)}
                />
              ))
            : null}
          {unlisted.map((model) => (
            <ModelChoice
              key={model}
              id={model}
              name={null}
              checked={picked.has(model)}
              onChange={(on) => toggle(model, on)}
              notListed={discovery.isSuccess && !discovery.isFetching}
            />
          ))}
        </div>
        {unlisted.length > 0 && discovery.isSuccess && !discovery.isFetching ? (
          <FieldDescription>
            {t("settings.models.notListedHint")}
          </FieldDescription>
        ) : null}
        <FieldDescription>
          {t("settings.models.count", { count: pickedCount, max: MAX_MODELS })}
        </FieldDescription>
      </FieldSet>
    </FormDialog>
  );
}

function ModelChoice({
  id,
  name,
  checked,
  onChange,
  notListed = false,
}: {
  readonly id: string;
  readonly name: string | null;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly notListed?: boolean;
}) {
  const { t } = useI18n();
  return (
    <Field orientation="horizontal">
      <Checkbox
        checked={checked}
        onCheckedChange={(next) => onChange(next === true)}
      />
      <FieldContent>
        <FieldLabel className="flex flex-wrap items-center gap-2">
          {name === null || name === id ? null : name}
          <Code className="wrap-anywhere">{id}</Code>
          {notListed ? (
            <Badge variant="amber">{t("settings.models.notListed")}</Badge>
          ) : null}
        </FieldLabel>
      </FieldContent>
    </Field>
  );
}

type ConnectionKind = SettingsConnection["kind"];

// The kinds in the order the form lists them. The record stops compiling when
// the contract gains a kind this form does not decide on; false is a kind the
// API takes no new connection of, though a stored one is still listed.
const OFFERED = {
  anthropic: true,
  litellm: true,
  openai_decisions: true,
} satisfies Record<ConnectionKind, boolean>;
const CONNECTION_KINDS = (Object.keys(OFFERED) as ConnectionKind[]).filter(
  (kind) => OFFERED[kind],
);

/** The achievement judge's kind, managed from the achievement rules screen. */
export const DECISION_KIND = "openai_decisions" satisfies ConnectionKind;

const AGENT_KINDS = CONNECTION_KINDS.filter((kind) => kind !== DECISION_KIND);

/**
 * What a new connection sends. No billing: the server judges each model's
 * charge, and an admin changes it per model afterwards.
 */
type NewConnection = Omit<
  CreateSettingsConnectionRequest,
  "acknowledge_private" | "billing" | "endpoint"
> & {
  readonly endpoint?: string;
  readonly acknowledge_private?: true;
};

export function AddConnection({
  open,
  onOpenChange,
  defaults,
  onOutcome,
  onCreated,
  decision = false,
  opener = null,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** The endpoint each kind takes when left empty, by kind. */
  readonly defaults: Readonly<Record<string, string>>;
  readonly onOutcome: (outcome: Outcome) => void;
  /** Opens the new connection's models, read from its provider. */
  readonly onCreated?: (id: string) => void;
  /**
   * Creates the achievement judge's connection, and nothing else; the API
   * names it in a judge that names none.
   */
  readonly decision?: boolean;
  readonly opener?: HTMLElement | null;
}) {
  const { t } = useI18n();
  const initialKind: ConnectionKind = decision ? DECISION_KIND : "anthropic";
  const [kind, setKind] = useState<ConnectionKind>(initialKind);
  // What the person typed; null until they touch the field, so the kind's
  // default shows through and a kind change can swap it.
  const [edited, setEdited] = useState<string | null>(null);
  const fallback = defaults[kind];
  const endpoint = edited ?? fallback ?? "";
  const [error, setError] = useState<string | null>(null);
  // Set when a kind with no default address is submitted without one.
  const [endpointMissing, setEndpointMissing] = useState(false);
  // The body the server last answered as private; sent again only once the
  // person confirms, never on the screen's own guess.
  const [privateAsk, setPrivateAsk] = useState<NewConnection | null>(null);
  const sent = useRef<NewConnection | null>(null);
  const create = useSettingsWrite(
    "connection",
    (client, body: NewConnection) => {
      sent.current = body;
      return unwrap(
        client.POST("/v1/installation/settings/connections", { body }),
      );
    },
    {
      onDone: (answer) => {
        sent.current = null;
        setPrivateAsk(null);
        onOpenChange(false);
        onOutcome({
          kind: "notice",
          text: t("settings.done.created", { id: answer.id }),
        });
        onCreated?.(answer.id);
      },
      onRefused: (text, refusal) => {
        const body = sent.current;
        sent.current = null;
        if (
          body !== null &&
          reasonCode(refusal) === "private_address_unacknowledged"
        ) {
          setPrivateAsk(body);
          return;
        }
        setPrivateAsk(null);
        setError(text);
      },
    },
  );
  return (
    <FormDialog
      open={open}
      opener={opener}
      onOpenChange={(next) => {
        setError(null);
        setPrivateAsk(null);
        setEndpointMissing(false);
        if (!next) {
          setKind(initialKind);
          setEdited(null);
        }
        onOpenChange(next);
      }}
      pending={create.isPending}
      title={t(decision ? "decisionModel.add" : "settings.connections.add")}
      description={t("settings.immutable")}
      gated
      error={error}
      submitLabel={t("settings.create")}
      pendingLabel={t("settings.creating")}
      onSubmit={(form) => {
        setError(null);
        // Only what the person typed goes out; the shown default stays the
        // server's to fill, so its billing check still runs.
        const named = (edited ?? "").trim();
        if (named === "" && fallback === undefined) {
          setEndpointMissing(true);
          return;
        }
        create.mutate({
          id: String(form.get("id")).trim(),
          kind,
          // Left empty, the server fills the kind's default.
          ...(named === "" ? {} : { endpoint: named }),
          auth_kind:
            kind === "litellm" && form.get("auth_kind") === "bearer"
              ? "bearer"
              : "api_key",
          value: String(form.get("value")),
        });
      }}
    >
      <Field>
        <FieldLabel>{t("settings.id")}</FieldLabel>
        <Input
          name="id"
          required
          maxLength={64}
          autoComplete="off"
          spellCheck={false}
        />
        <FieldDescription>{t("settings.idHint")}</FieldDescription>
      </Field>
      {decision ? (
        <DecisionModelField />
      ) : (
        <Field>
          <FieldLabel>{t("settings.connections.kind")}</FieldLabel>
          <NativeSelect
            name="kind"
            value={kind}
            onChange={(event) => {
              // A cleared field hands the new kind's default back.
              if (edited === "") setEdited(null);
              setEndpointMissing(false);
              const next = AGENT_KINDS.find(
                (known) => known === event.target.value,
              );
              if (next !== undefined) setKind(next);
            }}
          >
            {AGENT_KINDS.map((known) => (
              <NativeSelectOption key={known} value={known}>
                {known}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
      )}
      <Field>
        <FieldLabel>{t("settings.connections.endpoint")}</FieldLabel>
        <Input
          name="endpoint"
          type="url"
          aria-required={fallback === undefined || undefined}
          aria-invalid={endpointMissing || undefined}
          autoComplete="off"
          spellCheck={false}
          value={endpoint}
          onChange={(event) => {
            setEndpointMissing(false);
            setEdited(event.target.value);
          }}
        />
        {endpointMissing ? (
          <FieldError>{t("settings.connections.endpointRequired")}</FieldError>
        ) : null}
        {fallback === undefined ? null : (
          <FieldDescription>
            {t("settings.connections.endpointDefault")}
          </FieldDescription>
        )}
      </Field>
      {kind === "litellm" ? (
        <Field>
          <FieldLabel>{t("settings.connections.authKind")}</FieldLabel>
          <NativeSelect name="auth_kind" defaultValue="api_key">
            <NativeSelectOption value="api_key">
              {t("settings.connections.authKind.api_key")}
            </NativeSelectOption>
            <NativeSelectOption value="bearer">
              {t("settings.connections.authKind.bearer")}
            </NativeSelectOption>
          </NativeSelect>
        </Field>
      ) : null}
      <SecretInput label={t("settings.connections.key")} />
      <ConfirmDialog
        open={privateAsk !== null}
        onOpenChange={(next) => (next ? null : setPrivateAsk(null))}
        title={t("settings.private.title")}
        consequence={t("settings.private.body", {
          address: privateAsk?.endpoint
            ? new URL(privateAsk.endpoint).host
            : "",
        })}
        target={
          <Code className="wrap-anywhere">{privateAsk?.endpoint ?? ""}</Code>
        }
        busy={create.isPending}
        confirmLabel={t("settings.private.confirm")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => {
          if (privateAsk === null) return;
          setError(null);
          create.mutate({ ...privateAsk, acknowledge_private: true });
        }}
      />
    </FormDialog>
  );
}

/** The judge's one model, which no field picks. */
function DecisionModelField() {
  const { t } = useI18n();
  return (
    <div className="flex flex-col gap-1">
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3">
        <Text as="span" variant="meta">
          {t("decisionModel.model")}
        </Text>
        <Code>gpt-6-luna</Code>
      </div>
      <Text variant="meta">
        {t("settings.connections.kindHint.openai_decisions")}
      </Text>
    </div>
  );
}
