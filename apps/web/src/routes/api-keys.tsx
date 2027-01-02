import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ApiError, isApiError, unwrap } from "@werft-ai/client";
import type {
  Agent,
  ApiKeyView,
  CreateApiKeyRequest,
  CreateApiKeyResponse,
  CredentialLifetimes,
  RevokeApiKeyResponse,
  SessionScope,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  Badge,
  type BadgeProps,
  Button,
  buttonVariants,
  Checkbox,
  Code,
  Combobox,
  ConfirmDialog,
  CopyButton,
  cn,
  EmptyState,
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
  FoldingRowGroup,
  Heading,
  Input,
  Page,
  PageBreadcrumb,
  PageBreadcrumbLink,
  RefusalNote,
  RelativeTime,
  RowAction,
  RowLines,
  SettingInput,
  SettingRow,
  SettingsSection,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  TableTime,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import { CircleAlert, Clock, InfinityIcon, Plus } from "lucide-react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import {
  agentPagesQuery,
  agentSummariesQuery,
  apiKeysQuery,
  queryKeysOf,
} from "../api/queries.ts";
import {
  type ManagedPermission,
  permissionReason,
  refusalText,
  useHasPermission,
  useMe,
  useRole,
} from "../auth/guard.tsx";
import { API_KEY_NAME_MAX } from "../auth/limits.ts";
import { ReasonButton } from "../auth/reason-button.tsx";
import { useAgentsAllowing } from "../components/assigned-agents.ts";
import { LoadFailure } from "../components/load-failure.tsx";
import { focusFirstInvalid, MakingFoot } from "../components/making-foot.tsx";
import { SummaryDot } from "../components/member-table.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { SEARCH_MAX, SEARCH_SETTLE_MS } from "../components/search-term.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import { withNodes } from "../components/with-nodes.tsx";
import {
  errorKey,
  type MessageKey,
  type Translate,
  useI18n,
} from "../i18n/i18n.tsx";
import { credentialLifetimesQuery } from "./login-settings.tsx";

const ICON = "size-3.5 shrink-0";
const KEY_COPY = "-my-1 shrink-0 gap-1 px-1 text-caption";
// Room for a second line; a cell with one line keeps the 40px row.
const TWO_LINES = "py-1.5";

type IssueRequest = Pick<CreateApiKeyRequest, "kind" | "scopes"> & {
  name?: string;
  agent_id?: string;
  expires_at?: string;
};

const SCOPE_NAME: Record<SessionScope, MessageKey> = {
  "sessions:read": "apiKeys.scope.read",
  "sessions:write": "apiKeys.scope.write",
  "sessions:approve": "apiKeys.scope.approve",
  "sessions:control": "apiKeys.scope.control",
  "sessions:recover": "apiKeys.scope.recover",
};

// What the server lets each scope do (ACTION_SCOPES in packages/platform).
const SCOPE_HINT: Record<SessionScope, MessageKey> = {
  "sessions:read": "apiKeys.scopeHint.read",
  "sessions:write": "apiKeys.scopeHint.write",
  "sessions:approve": "apiKeys.scopeHint.approve",
  "sessions:control": "apiKeys.scopeHint.control",
  "sessions:recover": "apiKeys.scopeHint.recover",
};

type KeyKind = ApiKeyView["kind"];

const KIND_NAME: Record<KeyKind, MessageKey> = {
  personal: "apiKeys.kind.personal",
  agent: "apiKeys.kind.agent",
};

// A kind is not a state, so no state tone; the badge's words tell them apart.
const KIND_BADGE: Record<KeyKind, BadgeProps["variant"]> = {
  personal: "gray",
  agent: "blue",
};

// Who it acts as, what its issuer leaving does and which sessions it reaches:
// auth.ts apiKeyPrincipal, queries.ts liveApiKey, policy.ts viewerOf and
// agent_ceiling.
const KIND_FACTS: Record<KeyKind, readonly MessageKey[]> = {
  personal: [
    "apiKeys.guide.personal.actsAs",
    "apiKeys.guide.personal.issuerLeaves",
    "apiKeys.guide.personal.sessions",
  ],
  agent: [
    "apiKeys.guide.agent.actsAs",
    "apiKeys.guide.agent.issuerLeaves",
    "apiKeys.guide.agent.sessions",
    "apiKeys.guide.agent.startSession",
  ],
};

