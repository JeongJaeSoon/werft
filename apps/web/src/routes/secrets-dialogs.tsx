import { useQueryClient } from "@tanstack/react-query";
import { type ApiClient, type ApiError, unwrap } from "@werft-ai/client";
import type { EgressDestination, EgressEntryMethod } from "@werft-ai/contracts";
import { keptAddress, PACKAGE_FILE_HOSTS } from "@werft-ai/core/forms";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  Code,
  Combobox,
  ConfirmDialog,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  formatTableDateTime,
  Input,
  KeyValueList,
  NativeSelect,
  NativeSelectOption,
  RefusalNote,
  Text,
} from "@werft-ai/ui";
import { ChevronRight, Plus } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { queryKeysOf } from "../api/queries.ts";
import { refusalText, useHasPermission, useRole } from "../auth/guard.tsx";
import { settingsChanged } from "../components/agent-settings-conflict.tsx";
import type { Outcome } from "../components/outcome.tsx";
import { reasonCode } from "../components/refusal.ts";
import { useScreenWrite } from "../components/screen-write.ts";
import {
  SavedNow,
  SettingsConflict,
} from "../components/settings-conflict.tsx";
import {
  type Locale,
  type MessageKey,
  type Translate,
  useI18n,
} from "../i18n/i18n.tsx";
import {
  blockedOver,
  ENTRY_METHODS,
  narrowedRow,
  READ_ONLY,
} from "./network-access-rules.tsx";
import {
  covers,
  names,
  neverUsed,
  packageFilesOf,
  parseAddress,
  type Secret,
  sameAddress,
  sameNames,
  secretAddress,
  secretAddresses,
  secretKeys,
  secretName,
  type WorkspaceSecret,
  withoutValue,
  workspaceSecretsQuery,
} from "./secrets-data.ts";
import {
  KNOWN_ADDRESSES,
  type Placement,
  suggestedFor,
} from "./secrets-known.ts";
import { FormDialog } from "./settings-entries.tsx";

/** Where the secrets are kept: null for the workspace. */
export type SecretOwner = { readonly id: string; readonly name: string } | null;

const BEARER = "Authorization: Bearer";

const BASIC = "Authorization: Basic";

export const changedOn = (locale: Locale, at: string) =>
  formatTableDateTime(at, locale, { now: Date.now(), dateAlone: true });

/** The last day a request carried it, which is a UTC date. */
export const lastUsedText = (t: Translate, locale: Locale, secret: Secret) =>
  secret.last_used_on === null
    ? t("secrets.never")
    : formatTableDateTime(secret.last_used_on, locale, {
        timeZone: "UTC",
        dateAlone: true,
      });

/** When the value was last put in and by whom. */
export const changedText = (t: Translate, locale: Locale, secret: Secret) =>
  `${changedOn(locale, secret.updated_at)} · ${secret.updated_by_name ?? t("secrets.unknownPerson")}`;

function refusalOf(
  t: Translate,
  error: ApiError,
  owner: SecretOwner,
  role: string | undefined,
) {
  if (error.code === "ALREADY_EXISTS") return t("secrets.error.taken");
  if (error.code === "NOT_FOUND") return t("secrets.error.gone");
  if (reasonCode(error) === "env_name_refused")
    return t("secrets.error.reserved");
  if (reasonCode(error) === "credential_route_host")
    return t("secrets.error.takenAddress");
  if (error.code === "BAD_REQUEST") return t("secrets.error.refused");
  return refusalText(
    t,
    error,
    owner === null ? "workspace.manage" : "agent.manage",
    role,
  );
}

