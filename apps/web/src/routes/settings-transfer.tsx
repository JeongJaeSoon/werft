import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { type ApiClient, ApiError, unwrap } from "@werft-ai/client";
import type {
  ExportSettingsResponse,
  ImportSettingsResponse,
  SettingsExportCounts,
  SettingsPlan,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  Button,
  Code,
  Fold,
  FormActions,
  Heading,
  IconTile,
  ItemCount,
  Page,
  RowList,
  SettingRow,
  SettingsSection,
  type StatusDotStatus,
  StatusText,
  Text,
} from "@werft-ai/ui";
import { Check, FileText, X } from "lucide-react";
import {
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { scopedKey } from "../api/queries.ts";
import { refusalText, useHasPermission, useRole } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { reasonCode } from "../components/refusal.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import { ToastProvider } from "../components/toast.tsx";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { SectionNavLayout } from "./agent-detail/section-nav.tsx";
import {
  AddTables,
  KeptLines,
  LeaveTable,
  PartTitle,
  ReadyTable,
  ZeroCost,
} from "./settings-transfer-plan.tsx";
import {
  settingsTodoQuery,
  TODO_ID,
  TodoSection,
} from "./settings-transfer-todo.tsx";

const READY_ID = "settings-transfer-ready";
const LEFT_ID = "settings-transfer-left";

/** What the server reads of one file; a test keeps it the contract's. */
export const FILE_MAX_BYTES = 1024 * 1024;

type SettingsDocument = ExportSettingsResponse["document"];
type Picked = {
  readonly name: string;
  readonly size: number;
  /** Null for a file that is no settings file at all. */
  readonly document: SettingsDocument | null;
};
type Problem = {
  readonly why:
    | "json"
    | "shape"
    | "old"
    | "new"
    | "big"
    | "address"
    | "dns"
    | "other";
  /** The part of the file it is about, as the server names it. */
  readonly field?: string;
  /** For `other`: what any refused call says. */
  readonly text?: string;
};
type Zeroed = NonNullable<ImportSettingsResponse["zeroed_models"]>;

type Step =
  | { readonly at: "first" }
  | { readonly at: "checking"; readonly file: Picked }
  | { readonly at: "bad"; readonly file: Picked; readonly problem: Problem }
  | {
      readonly at: "preview";
      readonly file: Picked;
      readonly plan: SettingsPlan;
      readonly zeroed: Zeroed;
      /** Something here changed since the last look, so nothing was imported. */
      readonly moved: boolean;
    }
  | {
      readonly at: "done";
      readonly file: Picked;
      readonly plan: SettingsPlan;
    };

/** Settings > System > Export & import. */
export function SettingsTransferScreen() {
  const { t } = useI18n();
  const manages = useHasPermission("installation.settings.manage");
  return manages ? (
    <ToastProvider dismissLabel={t("common.dismiss")}>
      <Transfer />
    </ToastProvider>
  ) : (
    <Page title={t("settingsTransfer.title")}>
      <StatusScreen kind="forbidden" />
    </Page>
  );
}

function Transfer() {
  const { t } = useI18n();
  const { client } = useWerft();
  const [step, setStep] = useState<Step>({ at: "first" });
  const todo = useQuery(settingsTodoQuery(client));
  const todoTitle = useRef<HTMLHeadingElement>(null);
  const importTitle = useRef<HTMLHeadingElement>(null);
  const [saved, setSaved] = useState(0);
  const waiting = todo.data?.items ?? [];
  // The saved entry's row went with the button the keyboard was on.
  // biome-ignore lint/correctness/useExhaustiveDependencies: after each saved key and each shorter list
  useEffect(() => {
    if (saved > 0) (todoTitle.current ?? importTitle.current)?.focus();
  }, [saved, waiting.length]);

  const plan = step.at === "done" ? step.plan : null;
  // The entries just imported, for a list that could not be read again.
  const items =
    plan !== null && todo.isError
      ? plan.add.flatMap(({ kind, id, address, api_address, need }) =>
          need === null ? [] : [{ kind, id, address, api_address, need }],
        )
      : waiting;
  const todoSection =
    items.length === 0 ? null : (
      <TodoSection
        items={items}
        titleRef={todoTitle}
        last4={
          new Map(
            (plan?.add ?? []).flatMap(({ kind, id, last4 }) =>
              // A private key's last characters are the same in every file.
              last4 === undefined || kind === "repository"
                ? []
                : [[`${kind}:${id}`, last4]],
            ),
          )
        }
        onSaved={() => setSaved((count) => count + 1)}
      />
    );
  return (
    <Page title={t("settingsTransfer.title")}>
      {step.at === "done" ? (
        <Done
          step={step}
          waiting={new Set(items.map(({ kind, id }) => `${kind}:${id}`))}
          titleRef={importTitle}
          onAgain={() => setStep({ at: "first" })}
        >
          {todoSection}
        </Done>
      ) : (
        <>
          {step.at === "first" ? (
            <>
              {todoSection}
              <ExportSection />
            </>
          ) : null}
          <ImportSection step={step} onStep={setStep} titleRef={importTitle} />
        </>
      )}
    </Page>
  );
}

/* ---- Export ---- */

const exportCountsQuery = (client: ApiClient) =>
  queryOptions({
    queryKey: scopedKey(client, "settings-export-counts"),
    queryFn: () =>
      unwrap(client.GET("/v1/installation/settings/export/counts")),
    retry: false,
    staleTime: 0,
  });

const LISTS = [
  "connections",
  "repositories",
  "mcp_servers",
  "api_connections",
  "masking_rules",
  "settings",
] as const;

type Words = { readonly title: MessageKey; readonly hint: MessageKey };

const IN = {
  connections: {
    title: "settingsTransfer.in.connections",
    hint: "settingsTransfer.in.connections.hint",
  },
  repositories: {
    title: "settingsTransfer.in.repositories",
    hint: "settingsTransfer.in.repositories.hint",
  },
  mcp_servers: {
    title: "settingsTransfer.in.mcp_servers",
    hint: "settingsTransfer.in.mcp_servers.hint",
  },
  api_connections: {
    title: "settingsTransfer.in.api_connections",
    hint: "settingsTransfer.in.api_connections.hint",
  },
  masking_rules: {
    title: "settingsTransfer.in.masking_rules",
    hint: "settingsTransfer.in.masking_rules.hint",
  },
  settings: {
    title: "settingsTransfer.in.settings",
    hint: "settingsTransfer.in.settings.hint",
  },
} as const satisfies Record<(typeof LISTS)[number], Words>;

const BAD = {
  json: {
    title: "settingsTransfer.bad.json",
    hint: "settingsTransfer.bad.json.hint",
  },
  shape: {
    title: "settingsTransfer.bad.shape",
    hint: "settingsTransfer.bad.shape.hint",
  },
  old: {
    title: "settingsTransfer.bad.old",
    hint: "settingsTransfer.bad.old.hint",
  },
  new: {
    title: "settingsTransfer.bad.new",
    hint: "settingsTransfer.bad.new.hint",
  },
  big: {
    title: "settingsTransfer.bad.big",
    hint: "settingsTransfer.bad.big.hint",
  },
  address: {
    title: "settingsTransfer.bad.address",
    hint: "settingsTransfer.bad.address.hint",
  },
  dns: {
    title: "settingsTransfer.bad.dns",
    hint: "settingsTransfer.bad.dns.hint",
  },
  other: { title: "settingsTransfer.bad.other" },
} as const satisfies Record<Problem["why"], Partial<Words>>;

/** The page's lines; none for what the file leaves out. */
function linesOf({ egress = 0, ...counts }: SettingsExportCounts) {
  return LISTS.flatMap((list) => {
    const held = counts[list];
    const count = (held ?? 0) + (list === "settings" ? egress : 0);
    return held === undefined && count === 0 ? [] : [{ list, count }];
  });
}

function save(document: SettingsDocument): string {
  const now = new Date();
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((part) => `${part}`.padStart(2, "0"))
    .join("-");
  const name = `werft-settings-${day}.json`;
  const url = URL.createObjectURL(
    new Blob([`${JSON.stringify(document, null, 2)}\n`], {
      type: "application/json",
    }),
  );
  const link = window.document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
  return name;
}

function ExportSection() {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const cache = useQueryClient();
  const counts = useQuery(exportCountsQuery(client));
  // The content is read only here: the server records each reading as an export.
  const download = useMutation<string, ApiError>({
    mutationFn: async () =>
      save(
        (await unwrap(client.GET("/v1/installation/settings/export"))).document,
      ),
    // The file is what is here now, and so are the counts beside it.
    onSuccess: () => void cache.invalidateQueries(exportCountsQuery(client)),
  });
  return (
    <SettingsSection title={t("settingsTransfer.export")} box>
      {counts.isError && counts.data === undefined ? (
        <LoadFailure
          error={counts.error}
          onRetry={() => void counts.refetch()}
        />
      ) : null}
      <div className="grid gap-6 md:grid-cols-2">
        <Holds title={t("settingsTransfer.in")}>
          {counts.data === undefined
            ? null
            : linesOf(counts.data).map(({ list, count }) => (
                <Held
                  key={list}
                  icon="in"
                  title={t(IN[list].title, { count })}
                  hint={t(IN[list].hint)}
                />
              ))}
          <Held
            icon="in"
            strong
            title={t("settingsTransfer.in.asWritten")}
            hint={t("settingsTransfer.in.asWritten.hint")}
            more={t("settingsTransfer.in.asWritten.hint.more")}
          />
        </Holds>
        <Holds title={t("settingsTransfer.out")}>
          <Held
            icon="out"
            strong
            title={t("settingsTransfer.out.secrets")}
            hint={t("settingsTransfer.out.secrets.hint")}
          />
          <Held
            icon="out"
            strong
            title={t("settingsTransfer.out.query")}
            hint={t("settingsTransfer.out.query.hint")}
          />
          <Held icon="out" title={t("settingsTransfer.out.inactive")} />
          <Held icon="out" title={t("settingsTransfer.out.rest")} />
        </Holds>
      </div>
      <div className="flex flex-wrap items-center gap-3 border-t pt-4">
        <Button
          type="button"
          className="max-md:w-full"
          aria-disabled={download.isPending || undefined}
          onClick={() => {
            if (!download.isPending) download.mutate();
          }}
        >
          {t(
            download.isPending
              ? "settingsTransfer.downloading"
              : "settingsTransfer.download",
          )}
        </Button>
        <Text as="span" role="status">
          {download.isSuccess ? (
            <StatusText status="done" className="whitespace-normal">
              {t("settingsTransfer.downloaded", { file: download.data })}
            </StatusText>
          ) : null}
        </Text>
      </div>
      {download.isError ? (
        <Alert variant="red" role="alert">
          <AlertDescription>
            {refusalText(
              t,
              download.error,
              "installation.settings.manage",
              role,
            )}
          </AlertDescription>
        </Alert>
      ) : null}
    </SettingsSection>
  );
}

function Holds({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Heading level={3} id={id}>
        {title}
      </Heading>
      <ul
        aria-labelledby={id}
        className="m-0 flex list-none flex-col gap-3 p-0"
      >
        {children}
      </ul>
    </div>
  );
}

function Held({
  icon,
  title,
  hint,
  more,
  strong = false,
}: {
  readonly icon: "in" | "out";
  readonly title: string;
  readonly hint?: string;
  /** What to look over, under its own press. */
  readonly more?: string;
  readonly strong?: boolean;
}) {
  const { t } = useI18n();
  const Icon = icon === "in" ? Check : X;
  return (
    <li className="flex items-start gap-2">
      <Icon
        aria-hidden="true"
        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
      />
      <div className="flex min-w-0 flex-col gap-0.5">
        <Text as="span" weight={strong ? "medium" : undefined}>
          {title}
        </Text>
        {hint === undefined ? null : (
          <Text as="span" variant="sub">
            {hint}
          </Text>
        )}
        {more === undefined ? null : (
          <Fold label={t("settingsTransfer.in.asWritten.more")}>{more}</Fold>
        )}
      </div>
    </li>
  );
}

/* ---- Import ---- */

/** Reads a chosen file as far as this page can judge it. */
async function pickedOf(file: File): Promise<Picked & { problem?: Problem }> {
  const { name, size } = file;
  if (size > FILE_MAX_BYTES)
    return { name, size, document: null, problem: { why: "big" } };
  try {
    const read = JSON.parse(await file.text()) as { version?: unknown } | null;
    if (typeof read?.version === "number")
      return { name, size, document: read as SettingsDocument };
  } catch {
    // Not JSON, or not readable: said the same below.
  }
  return { name, size, document: null, problem: { why: "json" } };
}

type Details = {
  readonly problem?: unknown;
  readonly field?: unknown;
  readonly plan?: SettingsPlan;
  readonly issues?: readonly { readonly path?: unknown }[];
};

/** Which of this page's own sentences a refused check is; null for none. */
function problemOf(error: ApiError): Problem | null {
  const details = (error.details ?? {}) as Details;
  const at = details.field ?? details.issues?.[0]?.path;
  const field =
    typeof at === "string" && at !== ""
      ? { field: at }
      : Array.isArray(at) && at.length > 0
        ? { field: at.join(".") }
        : {};
  switch (reasonCode(error)) {
    case "invalid_document":
      // The whole file is too new; no part of it is to look at.
      if (details.problem === "newer_version") return { why: "new" };
      return {
        why: details.problem === "retired_mcp" ? "old" : "shape",
        ...field,
      };
    case "address_not_allowed":
      return { why: "address", ...field };
    case "endpoint_unreachable":
      return { why: "dns", ...field };
  }
  if (error.status === 413) return { why: "big" };
  return error.code === "BAD_REQUEST" ? { why: "shape", ...field } : null;
}

const importFile = (
  client: ApiClient,
  document: SettingsDocument,
  query: { dry_run: "true" } | { digest: string },
) =>
  unwrap(
    client.POST("/v1/installation/settings/import", {
      params: { query: { skip_conflicts: "true", ...query } },
      // Sent as the file has it: the server is what judges it.
      body: document as never,
    }),
  ) as Promise<ImportSettingsResponse>;

function ImportSection({
  step,
  onStep,
  titleRef,
}: {
  readonly step: Exclude<Step, { at: "done" }>;
  readonly onStep: (step: Step) => void;
  readonly titleRef: Ref<HTMLHeadingElement>;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const cache = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const said = useRef<HTMLParagraphElement>(null);
  // A check left behind by cancel or another file has nothing to say.
  const check = useRef(0);
  useEffect(
    () => () => {
      check.current += 1;
    },
    [],
  );
  // What the file came to is read first, wherever the button was.
  // biome-ignore lint/correctness/useExhaustiveDependencies: at each new result
  useEffect(() => said.current?.focus(), [step]);

  const refusal = (error: ApiError) =>
    refusalText(t, error, "installation.settings.manage", role);

  const look = async (file: Picked, document: SettingsDocument) => {
    check.current += 1;
    const turn = check.current;
    onStep({ at: "checking", file });
    try {
      const { plan, zeroed_models: zeroed = {} } = await importFile(
        client,
        document,
        { dry_run: "true" },
      );
      if (turn !== check.current) return;
      onStep(
        plan === undefined
          ? { at: "bad", file, problem: { why: "other" } }
          : { at: "preview", file, plan, zeroed, moved: false },
      );
    } catch (error) {
      if (turn !== check.current) return;
      if (!(error instanceof ApiError)) throw error;
      onStep({
        at: "bad",
        file,
        problem: problemOf(error) ?? { why: "other", text: refusal(error) },
      });
    }
  };
  const choose = async (chosen: File) => {
    const { problem, ...file } = await pickedOf(chosen);
    if (file.document === null)
      onStep({ at: "bad", file, problem: problem ?? { why: "json" } });
    else await look(file, file.document);
  };
  const cancel = () => {
    check.current += 1;
    onStep({ at: "first" });
  };

  const apply = useMutation<
    ImportSettingsResponse,
    ApiError,
    Extract<Step, { at: "preview" }>
  >({
    mutationFn: ({ file, plan }) =>
      importFile(client, file.document as SettingsDocument, {
        digest: plan.digest,
      }),
    onSuccess: async (answer, { file, plan }) => {
      // Any screen may show what was just added.
      await cache.invalidateQueries();
      onStep({ at: "done", file, plan: answer.plan ?? plan });
    },
    onError: (error, { file, zeroed }) => {
      const plan = (error.details as Details | null)?.plan;
      if (reasonCode(error) === "settings_changed" && plan !== undefined)
        onStep({ at: "preview", file, plan, zeroed, moved: true });
    },
  });

  const pick = (
    label: "settingsTransfer.pick" | "settingsTransfer.pick.other",
    variant?: "outline",
  ) => (
    <Button
      type="button"
      variant={variant}
      disabled={apply.isPending}
      onClick={() => input.current?.click()}
    >
      {t(label)}
    </Button>
  );

  return (
    <SettingsSection title={t("settingsTransfer.import")} titleRef={titleRef}>
      <input
        ref={input}
        type="file"
        accept=".json,application/json"
        hidden
        aria-label={t("settingsTransfer.pick.title")}
        onChange={(event) => {
          const [file] = event.target.files ?? [];
          // So the same file, once corrected, can be chosen again.
          event.target.value = "";
          if (!file) return;
          apply.reset();
          void choose(file);
        }}
      />
      {step.at === "first" ? (
        <RowList variant="joined" aria-label={t("settingsTransfer.import")}>
          <SettingRow
            title={t("settingsTransfer.pick.title")}
            description={t("settingsTransfer.pick.hint")}
            actions={pick("settingsTransfer.pick")}
          />
        </RowList>
      ) : (
        <FileRow
          file={step.file}
          actions={
            step.at === "checking" ? (
              <Button type="button" variant="outline" onClick={cancel}>
                {t("common.cancel")}
              </Button>
            ) : step.at === "bad" ? (
              <>
                {step.file.document !== null &&
                (step.problem.why === "dns" || step.problem.why === "other") ? (
                  <Button
                    type="button"
                    onClick={() =>
                      void look(
                        step.file,
                        step.file.document as SettingsDocument,
                      )
                    }
                  >
                    {t("settingsTransfer.retry")}
                  </Button>
                ) : null}
                {pick("settingsTransfer.pick.other", "outline")}
              </>
            ) : (
              pick("settingsTransfer.pick.other", "outline")
            )
          }
        />
      )}
      {step.at === "checking" ? (
        <Said said={said} status="run">
          {t("settingsTransfer.checking")}
        </Said>
      ) : step.at === "bad" ? (
        <Bad problem={step.problem} said={said} />
      ) : step.at === "preview" ? (
        <Preview
          step={step}
          said={said}
          pending={apply.isPending}
          error={
            apply.error !== null &&
            reasonCode(apply.error) !== "settings_changed"
              ? refusal(apply.error)
              : null
          }
          onApply={() => apply.mutate(step)}
          onCancel={cancel}
        />
      ) : null}
    </SettingsSection>
  );
}

function FileRow({
  file,
  actions,
}: {
  readonly file: Picked;
  readonly actions: ReactNode;
}) {
  const { t, locale } = useI18n();
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const mb = file.size >= FILE_MAX_BYTES;
  return (
    <RowList variant="joined" aria-label={t("settingsTransfer.import")}>
      <SettingRow
        title={
          <span className="flex min-w-0 items-center gap-2 wrap-anywhere">
            <IconTile icon={FileText} />
            {file.name}
          </span>
        }
        description={t(mb ? "limits.unit.mb" : "limits.unit.kb", {
          value: number.format(file.size / (mb ? 1024 ** 2 : 1024)),
        })}
        actions={actions}
      />
    </RowList>
  );
}

/** What the file came to, in one sentence that takes the focus. */
function Said({
  said,
  status,
  children,
}: {
  readonly said: Ref<HTMLParagraphElement>;
  readonly status: StatusDotStatus;
  readonly children: string;
}) {
  return (
    <Text ref={said} tabIndex={-1} role="status" className="outline-none">
      <StatusText status={status} className="whitespace-normal">
        {children}
      </StatusText>
    </Text>
  );
}

function Bad({
  problem: { why, field, text },
  said,
}: {
  readonly problem: Problem;
  readonly said: Ref<HTMLParagraphElement>;
}) {
  const { t } = useI18n();
  return (
    <div className="flex flex-col gap-2" role="alert">
      <Said said={said} status="failed">
        {t(BAD[why].title)}
      </Said>
      <Text variant="sub">
        {why === "other" ? text : t(BAD[why].hint)}{" "}
        {t("settingsTransfer.unchanged")}
      </Text>
      {field === undefined ? null : (
        <Code className="self-start wrap-anywhere">{field}</Code>
      )}
    </div>
  );
}

function Preview({
  step: { plan, zeroed, moved },
  said,
  pending,
  error,
  onApply,
  onCancel,
}: {
  readonly step: Extract<Step, { at: "preview" }>;
  readonly said: Ref<HTMLParagraphElement>;
  readonly pending: boolean;
  readonly error: string | null;
  readonly onApply: () => void;
  readonly onCancel: () => void;
}) {
  const { t } = useI18n();
  const { add, keep, leave } = plan;
  const numbers = { count: add.length, left: leave.length };
  return (
    <>
      {moved ? (
        <Alert variant="amber" role="alert">
          <AlertDescription>{t("settingsTransfer.moved")}</AlertDescription>
        </Alert>
      ) : null}
      <Said
        said={said}
        status={leave.length > 0 ? "wait" : add.length > 0 ? "done" : "idle"}
      >
        {add.length === 0
          ? leave.length > 0
            ? t("settingsTransfer.result.none", numbers)
            : t(
                keep.length > 0
                  ? "settingsTransfer.result.same"
                  : "settingsTransfer.result.empty",
              )
          : t(
              leave.length > 0
                ? "settingsTransfer.result.some"
                : "settingsTransfer.result.all",
              numbers,
            )}
      </Said>
      {leave.length === 0 ? null : (
        <>
          <PartTitle count={leave.length}>
            {t("settingsTransfer.leave")}
          </PartTitle>
          <Text variant="sub">{t("settingsTransfer.leave.hint")}</Text>
          <LeaveTable label={t("settingsTransfer.leave")} lines={leave} />
        </>
      )}
      <AddTables lines={add} />
      <ZeroCost models={zeroed} added={add} />
      <KeptLines lines={keep} open={add.length === 0 && leave.length === 0} />
      {error === null ? null : (
        <Alert variant="red" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <FormActions>
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={onCancel}
        >
          {t("common.cancel")}
        </Button>
        <Button
          type="button"
          disabled={add.length === 0}
          aria-disabled={pending || undefined}
          onClick={() => {
            if (!pending) onApply();
          }}
        >
          {pending
            ? t("settingsTransfer.applying")
            : t(
                leave.length > 0
                  ? "settingsTransfer.applyOnly"
                  : "settingsTransfer.apply",
                numbers,
              )}
        </Button>
      </FormActions>
    </>
  );
}

function Done({
  step: { file, plan },
  waiting,
  titleRef,
  onAgain,
  children,
}: {
  readonly step: Extract<Step, { at: "done" }>;
  readonly waiting: ReadonlySet<string>;
  readonly titleRef: Ref<HTMLHeadingElement>;
  readonly onAgain: () => void;
  /** What is still to do, first of all. */
  readonly children: ReactNode;
}) {
  const { t } = useI18n();
  const said = useRef<HTMLParagraphElement>(null);
  useEffect(() => said.current?.focus(), []);
  const ready = plan.add.filter(
    ({ kind, id }) => !waiting.has(`${kind}:${id}`),
  );
  const parts = [
    { id: TODO_ID, label: "settingsTransfer.todo", count: waiting.size },
    { id: READY_ID, label: "settingsTransfer.ready", count: ready.length },
    {
      id: LEFT_ID,
      label: "settingsTransfer.notImported",
      count: plan.leave.length,
    },
  ] as const;
  return (
    <SectionNavLayout
      label={t("settingsTransfer.title")}
      groups={[
        {
          items: parts
            .filter(({ count }) => count > 0)
            .map(({ id, label, count }) => ({
              id,
              label: `${t(label)} ${count}`,
            })),
        },
      ]}
    >
      <SettingsSection
        title={t("settingsTransfer.import")}
        titleRef={titleRef}
        actions={
          <Button type="button" variant="outline" onClick={onAgain}>
            {t("settingsTransfer.more")}
          </Button>
        }
      >
        <Said said={said} status="done">
          {`${t("settingsTransfer.done", { count: plan.add.length })} ${file.name}`}
        </Said>
      </SettingsSection>
      {children}
      {ready.length === 0 ? null : (
        <SettingsSection
          id={READY_ID}
          tabIndex={-1}
          className="scroll-mt-4"
          title={t("settingsTransfer.ready")}
          badge={<ItemCount count={ready.length} countLabel={undefined} />}
        >
          <ReadyTable lines={ready} />
        </SettingsSection>
      )}
      {plan.leave.length === 0 ? null : (
        <SettingsSection
          id={LEFT_ID}
          tabIndex={-1}
          className="scroll-mt-4"
          title={t("settingsTransfer.notImported")}
          badge={<ItemCount count={plan.leave.length} countLabel={undefined} />}
          description={t("settingsTransfer.leave.hint")}
        >
          <LeaveTable
            label={t("settingsTransfer.notImported")}
            lines={plan.leave}
          />
        </SettingsSection>
      )}
    </SectionNavLayout>
  );
}