/** Each kind's section of "My account", its issuing page and its words. */
const SCREEN = {
  personal: {
    section: "api-keys",
    create: "/account/api-keys/new",
    title: "menu.personalKeys",
    intro: "apiKeys.personalIntro",
    newTitle: "apiKeys.newPersonalTitle",
    list: "apiKeys.listPersonal",
    empty: "apiKeys.emptyPersonal",
  },
  agent: {
    section: "agent-keys",
    create: "/account/api-keys/agents/new",
    title: "apiKeys.agentTitle",
    intro: "apiKeys.agentIntro",
    newTitle: "apiKeys.newAgentTitle",
    list: "apiKeys.listAgent",
    empty: "apiKeys.emptyAgent",
  },
} as const satisfies Record<
  KeyKind,
  {
    section: string;
    create: string;
    title: MessageKey;
    intro: MessageKey;
    newTitle: MessageKey;
    list: MessageKey;
    empty: MessageKey;
  }
>;

function KindBadge({ kind }: { readonly kind: KeyKind }) {
  const { t } = useI18n();
  return (
    <Badge variant={KIND_BADGE[kind]} data-kind={kind}>
      {t(KIND_NAME[kind])}
    </Badge>
  );
}

/** What a key of this kind does, read before one is made. */
function KeyKindGuide({ kind }: { readonly kind: KeyKind }) {
  const { t } = useI18n();
  return (
    <SettingsSection title={t("apiKeys.guideTitle")}>
      <ul className="m-0 flex max-w-[var(--werft-layout-reading-width)] list-disc flex-col gap-1 pl-4 text-control text-muted-foreground">
        {KIND_FACTS[kind].map((fact) => (
          <li key={fact}>{t(fact)}</li>
        ))}
      </ul>
    </SettingsSection>
  );
}

function keyRefusal(
  t: Translate,
  error: ApiError,
  permission: ManagedPermission,
  role: string | undefined,
): string {
  // A 403 (SCOPE_NOT_GRANTABLE) falls through: its sentence names scopes.
  if (error.code === "BAD_REQUEST")
    return `${t(errorKey(error.code))} ${error.message}`;
  return refusalText(t, error, permission, role);
}

