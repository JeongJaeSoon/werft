import { useQueryClient } from "@tanstack/react-query";
import { type ApiClient, type ApiError, unwrap } from "@werft-ai/client";
import {
  EGRESS_PRESETS,
  type EgressDestination,
  type EgressEntryMethod,
  type EgressPresetId,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Badge,
  Button,
  Checkbox,
  Code,
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
  Input,
  NativeSelect,
  NativeSelectOption,
  RowAction,
  RowLines,
  RowList,
  RowListItem,
  Text,
} from "@werft-ai/ui";
import { useId, useState } from "react";
import type { Outcome } from "../components/outcome.tsx";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import {
  ENTRY_METHODS,
  NEW_ENTRY_RULES,
  type RulesDraft,
  RulesFields,
  RulesLine,
  rulesBody,
} from "./network-access-rules.tsx";
import { FormDialog } from "./settings-entries.tsx";

/** A row brought in from an address set: nothing is saved until [Save]. */
export type PendingRow = {
  readonly key: string;
  readonly preset: EgressPresetId;
  readonly host: string;
  readonly port: number;
  /** Null: the whole workspace. */
  readonly agentId: string | null;
  readonly rules: RulesDraft;
  /** Why the last save refused it, in the screen's words. */
  readonly error: string | null;
};

type Agent = { readonly id: string; readonly name: string };

const PRESET_TEXT = {
  npm: "networkAccess.preset.npm",
  pypi: "networkAccess.preset.pypi",
  go: "networkAccess.preset.go",
  crates: "networkAccess.preset.crates",
  maven: "networkAccess.preset.maven",
  github_content: "networkAccess.preset.github_content",
} as const satisfies Record<EgressPresetId, MessageKey>;

const presetName = (id: EgressPresetId) =>
  EGRESS_PRESETS.find((preset) => preset.id === id)?.name ?? id;

const address = (row: { host: string; port: number }) =>
  `${row.host}:${row.port}`;

function draftOf(methods: readonly EgressEntryMethod[]): RulesDraft {
  const read = ["GET", "HEAD", "OPTIONS"];
  if (
    methods.length === read.length &&
    read.every((method) => methods.includes(method as EgressEntryMethod))
  )
    return NEW_ENTRY_RULES;
  if (ENTRY_METHODS.every((method) => methods.includes(method)))
    return { choice: "all", custom: [], patterns: "" };
  return { choice: "custom", custom: [...methods], patterns: "" };
}

/** The rows of the sets picked, for one scope, in the sets' order. */
export function presetRows(
  ids: readonly EgressPresetId[],
  agentId: string | null,
): PendingRow[] {
  return EGRESS_PRESETS.filter((preset) => ids.includes(preset.id)).flatMap(
    (preset) =>
      preset.entries.map((entry) => ({
        key: crypto.randomUUID(),
        preset: preset.id,
        host: entry.host,
        port: entry.port,
        agentId,
        rules: draftOf(entry.methods),
        error: null,
      })),
  );
}

const sameMethods = (
  a: readonly EgressEntryMethod[] | null,
  b: readonly EgressEntryMethod[] | null,
) =>
  a === null || b === null
    ? a === b
    : a.length === b.length && a.every((method) => b.includes(method));

/** The saved row the pending one would be: the same scope, address and rules. */
export function savedTwin(
  row: PendingRow,
  saved: readonly EgressDestination[],
): EgressDestination | undefined {
  const body = rulesBody(row.rules);
  if (body === null) return undefined;
  const methods =
    body.methods?.length === ENTRY_METHODS.length
      ? null
      : (body.methods ?? null);
  const patterns = body.path_patterns ?? [];
  return saved.find(
    (other) =>
      other.host === row.host.trim().toLowerCase() &&
      other.port === row.port &&
      other.agent_id === row.agentId &&
      sameMethods(other.methods ?? null, methods) &&
      (other.path_patterns ?? []).join("\n") === patterns.join("\n"),
  );
}