/** A write to one place's secrets; the value typed is dropped with the dialog. */
function useSecretWrite<V>(
  owner: SecretOwner,
  write: (client: ApiClient, variables: V) => Promise<unknown>,
  onDone: () => void,
  /** The rules it was made on are not the saved ones; nothing was saved. */
  onChanged?: () => void,
  onRefused?: (refused: ApiError) => void,
) {
  const [error, setError] = useState<string | null>(null);
  const sent = useScreenWrite(
    write,
    {
      refusal: (t, refused, role) => refusalOf(t, refused, owner, role),
      // One made again is no longer among what a change of team cut.
      reread: (client) => [
        ...secretKeys(client),
        ...(owner === null ? [] : [queryKeysOf(client).agent(owner.id)]),
      ],
      after: "settled",
      gcTime: 0,
    },
    {
      onDone,
      onRefused: (text, refused) => {
        if (onChanged && settingsChanged(refused)) return onChanged();
        setError(text);
        onRefused?.(refused);
      },
    },
  );
  return {
    error,
    pending: sent.isPending,
    send: (variables: V) => {
      setError(null);
      sent.mutate(variables);
    },
  };
}

type Attached = "read_only" | "all";
const ATTACHED_HINTS = {
  read_only: "secrets.requestsFor.readOnlyHint",
  all: "secrets.requestsFor.allHint",
} as const satisfies Record<Attached, MessageKey>;

/** Which requests a workspace's secret is attached to, as the list says it. */
type Rules = {
  readonly methods: EgressEntryMethod[] | null;
  readonly path_patterns: string[];
  readonly follows_allowed: boolean;
};
/** How each choice is saved. */
const RULES: Record<Attached, Rules> = {
  read_only: {
    methods: [...READ_ONLY],
    path_patterns: [],
    follows_allowed: true,
  },
  all: { methods: null, path_patterns: [], follows_allowed: false },
};
const rulesOf = ({
  methods,
  path_patterns,
  follows_allowed,
}: Secret): Rules => ({ methods, path_patterns, follows_allowed });
const rulesText = (t: Translate, { methods, path_patterns }: Rules) => [
  ...(methods
    ? [t("secrets.requestsFor.methods", { methods: methods.join(", ") })]
    : []),
  ...(path_patterns.length > 0
    ? [t("secrets.requestsFor.paths", { paths: path_patterns.join(", ") })]
    : []),
];

/** The choice saved rules stand for; null for limits of their own. */
const attachedOf = (rules: Rules): Attached | null =>
  rules.follows_allowed ? "read_only" : narrowedRow(rules) ? null : "all";

/** With no methods named, a secret also goes as its address is allowed. */
const methodsOf = (choice: Attached) =>
  choice === "all" ? [...ENTRY_METHODS] : null;