/** Today in the browser's time zone, as an `<input type="date">` value. */
/** A local calendar day, `days` from today, as a date input's value. */
function localDay(days = 0): string {
  const day = new Date();
  day.setDate(day.getDate() + days);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

// A new agent key outlives its issuer, so it starts with an end date.
const AGENT_KEY_DEFAULT_DAYS = 90;

/** The end of the chosen day, in the browser's time zone. */
function expiryOf(day: string): string | undefined {
  return day ? new Date(`${day}T23:59:59`).toISOString() : undefined;
}

const SOON_MS = 7 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A live key that outlives its kind's maximum as it stands now: one with no
 * expiry, or one ending later than a key issued today could. Counted from
 * today, not from its issue, so an old key an owner applied the maximum to
 * (now + 30 days) is inside it.
 */
export function beyondLifetime(
  key: ApiKeyView,
  lifetimes: CredentialLifetimes | undefined,
): boolean {
  if (lifetimes === undefined || key.revoked_at !== null) return false;
  const maxDays =
    lifetimes[
      key.kind === "agent" ? "agent_key_max_days" : "personal_key_max_days"
    ];
  if (maxDays === null) return false;
  if (key.expires_at === null) return true;
  return new Date(key.expires_at).getTime() > Date.now() + maxDays * DAY_MS;
}

export function expiryState(
  expiresAt: string | null,
): "none" | "later" | "soon" | "expired" {
  if (expiresAt === null) return "none";
  const left = new Date(expiresAt).getTime() - Date.now();
  return left <= 0 ? "expired" : left <= SOON_MS ? "soon" : "later";
}

/**
 * The agents an agent's manager may bind a key to. Owners bind to any
 * agent and search for it instead, so they read none.
 */
function useAdministeredAgents() {
  const { read, agents } = useAgentsAllowing("api_key.manage");
  return { ...read, agents };
}

/**
 * Whether this person issues agent keys at all: a manager for every
 * agent, an agent's manager for that agent. While the agents load it is not yet
 * known, and the agent keys stay out of the way.
 */
function useIssuesAgentKeys(): boolean {
  const everyAgent = useHasPermission("api_key.manage");
  const mine = useAdministeredAgents();
  if (everyAgent) return true;
  // Counted, not `error`: a retry clears that, and the section it shows reads
  // the agents again as it mounts, so it would come and go without end.
  if (!mine.data) return mine.errorUpdateCount > 0;
  return (mine.agents?.length ?? 0) > 0;
}

/** The names of the agents the listed keys work for, asked for by id. */
function useAgentNames(
  ids: readonly string[],
): (id: string | null) => string | null {
  const { client } = useWerft();
  const everywhere = useHasPermission("api_key.manage");
  const unique = [...new Set(ids)];
  const named = useQuery({
    ...agentSummariesQuery(client, unique),
    enabled: everywhere && unique.length > 0,
  });
  const mine = useAdministeredAgents();
  const agents: readonly Agent[] =
    (everywhere ? named.data?.items : mine.agents) ?? [];
  return (id) => agents.find((agent) => agent.id === id)?.name ?? null;
}

/** Why this person cannot make a key of this kind, if they cannot. */
function useCreateReason(kind: KeyKind): string | undefined {
  const { t } = useI18n();
  const role = useRole();
  const own = useHasPermission("api_key.manage_own");
  const agentKeys = useIssuesAgentKeys();
  if (kind === "personal")
    return own ? undefined : permissionReason(t, "api_key.manage_own", role);
  return agentKeys ? undefined : t("apiKeys.noAgents");
}

/**
 * API keys, one section per kind laid out like GitHub's tokens: a list, a
 * separate page to make one, the secret shown once. A personal key acts as the
 * person who made it and stops with them; an agent key belongs to one agent and
 * keeps working after its issuer leaves.
 */
function KeysSection({ kind }: { readonly kind: KeyKind }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const navigate = useNavigate();
  const keys = useQuery(apiKeysQuery(client));
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const screen = SCREEN[kind];
  const reason = useCreateReason(kind);
  const ofKind = keys.data?.items.filter((key) => key.kind === kind) ?? [];
  const live = ofKind.filter((key) => key.revoked_at === null);
  const revoked = ofKind.filter((key) => key.revoked_at !== null);

  return (
    <SettingsSection
      id={screen.section}
      tabIndex={-1}
      title={t(screen.title)}
      description={t(screen.intro)}
      actions={
        <>
          {kind === "personal" ? (
            // Served by the API itself, outside the console's router.
            <TextLink
              href="/docs"
              target="_blank"
              newTabLabel={t("apiKeys.docsNewTab")}
            >
              {t("apiKeys.docsLink")}
            </TextLink>
          ) : null}
          <ReasonButton
            className={buttonVariants({ variant: "outline" })}
            reason={reason}
            onClick={() => void navigate({ to: screen.create })}
          >
            <Plus aria-hidden="true" className="size-4" />
            {t(screen.newTitle)}
          </ReasonButton>
        </>
      }
    >
      <OutcomeLine outcome={outcome} />
      {keys.isPending ? (
        <StatusScreen kind="loading" />
      ) : keys.error ? (
        isApiError(keys.error, "FORBIDDEN") ? (
          <StatusScreen kind="forbidden" />
        ) : (
          <LoadFailure error={keys.error} onRetry={() => void keys.refetch()} />
        )
      ) : (
        <>
          {live.length > 0 || revoked.length === 0 ? (
            <KeyList
              items={live}
              label={t(screen.list)}
              empty={t(screen.empty)}
              onOutcome={setOutcome}
            />
          ) : null}
          {revoked.length > 0 ? (
            <FoldingRowGroup
              as="h3"
              label={t("apiKeys.revokedKeys")}
              count={revoked.length}
              folded
            >
              <KeyList
                items={revoked}
                label={t("apiKeys.revokedKeys")}
                empty=""
                onOutcome={setOutcome}
              />
            </FoldingRowGroup>
          ) : null}
        </>
      )}
    </SettingsSection>
  );
}

export function PersonalKeys() {
  return <KeysSection kind="personal" />;
}

/** For who issues agent keys, or still lists one and can revoke it. */
export function useShowsAgentKeys(): boolean {
  const { client } = useWerft();
  const listed = useQuery(apiKeysQuery(client)).data?.items.some(
    (key) => key.kind === "agent",
  );
  return useIssuesAgentKeys() || listed === true;
}

export function AgentKeys() {
  return <KeysSection kind="agent" />;
}

/**
 * The organization admin key's place, held until it exists: no list, no
 * issuing, only what it will be. It belongs to the workspace, so it sits in
 * the workspace's settings, not beside the person's keys.
 */
export function OrgKeysScreen() {
  const { t } = useI18n();
  if (!useHasPermission("api_key.manage"))
    return (
      <Page title={t("menu.apiKeys")}>
        <StatusScreen kind="forbidden" />
      </Page>
    );
  return (
    <Page title={t("menu.apiKeys")} description={t("apiKeys.orgIntro")}>
      <SettingsSection
        title={t("apiKeys.orgIssued")}
        rows={
          <SettingRow
            title={t("apiKeys.orgPending")}
            description={t("apiKeys.orgPendingBody")}
          />
        }
      />
    </Page>
  );
}

function KeyId({
  id,
  onCopied,
}: {
  readonly id: string;
  readonly onCopied: (copied: boolean) => void;
}) {
  const { t } = useI18n();
  return (
    <span className="inline-flex max-w-full items-center gap-1">
      {/* The start tells keys apart; the name needs the room more. */}
      <Code className="min-w-0 truncate as-rows:whitespace-normal as-rows:wrap-anywhere md:max-w-20">
        {id}
      </Code>
      <CopyButton
        value={id}
        variant="ghost"
        size="sm"
        className={KEY_COPY}
        label={t("apiKeys.copy")}
        description={t("apiKeys.keyId", { id })}
        copiedMessage={t("apiKeys.copied")}
        iconClassName={ICON}
        onResult={(ok) => onCopied(ok)}
      />
    </span>
  );
}

const EXPIRY = {
  applied: { icon: Clock, tone: "caution", text: "apiKeys.lifetimeApplied" },
  soon: { icon: Clock, tone: "caution", text: "apiKeys.expiresSoon" },
  none: { icon: InfinityIcon, tone: "caution", text: "apiKeys.noExpiry" },
  expired: { icon: CircleAlert, tone: "danger", text: "apiKeys.expiredAt" },
  revoked: { icon: CircleAlert, tone: "danger", text: "apiKeys.revokedAt" },
} as const;

/**
 * Expiry, or revocation, in the state tokens: a key that never ends warns,
 * and one an owner gave an expiry says so from the moment it was given.
 * `named` puts the column's heading before a bare date, where none stands over it.
 */
function Expiry({
  of: key,
  named = false,
}: {
  readonly of: ApiKeyView;
  readonly named?: boolean;
}) {
  const { t, locale } = useI18n();
  const due = expiryState(key.expires_at);
  const live = due === "later" || due === "soon";
  const state = key.revoked_at
    ? "revoked"
    : live && key.lifetime_applied_at
      ? "applied"
      : due;
  const at = key.revoked_at ?? key.expires_at;
  const date = at ? <TableTime value={at} locale={locale} dateAlone /> : null;
  if (state === "later")
    return named ? (
      <>
        {t("apiKeys.column.expires")} {date}
      </>
    ) : (
      date
    );
  const { icon: Icon, tone, text } = EXPIRY[state];
  return (
    <span
      data-tone={tone}
      data-expiry={state}
      className="inline-flex max-w-full items-center gap-1 align-bottom font-medium text-[var(--werft-tone-fg)]"
    >
      <Icon aria-hidden="true" className={ICON} />
      <span className="min-w-0 truncate as-rows:whitespace-normal">
        {withNodes((vars) => t(text, vars), { at: date })}
      </span>
    </span>
  );
}

function KeyList({
  items,
  label,
  empty,
  onOutcome,
}: {
  readonly items: readonly ApiKeyView[];
  readonly label: string;
  readonly empty: string;
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const agentName = useAgentNames(
    items.flatMap((key) => (key.agent_id === null ? [] : [key.agent_id])),
  );
  // Only an owner reads the maximum lifetimes; anyone else sees the expiry.
  const lifetimes = useQuery(
    credentialLifetimesQuery(
      client,
      useHasPermission("installation.settings.manage"),
    ),
  ).data?.lifetimes;
  const [confirming, setConfirming] = useState<ApiKeyView | null>(null);

  const revoke = useMutation<RevokeApiKeyResponse, ApiError, ApiKeyView>({
    mutationFn: (key) =>
      unwrap(
        client.DELETE("/v1/api-keys/{id}", {
          params: { path: { id: key.id } },
        }),
      ),
    onMutate: () => onOutcome(null),
    onSuccess: async () => {
      setConfirming(null);
      onOutcome({ kind: "notice", text: t("apiKeys.revoked") });
      await queryClient.invalidateQueries({
        queryKey: queryKeysOf(client).apiKeys,
      });
    },
    onError: (error, key) => {
      setConfirming(null);
      onOutcome({
        kind: "error",
        text: keyRefusal(
          t,
          error,
          key.kind === "personal" ? "api_key.manage_own" : "api_key.manage",
          role,
        ),
      });
    },
  });

  // Keys whose latest ID copy failed; each row says so under its meta line.
  const [copyFailed, setCopyFailed] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  if (items.length === 0) {
    return <EmptyState framed title={empty} />;
  }

  return (
    <>
      <TableContainer label={label} framed>
        <Table aria-label={label} stackOnPhone>
          <TableHeader>
            <TableRow>
              <TableHead scope="col" ratio={2}>
                {t("apiKeys.column.name")}
              </TableHead>
              <TableHead scope="col" ratio={2}>
                {t("apiKeys.scopes")}
              </TableHead>
              <TableHead scope="col" ratio={0} variant="nowrap">
                {t("apiKeys.column.created")}
              </TableHead>
              <TableHead scope="col" ratio={0} variant="nowrap">
                {t("apiKeys.column.lastUsed")}
              </TableHead>
              <TableHead scope="col" ratio={0} variant="nowrap">
                {t("apiKeys.column.expires")}
              </TableHead>
              <TableHead scope="col" ratio={1}>
                {t("apiKeys.column.id")}
              </TableHead>
              <TableHead scope="col" ratio={0} variant="actions">
                <span className="sr-only">{t("members.column.actions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((key) => {
              const agent = agentName(key.agent_id);
              const name = key.name ?? t("apiKeys.unnamed");
              const title = agent === null ? name : `${agent} · ${name}`;
              const scopes = key.scopes
                .map((scope) => t(SCOPE_NAME[scope]))
                .join(", ");
              return (
                <TableRow key={key.id} data-revoked={key.revoked_at !== null}>
                  <TableCell
                    className={TWO_LINES}
                    summary={
                      // A phone shows the scopes nowhere else, so none is cut.
                      <span className="whitespace-normal">
                        <Expiry of={key} named />
                        <SummaryDot />
                        {scopes}
                      </span>
                    }
                  >
                    <RowLines>
                      <span className="flex min-w-0 flex-wrap items-center gap-x-2">
                        <Text
                          as="span"
                          weight="medium"
                          className="max-w-full truncate as-rows:whitespace-normal as-rows:wrap-anywhere"
                          data-key-name
                        >
                          {title}
                        </Text>
                        {beyondLifetime(key, lifetimes) ? (
                          <Badge variant="amber" data-beyond-lifetime="true">
                            {t("apiKeys.beyondLifetime")}
                          </Badge>
                        ) : null}
                      </span>
                      {key.revoked_by_other ? (
                        <Text
                          as="span"
                          variant="meta"
                          className="whitespace-pre-wrap wrap-anywhere"
                        >
                          {t("apiKeys.revokedByAdmin", {
                            reason: key.revoked_by_other.reason,
                          })}
                        </Text>
                      ) : null}
                    </RowLines>
                  </TableCell>
                  <TableCell className={cn(TWO_LINES, "whitespace-normal")}>
                    {scopes}
                  </TableCell>
                  <TableCell variant="nowrap" className={TWO_LINES}>
                    <TableTime
                      value={key.created_at}
                      locale={locale}
                      dateAlone
                    />
                    {/* A personal key is always the reader's own. */}
                    {key.kind === "agent" && key.created_by_user ? (
                      <Text
                        as="span"
                        variant="meta"
                        className="block max-w-32 truncate"
                        title={key.created_by_user.display_name}
                      >
                        {key.created_by_user.display_name}
                      </Text>
                    ) : null}
                  </TableCell>
                  <TableCell variant="nowrap">
                    {key.last_used_at === null ? (
                      t("apiKeys.neverUsed")
                    ) : (
                      <RelativeTime
                        value={key.last_used_at}
                        locale={locale}
                        tableForm
                      />
                    )}
                  </TableCell>
                  <TableCell variant="nowrap">
                    <Expiry of={key} />
                  </TableCell>
                  <TableCell>
                    <KeyId
                      id={key.id}
                      onCopied={(ok) =>
                        setCopyFailed((current) => {
                          const next = new Set(current);
                          if (ok) next.delete(key.id);
                          else next.add(key.id);
                          return next;
                        })
                      }
                    />
                    {copyFailed.has(key.id) ? (
                      <RefusalNote>{t("apiKeys.copyIdFailed")}</RefusalNote>
                    ) : null}
                  </TableCell>
                  <TableCell keepOnPhone variant="actions">
                    {key.revoked_at ? null : (
                      <RowAction
                        variant="danger"
                        disabled={revoke.isPending}
                        aria-label={t("apiKeys.revokeFor", {
                          key: `${t(KIND_NAME[key.kind])} · ${title} (${key.id})`,
                        })}
                        onClick={() => setConfirming(key)}
                      >
                        {t("apiKeys.revoke")}
                      </RowAction>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </TableContainer>
      <ConfirmDialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
        title={t("apiKeys.revokeTitle", { id: confirming?.id ?? "" })}
        consequence={t("apiKeys.revokeConsequence")}
        confirmLabel={t("apiKeys.revoke")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        busy={revoke.isPending}
        onConfirm={() => {
          if (confirming) revoke.mutate(confirming);
        }}
      />
    </>
  );
}

function ScopePicker({
  available,
  chosen,
  onChange,
  note,
  error,
}: {
  /** None is picked: the group's name is red, and the first box takes the keyboard. */
  readonly error: string | undefined;
  readonly available: readonly SessionScope[];
  readonly chosen: readonly SessionScope[];
  readonly onChange: (scopes: SessionScope[]) => void;
  /** What the list leaves out and why. */
  readonly note?: MessageKey;
}) {
  const { t } = useI18n();
  return (
    <FieldSet className="w-full gap-3">
      <FieldLegend
        variant="label"
        className="mb-2"
        data-invalid={error ? true : undefined}
      >
        {t("apiKeys.scopes")}
      </FieldLegend>
      {available.map((scope, index) => (
        <Field
          key={scope}
          orientation="horizontal"
          className="data-[invalid=true]:text-foreground"
        >
          <Checkbox
            checked={chosen.includes(scope)}
            onCheckedChange={(checked) =>
              onChange(
                checked === true
                  ? [...chosen, scope]
                  : chosen.filter((s) => s !== scope),
              )
            }
          />
          <FieldContent>
            <FieldLabel>
              {t(SCOPE_NAME[scope])} <code className="font-mono">{scope}</code>
            </FieldLabel>
            <FieldDescription>{t(SCOPE_HINT[scope])}</FieldDescription>
            <FieldError>{index === 0 ? error : undefined}</FieldError>
          </FieldContent>
        </Field>
      ))}
      {note ? <FieldDescription>{t(note)}</FieldDescription> : null}
    </FieldSet>
  );
}

function ExpiryField({
  value,
  onChange,
  hint = "apiKeys.expiresHint",
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly hint?: MessageKey;
}) {
  const { t } = useI18n();
  return (
    <Field>
      <FieldLabel>{t("apiKeys.expires")}</FieldLabel>
      <div>
        <Input
          type="date"
          className="w-auto"
          min={localDay()}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      </div>
      <FieldDescription>{t(hint)}</FieldDescription>
    </Field>
  );
}

function NameField({
  value,
  onChange,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  const { t } = useI18n();
  const example = "ci-deploy";
  const [before, after] = t("apiKeys.nameHint").split(example);
  return (
    <Field>
      <FieldLabel>{t("apiKeys.name")}</FieldLabel>
      <SettingInput
        kind="text"
        autoComplete="off"
        maxLength={API_KEY_NAME_MAX}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      <FieldDescription>
        {before}
        <span className="whitespace-nowrap">{example}</span>
        {after}
      </FieldDescription>
    </Field>
  );
}

/** The request's name: blank is none, as the server would trim it to. */
function nameOf(value: string): { name?: string } {
  const name = value.trim();
  return name ? { name } : {};
}

function useIssue(
  permission: ManagedPermission,
  onOutcome: (outcome: Outcome | null) => void,
) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  return useMutation<CreateApiKeyResponse, ApiError, IssueRequest>({
    mutationFn: (body) => unwrap(client.POST("/v1/api-keys", { body })),
    // The response carries the secret; keep it nowhere but the screen.
    gcTime: 0,
    onMutate: () => onOutcome(null),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: queryKeysOf(client).apiKeys }),
    onError: (error) =>
      onOutcome({
        kind: "error",
        text: keyRefusal(t, error, permission, role),
      }),
  });
}

/**
 * Making a key is a page of its own; once made, the same page shows the
 * secret in its place. It lives in this page's state only, so leaving,
 * going back or reloading drops it, and nothing new is issued from here
 * while it shows.
 */
function NewKeyScreen({ kind }: { readonly kind: KeyKind }) {
  const { t } = useI18n();
  const screen = SCREEN[kind];
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const issue = useIssue(
    kind === "personal" ? "api_key.manage_own" : "api_key.manage",
    setOutcome,
  );
  const issued = issue.data;

  return (
    <Page
      title={t(screen.newTitle)}
      // An agent key's guide below says all its introduction does.
      description={kind === "personal" ? t(screen.intro) : undefined}
      breadcrumb={
        <PageBreadcrumb label={t("shell.breadcrumb")}>
          <PageBreadcrumbLink asChild>
            <Link
              to="/account"
              hash={screen.section}
              // The list is this page's parent, not the page itself.
              activeOptions={{ exact: true }}
            >
              {t(screen.title)}
            </Link>
          </PageBreadcrumbLink>
        </PageBreadcrumb>
      }
    >
      {outcome?.kind === "error" ? <OutcomeLine outcome={outcome} /> : null}
      {issued ? (
        <IssuedSecret issued={issued} />
      ) : (
        <>
          <KeyKindGuide kind={kind} />
          {kind === "personal" ? (
            <PersonalKeyForm
              busy={issue.isPending}
              send={(body) => issue.mutate(body)}
            />
          ) : (
            <AgentKeyForm
              busy={issue.isPending}
              send={(body) => issue.mutate(body)}
            />
          )}
        </>
      )}
    </Page>
  );
}

export function NewApiKeyScreen() {
  return <NewKeyScreen kind="personal" />;
}

export function NewAgentKeyScreen() {
  return <NewKeyScreen kind="agent" />;
}

function IssuedSecret({ issued }: { readonly issued: CreateApiKeyResponse }) {
  const { t } = useI18n();
  const [failed, setFailed] = useState(false);
  const secretRef = useRef<HTMLInputElement>(null);
  const kind = issued.key.kind;
  // The form it replaces held focus; put it on the value so it is not missed.
  useEffect(() => {
    secretRef.current?.focus();
  }, []);
  return (
    <section
      className="flex flex-col gap-4"
      data-status="secret"
      aria-label={t("apiKeys.secretTitle")}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Heading>{t("apiKeys.createdTitle")}</Heading>
        <KindBadge kind={kind} />
      </div>
      <Alert variant="amber" className="border-0">
        <p className="m-0">{t("apiKeys.secretOnce")}</p>
      </Alert>
      <Field>
        <FieldLabel>{t("apiKeys.secret")}</FieldLabel>
        <div className="flex max-w-[var(--werft-layout-reading-width)] items-center gap-2">
          <Input
            ref={secretRef}
            className="min-w-0 flex-1 font-mono"
            type="text"
            readOnly
            value={issued.secret}
            onFocus={(event) => event.target.select()}
          />
          <CopyButton
            value={issued.secret}
            className="shrink-0"
            label={t("apiKeys.copy")}
            copiedLabel={t("apiKeys.copied")}
            copiedMessage={t("apiKeys.copied")}
            iconClassName="size-4"
            fallbackField={secretRef}
            onResult={(ok) => setFailed(!ok)}
          />
        </div>
      </Field>
      {failed ? <RefusalNote>{t("apiKeys.copyFailed")}</RefusalNote> : null}
      <Text variant="meta" className="[overflow-wrap:anywhere]">
        {t("apiKeys.keyId", { id: issued.key.id })}
      </Text>
      <div>
        <Link
          to="/account"
          hash={SCREEN[kind].section}
          data-slot="button"
          className={buttonVariants({ variant: "outline" })}
        >
          {t("apiKeys.toList")}
        </Link>
      </div>
    </section>
  );
}

interface FormProps {
  readonly busy: boolean;
  readonly send: (body: IssueRequest) => void;
}

// The key form sits on the page, not in a card: a 16px body with 16px gaps,
// then cancel and generate 16px below it, with no sunken strip.
const FORM_BODY = "flex flex-col items-start gap-4";

function FormFoot({
  kind,
  reason,
  busy,
}: {
  readonly kind: KeyKind;
  readonly reason: string | undefined;
  readonly busy: boolean;
}) {
  const { t } = useI18n();
  const reasonId = useId();
  return (
    <MakingFoot reason={reason} reasonId={reasonId}>
      <Button asChild variant="outline">
        <Link to="/account" hash={SCREEN[kind].section}>
          {t("common.cancel")}
        </Link>
      </Button>
      <Button
        type="submit"
        disabled={busy}
        aria-disabled={reason !== undefined || undefined}
        aria-describedby={reason === undefined ? undefined : reasonId}
      >
        {t("apiKeys.generate")}
      </Button>
    </MakingFoot>
  );
}

function PersonalKeyForm({ busy, send }: FormProps) {
  const held = useMe()?.scopes ?? [];
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<SessionScope[]>(["sessions:read"]);
  const [expires, setExpires] = useState("");
  const { t } = useI18n();
  const [tried, setTried] = useState(false);
  const reason = useCreateReason("personal");
  const granted = scopes.filter((scope) => held.includes(scope));

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (reason !== undefined) return;
    if (granted.length === 0) {
      setTried(true);
      focusFirstInvalid(event.currentTarget);
      return;
    }
    const expiresAt = expiryOf(expires);
    send({
      kind: "personal",
      ...nameOf(name),
      scopes: granted,
      ...(expiresAt ? { expires_at: expiresAt } : {}),
    });
  };

  return (
    <div>
      <form className="grid gap-4" onSubmit={submit}>
        <div className={FORM_BODY}>
          <NameField value={name} onChange={setName} />
          <ScopePicker
            available={held}
            chosen={scopes}
            onChange={setScopes}
            note="apiKeys.answersByPeople"
            error={
              tried && granted.length === 0
                ? t("apiKeys.agentNeedsScope")
                : undefined
            }
          />
          <ExpiryField value={expires} onChange={setExpires} />
        </div>
        <FormFoot kind="personal" reason={reason} busy={busy} />
      </form>
    </div>
  );
}

function AgentKeyForm({ busy, send }: FormProps) {
  const { t } = useI18n();
  const { client } = useWerft();
  const held = useMe()?.scopes ?? [];
  const everywhere = useHasPermission("api_key.manage");
  // Owners search every agent on the server, a page at a time;
  // an agent's manager picks from the agents they administer.
  const [term, setTerm] = useState("");
  const q = term.trim() || undefined;
  const searched = useInfiniteQuery({
    ...agentPagesQuery(client, q),
    enabled: everywhere,
  });
  const mine = useAdministeredAgents();
  const agents: readonly Agent[] =
    (everywhere
      ? searched.data?.pages.flatMap((page) => page.items)
      : mine.agents) ?? [];
  const pending = everywhere ? searched.isPending : mine.isPending;
  const agentsError = ((everywhere ? searched.error : mine.error) ??
    null) as ApiError | null;
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<SessionScope[]>(["sessions:read"]);
  // As the agent managers picker: the input's text is held so editing it after
  // a choice drops the choice.
  const [text, setText] = useState("");
  const [chosenAgent, setChosenAgent] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [expires, setExpires] = useState(() =>
    localDay(AGENT_KEY_DEFAULT_DAYS),
  );
  const pickerId = useId();
  const [tried, setTried] = useState(false);

  // What the key would actually carry; the button judges by these.
  const granted = scopes.filter((scope) => held.includes(scope));
  // Only an unsearched, fully read list proves there is no agent at all.
  const noAgents =
    !pending &&
    agents.length === 0 &&
    (!everywhere || (q === undefined && !searched.hasNextPage));

  const reason = agentsError
    ? t(errorKey(agentsError.code))
    : noAgents && chosenAgent === null
      ? t("apiKeys.noAgents")
      : undefined;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (reason !== undefined) return;
    // The browser blocks a past date before submitting; a test DOM may not.
    if (expires !== "" && expires < localDay()) {
      event.currentTarget.reportValidity();
      return;
    }
    if (!chosenAgent || granted.length === 0) {
      setTried(true);
      focusFirstInvalid(event.currentTarget);
      return;
    }
    const expiresAt = expiryOf(expires);
    send({
      kind: "agent",
      ...nameOf(name),
      agent_id: chosenAgent.id,
      scopes: granted,
      ...(expiresAt ? { expires_at: expiresAt } : {}),
    });
  };

  return (
    <div>
      <form className="grid gap-4" onSubmit={submit}>
        <div className={FORM_BODY}>
          <Field>
            <FieldLabel htmlFor={pickerId}>{t("apiKeys.agent")}</FieldLabel>
            <div className="w-full max-w-(--werft-setting-field-width)">
              <Combobox
                id={pickerId}
                options={agents.map((agent) => ({
                  value: agent.id,
                  label: agent.name,
                  description: agent.slug,
                }))}
                value={chosenAgent?.id ?? null}
                inputValue={text}
                onInputValueChange={(next) => {
                  setText(next);
                  setChosenAgent((current) =>
                    current && current.name !== next ? null : current,
                  );
                }}
                onValueChange={(value, option) =>
                  setChosenAgent({ id: value, name: option.label })
                }
                maxLength={SEARCH_MAX}
                filter={everywhere ? "none" : "internal"}
                onQueryChange={everywhere ? setTerm : undefined}
                debounceMs={SEARCH_SETTLE_MS}
                hasMore={everywhere && searched.hasNextPage}
                onLoadMore={() => void searched.fetchNextPage()}
                placeholder={t("apiKeys.agentSearch")}
                loading={everywhere ? searched.isFetching : mine.isPending}
                loadingMessage={t("apiKeys.agentLoading")}
                emptyMessage={t(
                  noAgents ? "apiKeys.noAgents" : "apiKeys.agentEmpty",
                )}
                resultCountMessage={(count) =>
                  t("apiKeys.agentCount", { count })
                }
              />
            </div>
            <FieldDescription>{t("apiKeys.agentHint")}</FieldDescription>
            <FieldError>
              {tried && chosenAgent === null
                ? t("apiKeys.pickAgent")
                : undefined}
            </FieldError>
          </Field>
          <NameField value={name} onChange={setName} />
          <ScopePicker
            available={held}
            chosen={scopes}
            onChange={setScopes}
            note="apiKeys.answersByPeople"
            error={
              tried && granted.length === 0
                ? t("apiKeys.agentNeedsScope")
                : undefined
            }
          />
          <ExpiryField
            value={expires}
            onChange={setExpires}
            hint="apiKeys.agentExpiresHint"
          />
        </div>
        <FormFoot kind="agent" reason={reason} busy={busy} />
      </form>
    </div>
  );
}