/** The [Import a set] dialog: the sets picked come into the table unsaved. */
export function ImportPresets({
  open,
  onOpenChange,
  opener,
  agents,
  onImport,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly opener: HTMLElement | null;
  readonly agents: readonly Agent[];
  readonly onImport: (rows: PendingRow[]) => void;
}) {
  const { t } = useI18n();
  const [picked, setPicked] = useState<EgressPresetId[]>([]);
  const ids = useId();
  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setPicked([]);
        onOpenChange(next);
      }}
      pending={false}
      opener={opener}
      title={t("networkAccess.preset.title")}
      description={t("networkAccess.preset.body")}
      error={null}
      blocked={picked.length === 0}
      submitLabel={t("networkAccess.preset.submit")}
      pendingLabel={t("networkAccess.preset.submit")}
      onSubmit={(form) => {
        const agentId = String(form.get("agent_id") ?? "");
        onImport(presetRows(picked, agentId === "" ? null : agentId));
        setPicked([]);
        onOpenChange(false);
      }}
    >
      <FieldSet>
        <FieldLegend variant="label">
          {t("networkAccess.preset.sets")}
        </FieldLegend>
        {EGRESS_PRESETS.map((preset) => (
          <Field key={preset.id} orientation="horizontal">
            <Checkbox
              id={`${ids}-${preset.id}`}
              checked={picked.includes(preset.id)}
              onCheckedChange={(on) =>
                setPicked((now) =>
                  on === true
                    ? [...now, preset.id]
                    : now.filter((id) => id !== preset.id),
                )
              }
            />
            <FieldContent>
              <FieldLabel htmlFor={`${ids}-${preset.id}`}>
                {preset.name}
              </FieldLabel>
              <FieldDescription>
                {t(PRESET_TEXT[preset.id])}{" "}
                <span className="wrap-anywhere">
                  {preset.entries.map((entry) => entry.host).join(", ")}
                </span>
              </FieldDescription>
            </FieldContent>
          </Field>
        ))}
      </FieldSet>
      <Field>
        <FieldLabel>{t("networkAccess.form.scope")}</FieldLabel>
        <NativeSelect name="agent_id" defaultValue="">
          <NativeSelectOption value="">
            {t("networkAccess.scope.workspace")}
          </NativeSelectOption>
          {agents.map((agent) => (
            <NativeSelectOption key={agent.id} value={agent.id}>
              {agent.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </Field>
    </FormDialog>
  );
}

const LIST = "/v1/workspace/egress-destinations";

async function saveOne(client: ApiClient, row: PendingRow) {
  const body = rulesBody(row.rules);
  if (body === null) throw new Error("a pending row names no method");
  return unwrap(
    client.POST(LIST, {
      body: {
        host: row.host.trim(),
        port: row.port,
        ...(row.agentId === null ? {} : { agent_id: row.agentId }),
        ...body,
        preset: row.preset,
      },
    }),
  );
}

/**
 * The unsaved rows: each can be fixed or dropped, and [Save] saves the rest
 * one by one. A refused row stays with its reason; the others still go.
 */
export function PendingRows({
  rows,
  onRows,
  saved,
  agents,
  refusalOf,
  onOutcome,
  queryKey,
}: {
  readonly rows: readonly PendingRow[];
  readonly onRows: (rows: PendingRow[]) => void;
  readonly saved: readonly EgressDestination[];
  readonly agents: readonly Agent[];
  readonly refusalOf: (error: ApiError) => string;
  readonly onOutcome: (outcome: Outcome | null) => void;
  readonly queryKey: readonly unknown[];
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState<PendingRow | null>(null);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const heading = useId();
  if (rows.length === 0) return null;
  const names = new Map(agents.map((agent) => [agent.id, agent.name]));
  const toSave = rows.filter((row) => savedTwin(row, saved) === undefined);

  const save = async () => {
    setSaving(true);
    onOutcome(null);
    const left: PendingRow[] = [];
    let count = 0;
    for (const row of rows) {
      if (savedTwin(row, saved) !== undefined) continue;
      try {
        await saveOne(client, row);
        count += 1;
      } catch (error) {
        left.push({ ...row, error: refusalOf(error as ApiError) });
      }
    }
    await cache.invalidateQueries({ queryKey });
    setSaving(false);
    onRows(left);
    onOutcome({
      kind: left.length === 0 ? "notice" : "error",
      text:
        left.length === 0
          ? t("networkAccess.pending.saved", { count: String(count) })
          : t("networkAccess.pending.partly", {
              count: String(count),
              left: String(left.length),
            }),
    });
  };

  return (
    <section
      aria-labelledby={heading}
      className="flex flex-col gap-[var(--werft-space-block)]"
    >
      <div className="flex flex-col gap-1">
        <Text as="h2" id={heading} weight="medium">
          {t("networkAccess.pending.title")}
        </Text>
        <Text variant="sub">{t("networkAccess.pending.body")}</Text>
      </div>
      <RowList
        className="[--werft-row-padding-x:var(--werft-space-4)]"
        aria-labelledby={heading}
      >
        {rows.map((row) => {
          const twin = savedTwin(row, saved) !== undefined;
          const body = rulesBody(row.rules);
          return (
            <RowListItem key={row.key} className="items-start">
              <RowLines>
                <div className="flex flex-wrap items-center gap-2">
                  <Text as="span" weight="medium" className="wrap-anywhere">
                    <Code size="inherit">{address(row)}</Code>
                  </Text>
                  <Badge variant="amber">
                    {twin
                      ? t("networkAccess.pending.existing")
                      : t("networkAccess.pending.badge")}
                  </Badge>
                  <Badge>
                    {row.agentId === null
                      ? t("networkAccess.scope.workspace")
                      : t("networkAccess.scope.agent", {
                          name: names.get(row.agentId) ?? row.agentId,
                        })}
                  </Badge>
                </div>
                <Text as="span" variant="meta">
                  {t("networkAccess.pending.from", {
                    name: presetName(row.preset),
                  })}
                </Text>
                {body === null ? null : (
                  <RulesLine
                    row={{
                      methods: body.methods ?? null,
                      path_patterns: body.path_patterns ?? [],
                    }}
                    unnarrowed={false}
                  />
                )}
                <FieldError>{row.error}</FieldError>
              </RowLines>
              <div className="flex gap-1">
                <RowAction
                  disabled={saving}
                  aria-label={t("networkAccess.pending.editFor", {
                    address: address(row),
                  })}
                  onClick={(event) => {
                    setOpener(event.currentTarget);
                    setEditing(row);
                  }}
                >
                  {t("networkAccess.pending.edit")}
                </RowAction>
                <RowAction
                  variant="danger"
                  disabled={saving}
                  aria-label={t("networkAccess.pending.dropFor", {
                    address: address(row),
                  })}
                  onClick={() =>
                    onRows(rows.filter((other) => other.key !== row.key))
                  }
                >
                  {t("networkAccess.pending.drop")}
                </RowAction>
              </div>
            </RowListItem>
          );
        })}
      </RowList>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          disabled={saving || toSave.length === 0}
          onClick={() => void save()}
        >
          {saving
            ? t("networkAccess.pending.saving")
            : t("networkAccess.pending.save", {
                count: String(toSave.length),
              })}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={saving}
          onClick={() => {
            onOutcome(null);
            onRows([]);
          }}
        >
          {t("networkAccess.pending.discard")}
        </Button>
      </div>
      {editing === null ? null : (
        <EditPending
          key={editing.key}
          row={editing}
          opener={opener}
          agents={agents}
          onClose={() => setEditing(null)}
          onSave={(next) => {
            onRows(rows.map((row) => (row.key === next.key ? next : row)));
            setEditing(null);
          }}
        />
      )}
    </section>
  );
}

function EditPending({
  row,
  opener,
  agents,
  onClose,
  onSave,
}: {
  readonly row: PendingRow;
  readonly opener: HTMLElement | null;
  readonly agents: readonly Agent[];
  readonly onClose: () => void;
  readonly onSave: (row: PendingRow) => void;
}) {
  const { t } = useI18n();
  const [rules, setRules] = useState(row.rules);
  const [noMethod, setNoMethod] = useState(false);
  return (
    <FormDialog
      open
      onOpenChange={(next) => (next ? null : onClose())}
      pending={false}
      opener={opener}
      title={t("networkAccess.pending.editTitle")}
      description={t("networkAccess.pending.editBody")}
      error={null}
      submitLabel={t("networkAccess.pending.editSubmit")}
      pendingLabel={t("networkAccess.pending.editSubmit")}
      onSubmit={(form) => {
        if (rulesBody(rules) === null) {
          setNoMethod(true);
          return;
        }
        const port = String(form.get("port") ?? "").trim();
        const agentId = String(form.get("agent_id") ?? "");
        onSave({
          ...row,
          host: String(form.get("host") ?? "").trim(),
          port: port === "" ? 443 : Number(port),
          agentId: agentId === "" ? null : agentId,
          rules,
          error: null,
        });
      }}
    >
      <Field>
        <FieldLabel>{t("networkAccess.form.host")}</FieldLabel>
        <Input
          name="host"
          defaultValue={row.host}
          required
          maxLength={255}
          autoComplete="off"
          spellCheck={false}
        />
      </Field>
      <Field>
        <FieldLabel>{t("networkAccess.form.port")}</FieldLabel>
        <Input
          name="port"
          type="number"
          inputMode="numeric"
          min={1}
          max={65535}
          step={1}
          defaultValue={String(row.port)}
        />
      </Field>
      <Field>
        <FieldLabel>{t("networkAccess.form.scope")}</FieldLabel>
        <NativeSelect name="agent_id" defaultValue={row.agentId ?? ""}>
          <NativeSelectOption value="">
            {t("networkAccess.scope.workspace")}
          </NativeSelectOption>
          {agents.map((agent) => (
            <NativeSelectOption key={agent.id} value={agent.id}>
              {agent.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </Field>
      <RulesFields
        draft={rules}
        onChange={(draft) => {
          setNoMethod(false);
          setRules(draft);
        }}
        paths
        invalid={noMethod}
      />
    </FormDialog>
  );
}