/** Which requests a workspace's secret is attached to. */
function AttachedTo({
  choice,
  onChange,
  children,
}: {
  readonly choice: Attached | null;
  readonly onChange: (choice: Attached) => void;
  readonly children?: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <Field>
      <FieldLabel>{t("secrets.requestsFor")}</FieldLabel>
      <NativeSelect
        value={choice ?? ""}
        onChange={(event) => onChange(event.currentTarget.value as Attached)}
      >
        {choice === null ? (
          <NativeSelectOption value="">
            {t("secrets.requestsFor.own")}
          </NativeSelectOption>
        ) : null}
        {(Object.keys(ATTACHED_HINTS) as Attached[]).map((one) => (
          <NativeSelectOption key={one} value={one}>
            {t(`networkAccess.rules.${one}`)}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {choice === null ? null : (
        <FieldDescription>{t(ATTACHED_HINTS[choice])}</FieldDescription>
      )}
      {children}
    </Field>
  );
}

function SecretValue({
  name,
  label,
  hint,
  problem,
  optional = false,
}: {
  readonly name: string;
  readonly label: string;
  readonly hint: string;
  readonly problem: MessageKey | undefined;
  readonly optional?: boolean;
}) {
  const { t } = useI18n();
  return (
    <Field>
      <FieldLabel>{label}</FieldLabel>
      <Input
        name={name}
        type="password"
        aria-required={!optional}
        autoComplete="off"
        spellCheck={false}
      />
      <FieldDescription>{hint}</FieldDescription>
      <FieldError>{problem && t(problem)}</FieldError>
    </Field>
  );
}

type Problems = Readonly<Record<string, MessageKey>>;

/** What is wrong with each field. */
function useProblems() {
  const [problems, setProblems] = useState<Problems>({});
  return {
    problems,
    /** Whether nothing is wrong. */
    settle: (found: Record<string, MessageKey | null>) => {
      const wrong = Object.entries(found).flatMap(([field, key]) =>
        key === null ? [] : [[field, key] as const],
      );
      setProblems(Object.fromEntries(wrong));
      return wrong.length === 0;
    },
    clear: (field: string) =>
      setProblems((now) => {
        const { [field]: gone, ...others } = now;
        // The same object draws nothing: a draw between a select's input and
        // change events would put its old choice back.
        return gone === undefined ? now : others;
      }),
  };
}

// What each text must look like. Which names and headers Werft keeps for itself
// is the server's to say, in its refusal.
const NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
const VALUE = /^[!-~]{8,4096}$/;
const HEADER = /^[a-z0-9][a-z0-9_-]*$/;

const valueProblem = (value: string): MessageKey | null =>
  VALUE.test(value) ? null : "secrets.error.value";

/** What seldom needs a change, folded beside what it is now. */
function Folded({
  parts,
  open,
  onToggle,
  children,
}: {
  /** What is chosen inside. */
  readonly parts: readonly string[];
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly children: ReactNode;
}) {
  const { t } = useI18n();
  const insideId = useId();
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={insideId}
        className="group flex min-h-7 cursor-pointer items-center gap-2 rounded-control text-start max-lg:min-h-11"
        onClick={onToggle}
      >
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground transition-transform group-aria-expanded:rotate-90 motion-reduce:transition-none"
        />
        <Text as="span" weight="medium" className="shrink-0">
          {t("connection.advanced")}
        </Text>{" "}
        <Text as="span" variant="sub">
          {parts.join(" · ")}
        </Text>
      </button>
      <div id={insideId} hidden={!open}>
        <div className="flex flex-col gap-4 pt-3">{children}</div>
      </div>
    </div>
  );
}

/** A new secret goes with reads only, until someone picks more. */
const FIRST_ATTACHED: Attached = "read_only";

function AddSecret({
  owner,
  own,
  workspace,
  addresses,
  opener,
  onDone,
  onClose,
}: {
  readonly owner: SecretOwner;
  /** The secrets kept in the same place. */
  readonly own: readonly Secret[];
  /** For an agent, the workspace's, which its own replace. */
  readonly workspace: readonly Secret[];
  /** The addresses allowed or blocked apart; undefined until they are read. */
  readonly addresses: readonly EgressDestination[] | undefined;
  readonly opener: HTMLElement | null;
  /** Told what was done, for the page to say. */
  readonly onDone: (text: string) => void;
  readonly onClose: () => void;
}) {
  const { t } = useI18n();
  const opens = useHasPermission("workspace.manage");
  const { problems, settle, clear } = useProblems();
  const [typedName, setTypedName] = useState<string | null>(null);
  const [address, setAddress] = useState("");
  const to = parseAddress(address);
  const known =
    to?.port === 443
      ? KNOWN_ADDRESSES.find((one) => one.address === to.host)
      : undefined;
  // What the address fills in, until the reader says otherwise.
  const name = typedName ?? known?.name ?? "";
  const [placed, setPlaced] = useState<{
    readonly placement: Placement;
    readonly header: string;
  } | null>(null);
  const { placement, header: headerName } = placed ?? {
    placement: known?.placement ?? "bearer",
    header: known?.header ?? "",
  };
  const header = placement === "header";
  const [unfolded, setUnfolded] = useState(false);
  const [attached, setAttached] = useState<Attached>(FIRST_ATTACHED);
  const { error, pending, send } = useSecretWrite(
    owner,
    (client, form: FormData) => {
      const body = {
        name: name.trim(),
        hosts: to === null ? [] : [to],
        fields: [
          {
            field_no: 1,
            env_name: name.trim(),
            value: String(form.get("value")),
            ...(placement === "header"
              ? { placement, param_name: headerOf(headerName) }
              : {
                  placement,
                  ...(placement === "basic_password" && known?.prefix
                    ? { fake_prefix: known.prefix }
                    : {}),
                }),
          },
        ],
      };
      return owner === null
        ? unwrap(
            client.POST("/v1/workspace/api-connections", {
              body: { ...body, methods: methodsOf(attached) },
            }),
          )
        : unwrap(
            client.POST("/v1/agents/{id}/api-connections", {
              params: { path: { id: owner.id } },
              body,
            }),
          );
    },
    () => {
      onDone(t("secrets.form.saved", { name: name.trim() }));
    },
    undefined,
    // A refusal that is not about what shows may be about what is folded away.
    (refused) => {
      const why = reasonCode(refused);
      if (
        refused.code === "BAD_REQUEST" &&
        why !== "env_name_refused" &&
        why !== "credential_route_host"
      )
        setUnfolded(true);
    },
  );
  const named = (secret: Secret) =>
    secret.fields.some(({ env_name }) => env_name === name.trim());
  const overridden = workspace.find(named);
  const blocked =
    to !== null &&
    blockedOver({ agent_id: owner?.id ?? null, ...to }, addresses ?? []);
  // A workspace's that this one replaces keeps its address open for it.
  const opened =
    opens ||
    (to !== null &&
      overridden?.opens_hosts === true &&
      !withoutValue(overridden) &&
      overridden.hosts.some((host) => sameAddress(host, to)));
  const allowed = to !== null && addresses?.some((row) => covers(row, to));
  // Said once the addresses are read.
  const staysBlocked =
    to !== null && addresses !== undefined && (blocked || !(opened || allowed));
  const files = to?.port === 443 ? PACKAGE_FILE_HOSTS[to.host] : undefined;
  const filesToo =
    files !== undefined &&
    !blocked &&
    (opens ||
      (overridden !== undefined && packageFilesOf(overridden).includes(files)));
  // The registry takes the value, and where it sends a download on to is shut.
  const filesAt = files !== undefined && { host: files, port: 443 };
  const filesShut =
    filesAt &&
    addresses !== undefined &&
    !staysBlocked &&
    !filesToo &&
    (blockedOver({ agent_id: owner?.id ?? null, ...filesAt }, addresses) ||
      !addresses.some((row) => covers(row, filesAt)));
  // Nothing wrong can be folded away, where nobody would find it.
  const wrong = header && (headerName.trim() === "" || "header" in problems);
  return (
    <FormDialog
      open
      onOpenChange={onClose}
      opener={opener}
      pending={pending}
      title={t("secrets.add")}
      description={
        owner === null
          ? t("secrets.add.workspace")
          : t("secrets.add.agent", { agent: owner.name })
      }
      error={error}
      submitLabel={t("secrets.form.save")}
      pendingLabel={t("secrets.form.saving")}
      onSubmit={(form) => {
        // Sent by Enter, the field was not left.
        setAddress(keptAddress(address));
        const wrongHeader = header && !HEADER.test(headerOf(headerName));
        if (wrongHeader) setUnfolded(true);
        const right = settle({
          name: !NAME.test(name.trim())
            ? "secrets.error.name"
            : own.some(named)
              ? "secrets.error.taken"
              : null,
          value: valueProblem(String(form.get("value"))),
          address: to === null ? "secrets.error.address" : null,
          header: wrongHeader ? "secrets.error.header" : null,
        });
        if (right) send(form);
      }}
    >
      <div
        className="flex flex-col gap-4"
        onInput={(event) => clear((event.target as HTMLInputElement).name)}
      >
        <Field>
          <FieldLabel>{t("secrets.form.name")}</FieldLabel>
          <Input
            name="name"
            className="font-mono"
            placeholder="NOTION_API_KEY"
            aria-required
            maxLength={64}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            value={name}
            onChange={(event) => setTypedName(event.currentTarget.value)}
          />
          <FieldDescription>{t("secrets.form.nameHint")}</FieldDescription>
          {overridden ? (
            <FieldDescription role="status">
              {t("secrets.form.overrides")}
            </FieldDescription>
          ) : null}
          <FieldError>{problems.name && t(problems.name)}</FieldError>
        </Field>
        <SecretValue
          name="value"
          label={t("secrets.form.value")}
          hint={t("secrets.form.valueHint")}
          problem={problems.value}
        />
        <Field>
          <FieldLabel>{t("secrets.form.address")}</FieldLabel>
          <Combobox
            name="address"
            inputMode="url"
            placeholder="api.notion.com"
            aria-required
            freeText
            keep={keptAddress}
            filter="none"
            emptyMessage={null}
            options={suggestedFor(address, name).map((one) => ({
              value: one.address,
              label: one.address,
              end: <Text variant="meta">{one.service}</Text>,
            }))}
            inputValue={address}
            onInputValueChange={(next) => {
              setAddress(next);
              clear("address");
              // An emptied name is filled in again, a typed one never.
              if (typedName === "") setTypedName(null);
              if (typedName === null || typedName === "") clear("name");
            }}
          />
          <FieldDescription>
            {t(
              filesToo
                ? "secrets.form.packageFiles"
                : "secrets.form.addressHint",
            )}
          </FieldDescription>
          {staysBlocked ? (
            <FieldDescription role="status">
              {t("secrets.form.staysBlocked")}
            </FieldDescription>
          ) : null}
          {filesShut ? (
            <FieldDescription role="status">
              {t("secrets.form.packageFilesShut", { address: filesAt.host })}
            </FieldDescription>
          ) : null}
          <FieldError>{problems.address && t(problems.address)}</FieldError>
        </Field>
        <Folded
          parts={[
            header && headerName.trim() !== ""
              ? t("secrets.form.headerOf", { header: headerName.trim() })
              : t(PLACEMENTS[placement]),
            ...(owner === null ? [t(`networkAccess.rules.${attached}`)] : []),
          ]}
          open={unfolded}
          onToggle={() => setUnfolded(!unfolded || wrong)}
        >
          <Field>
            <FieldLabel>{t("secrets.form.placement")}</FieldLabel>
            <NativeSelect
              name="placement"
              value={placement}
              onChange={(event) =>
                setPlaced({
                  placement: event.currentTarget.value as Placement,
                  header: headerName,
                })
              }
            >
              {(Object.keys(PLACEMENTS) as Placement[]).map((one) => (
                <NativeSelectOption key={one} value={one}>
                  {t(PLACEMENTS[one])}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            {placement === "basic_password" ? (
              <FieldDescription>{t("secrets.form.basicHint")}</FieldDescription>
            ) : null}
          </Field>
          {header ? (
            <Field>
              <FieldLabel>{t("secrets.form.header")}</FieldLabel>
              <Input
                name="header"
                placeholder="X-API-Key"
                aria-required
                autoComplete="off"
                spellCheck={false}
                value={headerName}
                onChange={(event) =>
                  setPlaced({ placement, header: event.currentTarget.value })
                }
              />
              <FieldError>{problems.header && t(problems.header)}</FieldError>
            </Field>
          ) : null}
          {owner === null ? (
            <AttachedTo choice={attached} onChange={setAttached} />
          ) : null}
        </Folded>
      </div>
    </FormDialog>
  );
}

const PLACEMENTS = {
  bearer: "secrets.form.bearer",
  basic_password: "secrets.form.basic",
  header: "secrets.form.otherHeader",
} as const satisfies Record<Placement, MessageKey>;

const headerOf = (typed: string) => typed.trim().toLowerCase();

const placementText = ({ placement, param_name }: Secret["fields"][number]) => {
  if (placement === "bearer") return BEARER;
  if (placement === "basic_password") return BASIC;
  return param_name ?? placement;
};

/**
 * A new value for a saved secret, or its end; of a workspace's also which
 * requests it is attached to, without its value typed again.
 */
function ChangeSecret({
  owner,
  secret,
  opener,
  onDelete,
  onDone,
  onClose,
}: {
  readonly owner: SecretOwner;
  readonly secret: Secret;
  readonly opener: HTMLElement | null;
  readonly onDelete: () => void;
  /** Told what was done, for the page to say. */
  readonly onDone: (text: string) => void;
  readonly onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const { problems, settle, clear } = useProblems();
  const name = secretName(secret);
  const attachable = owner === null;
  // What the choice was begun on; the list may be read again meanwhile.
  const [seen, setSeen] = useState(rulesOf(secret));
  const saved = attachable ? attachedOf(seen) : null;
  const [attached, setAttached] = useState(saved);
  // Limits of its own are told inside.
  const [unfolded, setUnfolded] = useState(attachable && saved === null);
  const [conflict, setConflict] = useState(false);
  const [readAgain, setReadAgain] = useState(false);
  const role = useRole();
  const cache = useQueryClient();
  const { client } = useWerft();
  const mayKeep = attachable && !withoutValue(secret);
  const typedIn = (form: FormData) =>
    secret.fields.map(({ field_no }) => ({
      field_no,
      value: String(form.get(`value-${field_no}`)),
    }));
  const keeps = (form: FormData) =>
    mayKeep && typedIn(form).every(({ value }) => value === "");
  const { error, pending, send } = useSecretWrite(
    owner,
    async (client, form: FormData) => {
      if (attached !== null && attached !== saved) {
        await unwrap(
          client.PATCH("/v1/workspace/api-connections/{id}", {
            params: { path: { id: secret.id } },
            body: {
              methods: methodsOf(attached),
              // Either choice has no limit of its own.
              ...(seen.path_patterns.length ? { path_patterns: [] } : {}),
              expected_rules: seen,
            },
          }),
        );
        // The value below may be refused: this is saved all the same.
        setSeen(RULES[attached]);
      }
      if (keeps(form)) return;
      const body = { fields: typedIn(form) };
      return owner === null
        ? unwrap(
            client.PUT("/v1/workspace/api-connections/{id}/key", {
              params: { path: { id: secret.id } },
              body,
            }),
          )
        : unwrap(
            client.PUT("/v1/agents/{id}/api-connections/{connection_id}/key", {
              params: { path: { id: owner.id, connection_id: secret.id } },
              body,
            }),
          );
    },
    () => {
      onDone(t("secrets.form.saved", { name }));
    },
    () => {
      setConflict(true);
      setUnfolded(true);
    },
  );
  return (
    <FormDialog
      open
      onOpenChange={onClose}
      opener={opener}
      pending={pending}
      title={name}
      description={
        neverUsed(secret)
          ? t("secrets.unused", { address: secretAddresses(secret) })
          : t(
              withoutValue(secret)
                ? "secrets.replace.first"
                : attachable
                  ? "secrets.replace.workspace"
                  : "secrets.replace.description",
            )
      }
      error={error}
      submitLabel={t("secrets.form.save")}
      pendingLabel={t("secrets.form.saving")}
      blocked={conflict && t("agent.conflict.title")}
      lead={
        <Button
          type="button"
          variant="danger"
          aria-disabled={pending || undefined}
          onClick={() => {
            if (!pending) onDelete();
          }}
        >
          {t("secrets.delete")}
        </Button>
      }
      onSubmit={(form) => {
        const found = keeps(form)
          ? []
          : typedIn(form).map(({ field_no, value }) => [
              `value-${field_no}`,
              valueProblem(value),
            ]);
        if (settle(Object.fromEntries(found))) send(form);
      }}
    >
      <KeyValueList
        variant="grid"
        items={[
          {
            label: t("secrets.form.address"),
            value: (
              <Code className="wrap-anywhere">{secretAddresses(secret)}</Code>
            ),
          },
          {
            label: t("secrets.form.way"),
            value: (
              <Code className="wrap-anywhere">
                {[...new Set(secret.fields.map(placementText))].join(", ")}
              </Code>
            ),
          },
          {
            label: t("secrets.column.last"),
            value: lastUsedText(t, locale, secret),
          },
          {
            label: t("secrets.column.changed"),
            value: changedText(t, locale, secret),
          },
        ]}
      />
      <div
        className="flex flex-col gap-4"
        onInput={(event) => clear((event.target as HTMLInputElement).name)}
      >
        {secret.fields.map(({ field_no, env_name }) => (
          <SecretValue
            key={field_no}
            name={`value-${field_no}`}
            label={
              secret.fields.length === 1
                ? t("secrets.replace.value")
                : t("secrets.replace.valueOf", { name: env_name })
            }
            hint={t(
              mayKeep ? "secrets.replace.keepHint" : "secrets.form.valueHint",
            )}
            problem={problems[`value-${field_no}`]}
            optional={mayKeep}
          />
        ))}
        {attachable ? (
          <Folded
            parts={[
              t(
                attached === null
                  ? "secrets.requestsFor.own"
                  : `networkAccess.rules.${attached}`,
              ),
            ]}
            open={unfolded}
            onToggle={() => setUnfolded(!unfolded)}
          >
            <AttachedTo choice={attached} onChange={setAttached}>
              {saved === null ? (
                <Text variant="meta" className="wrap-anywhere">
                  {[...rulesText(t, seen), t("secrets.requestsFor.keeps")].map(
                    (line) => (
                      <span key={line} className="block">
                        {line}
                      </span>
                    ),
                  )}
                </Text>
              ) : null}
            </AttachedTo>
          </Folded>
        ) : null}
      </div>
      {conflict ? (
        <SettingsConflict
          read={() =>
            cache.fetchQuery({ ...workspaceSecretsQuery(client), staleTime: 0 })
          }
          refusal={(refused) => refusalOf(t, refused, owner, role)}
          onReloaded={({ connections }) => {
            const latest = connections.find(({ id }) => id === secret.id);
            // Deleted meanwhile, it is told so by the next save.
            if (latest) setSeen(rulesOf(latest));
            setReadAgain(true);
            setConflict(false);
          }}
        />
      ) : readAgain && saved !== null ? (
        // Limits of their own are told above the choice.
        <SavedNow value={t(`networkAccess.rules.${saved}`)} />
      ) : null}
      <Text variant="meta">{t("secrets.replace.fixed")}</Text>
    </FormDialog>
  );
}

function DeleteSecret({
  owner,
  secret,
  own,
  workspace,
  fallbackFocus,
  onDone,
  onClose,
}: {
  readonly owner: SecretOwner;
  readonly secret: Secret & Partial<WorkspaceSecret>;
  readonly own: readonly Secret[];
  readonly workspace: readonly Secret[];
  /** The row's button is gone with the row, and the dialog before with its own. */
  readonly fallbackFocus: () => HTMLElement | null;
  /** Told what was done, for the page to say. */
  readonly onDone: (text: string) => void;
  readonly onClose: () => void;
}) {
  const { t } = useI18n();
  const name = secretName(secret);
  const { error, pending, send } = useSecretWrite(
    owner,
    (client, _: null) =>
      owner === null
        ? unwrap(
            client.DELETE("/v1/workspace/api-connections/{id}", {
              params: { path: { id: secret.id } },
            }),
          )
        : unwrap(
            client.DELETE("/v1/agents/{id}/api-connections/{connection_id}", {
              params: { path: { id: owner.id, connection_id: secret.id } },
            }),
          ),
    () => {
      onDone(t("secrets.delete.done", { name }));
    },
  );
  const { used_by = [], replaced_by = [] } = secret;
  const under = workspace.find(
    (other) =>
      sameNames(other, secret) && !withoutValue(other) && !neverUsed(other),
  );
  // The server's answers: what stays open is the egress proxy's to judge.
  const closing = secret.hosts.filter((host) => host.closes_on_delete);
  const same = secret.hosts.filter(
    (host) =>
      !host.closes_on_delete &&
      !host.stays_open_to?.length &&
      !host.closes_to_new_agents,
  );
  const keeps = replaced_by.filter((agent) => !agent.closes_on_delete.length);
  const shuts = replaced_by.filter((agent) => agent.closes_on_delete.length);
  // Goes with no request now, so none goes without it after.
  const idle = neverUsed(secret)
    ? t("secrets.unused", { address: secretAddresses(secret) })
    : withoutValue(secret) && t("secrets.delete.noValue");
  const lines =
    owner === null
      ? [
          idle || t("secrets.delete.workspace"),
          used_by.length === 0
            ? t("secrets.delete.usedByNone")
            : t("secrets.delete.usedBy", { agents: names(used_by) }),
          keeps.length > 0 &&
            t("secrets.delete.keeps", { agents: names(keeps) }),
          shuts.length > 0 &&
            t("secrets.delete.shuts", {
              agents: shuts
                .map(
                  (agent) =>
                    `${agent.name} (${agent.closes_on_delete.map(secretAddress).join(", ")})`,
                )
                .join(", "),
            }),
        ]
      : [
          idle || t("secrets.delete.agent", { agent: owner.name }),
          under
            ? t("secrets.delete.back", { address: secretAddresses(under) })
            : !idle && t("secrets.delete.without"),
        ];
  if (closing.length > 0)
    lines.push(
      t("secrets.delete.closes", {
        address: closing.map(secretAddress).join(", "),
      }),
    );
  for (const { stays_open_to: agents = [], ...host } of secret.hosts) {
    const address = secretAddress(host);
    if (agents.length > 0)
      lines.push(
        t("secrets.delete.closesSome", { address, agents: names(agents) }),
      );
    else if (host.closes_to_new_agents)
      lines.push(t("secrets.delete.closesNew", { address }));
  }
  const kept = [...own, ...workspace]
    .filter((other) => other.id !== secret.id)
    .flatMap(packageFilesOf);
  const files = packageFilesOf(secret).filter((host) => !kept.includes(host));
  if (files.length > 0)
    lines.push(t("secrets.delete.files", { address: files.join(", ") }));
  if (same.length > 0 && !idle)
    lines.push(
      t("secrets.delete.same", { address: same.map(secretAddress).join(", ") }),
    );
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => (open || pending ? null : onClose())}
      title={t("secrets.delete.title", { name })}
      consequence={
        // Spans: the dialog says this in a paragraph, which holds no list.
        <>
          {lines.map(
            (line) =>
              line && (
                <span key={line} className="mt-2 ml-5 list-item list-disc">
                  {line}
                </span>
              ),
          )}
        </>
      }
      tone="danger"
      busy={pending}
      confirmLabel={t("secrets.delete")}
      cancelLabel={t("common.cancel")}
      fallbackFocus={fallbackFocus}
      onConfirm={() => send(null)}
    >
      <RefusalNote>{error}</RefusalNote>
    </ConfirmDialog>
  );
}

type Dialog = "add" | { readonly change: string } | { readonly delete: string };

/** The dialogs of one place's secrets, and the button that adds one. */
export function useSecretDialogs(props: {
  readonly owner: SecretOwner;
  readonly own: readonly Secret[];
  readonly workspace: readonly Secret[];
  readonly addresses: readonly EgressDestination[] | undefined;
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t } = useI18n();
  const [shown, setShown] = useState<Dialog | null>(null);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const add = useRef<HTMLButtonElement>(null);
  const show = (dialog: Dialog, from: HTMLElement) => {
    props.onOutcome(null);
    setOpener(from);
    setShown(dialog);
  };
  const close = () => setShown(null);
  const done = (text: string) => {
    close();
    props.onOutcome({ kind: "notice", text });
  };
  const picked = (id: string) => props.own.find((secret) => secret.id === id);
  const changing =
    shown !== null && shown !== "add" && "change" in shown
      ? picked(shown.change)
      : undefined;
  const deleting =
    shown !== null && shown !== "add" && "delete" in shown
      ? picked(shown.delete)
      : undefined;
  return {
    addButton: (
      <Button
        ref={add}
        type="button"
        onClick={(event) => show("add", event.currentTarget)}
      >
        <Plus aria-hidden="true" />
        {t("secrets.add")}
      </Button>
    ),
    change: (secret: Secret, from: HTMLElement) =>
      show({ change: secret.id }, from),
    dialogs: (
      <>
        {shown === "add" ? (
          <AddSecret {...props} opener={opener} onDone={done} onClose={close} />
        ) : null}
        {changing ? (
          <ChangeSecret
            owner={props.owner}
            secret={changing}
            opener={opener}
            onDelete={() => setShown({ delete: changing.id })}
            onDone={done}
            onClose={close}
          />
        ) : null}
        {deleting ? (
          <DeleteSecret
            {...props}
            secret={deleting}
            fallbackFocus={() => (opener?.isConnected ? opener : add.current)}
            onDone={done}
            onClose={close}
          />
        ) : null}
      </>
    ),
  };
}
