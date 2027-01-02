import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Code,
  Heading,
  ItemCount,
  StatusText,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Text,
} from "@werft-ai/ui";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { PHONE_LINE, PHONE_ROW } from "../components/stacked-cells.ts";
import { useI18n } from "../i18n/i18n.tsx";
import { periodNotes } from "./output-retention.tsx";
import {
  type PlanAdd,
  type PlanKeep,
  type PlanLeave,
  type PlanLine,
  useLineText,
  whyText,
} from "./settings-transfer-values.ts";

const LINE = `${PHONE_LINE} whitespace-normal wrap-anywhere`;

interface Column<L> {
  readonly heading: string;
  readonly ratio: number;
  readonly cell: (line: L) => ReactNode;
}

function LinesTable<L extends PlanLine>({
  label,
  lines,
  columns,
}: {
  readonly label: string;
  readonly lines: readonly L[];
  /** After the name. */
  readonly columns: readonly Column<L>[];
}) {
  const { t } = useI18n();
  const text = useLineText();
  return (
    <TableContainer label={label} framed>
      <Table aria-label={label} stackOnPhone>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" ratio={2}>
              {t("settingsTransfer.column.name")}
            </TableHead>
            {columns.map(({ heading, ratio }) => (
              <TableHead key={heading} scope="col" ratio={ratio}>
                {heading}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {lines.map((line) => (
            <TableRow key={`${line.kind}:${line.id}`} className={PHONE_ROW}>
              <TableCell className={LINE}>
                {line.kind === "setting" || line.kind === "egress" ? (
                  text.name(line)
                ) : (
                  <Code className="wrap-anywhere">{line.id}</Code>
                )}
              </TableCell>
              {columns.map(({ heading, cell }) => (
                <TableCell
                  key={heading}
                  keepOnPhone
                  className={LINE}
                  data-label={heading}
                >
                  {cell(line)}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

const isEntry = ({ kind }: PlanLine) => kind !== "setting" && kind !== "egress";

/** What a reader should know before saying yes, beside the address or value. */
function Notes({ notes }: { readonly notes: PlanAdd["notes"] }) {
  const { t } = useI18n();
  return notes.map((note) =>
    // Said in a sentence of its own, with the models.
    note === "zero_cost" ? null : (
      <Badge
        key={note}
        variant={note === "private_address" ? "gray" : "amber"}
        className="mx-1 my-1"
      >
        {t(`settingsTransfer.note.${note}`)}
      </Badge>
    ),
  );
}

/** A table's name over it, with how many lines it has. */
export function PartTitle({
  children,
  count,
}: {
  readonly children: string;
  readonly count: number;
}) {
  return (
    <div className="flex items-center gap-2">
      <Heading level={3}>{children}</Heading>
      <ItemCount count={count} countLabel={undefined} />
    </div>
  );
}

/** What is added: entries with what they still need, then single settings. */
export function AddTables({ lines }: { readonly lines: readonly PlanAdd[] }) {
  const { t } = useI18n();
  const text = useLineText();
  const entries = lines.filter(isEntry);
  const settings = lines.filter((line) => !isEntry(line));
  return (
    <>
      {entries.length === 0 ? null : (
        <>
          <PartTitle count={entries.length}>
            {t("settingsTransfer.add")}
          </PartTitle>
          <LinesTable
            label={t("settingsTransfer.add")}
            lines={entries}
            columns={[
              {
                heading: t("settingsTransfer.column.kind"),
                ratio: 1,
                cell: (line) => t(`settingsTransfer.kind.${line.kind}`),
              },
              {
                heading: t("settingsTransfer.column.address"),
                ratio: 3,
                cell: (line) => (
                  <>
                    <Text as="span" variant="meta">
                      {text.value(line)}
                    </Text>
                    <Notes notes={line.notes} />
                  </>
                ),
              },
              {
                heading: t("settingsTransfer.column.then"),
                ratio: 1.5,
                cell: (line) =>
                  t(`settingsTransfer.need.${line.need ?? "none"}`),
              },
            ]}
          />
        </>
      )}
      {settings.length === 0 ? null : (
        <>
          <PartTitle count={settings.length}>
            {t("settingsTransfer.kind.setting")}
          </PartTitle>
          <LinesTable
            label={t("settingsTransfer.kind.setting")}
            lines={settings}
            columns={[
              {
                heading: t("settingsTransfer.column.value"),
                ratio: 3,
                cell: (line) => (
                  <>
                    {text.value(line)}
                    <Notes notes={line.notes} />
                  </>
                ),
              },
              {
                heading: t("settingsTransfer.column.now"),
                ratio: 2,
                cell: (line) => {
                  const now = text.now(line);
                  return (
                    <Text as="span" variant="meta">
                      {line.kind === "egress"
                        ? t("settingsTransfer.now.none")
                        : now === null
                          ? "—"
                          : // Only a setting still at its default is added to.
                            t("settingsTransfer.now.default", { value: now })}
                    </Text>
                  );
                },
              },
            ]}
          />
        </>
      )}
    </>
  );
}

function useKindAndValue(): readonly Column<PlanLine>[] {
  const { t } = useI18n();
  const text = useLineText();
  return [
    {
      heading: t("settingsTransfer.column.kind"),
      ratio: 1,
      cell: (line) => t(`settingsTransfer.kind.${line.kind}`),
    },
    {
      heading: t("settingsTransfer.column.addressOrValue"),
      ratio: 2.5,
      cell: (line) => {
        const now = text.now(line);
        const value = text.value(line);
        return (
          <Text as="span" variant="meta">
            {now === null || now === value
              ? value
              : t("settingsTransfer.valueAndNow", { value, now })}
          </Text>
        );
      },
    },
  ];
}

/** What of the file is left out, and why, line by line. */
export function LeaveTable({
  label,
  lines,
}: {
  readonly label: string;
  readonly lines: readonly PlanLeave[];
}) {
  const { t } = useI18n();
  return (
    <LinesTable
      label={label}
      lines={lines}
      columns={[
        ...useKindAndValue(),
        {
          heading: t("settingsTransfer.column.why"),
          ratio: 2.5,
          cell: (line) => whyText(t, line),
        },
      ]}
    />
  );
}

export function ReadyTable({ lines }: { readonly lines: readonly PlanAdd[] }) {
  const { t } = useI18n();
  return (
    <LinesTable
      label={t("settingsTransfer.ready")}
      // `now` was read before the import; here now is what the file held.
      lines={lines.map(({ now: _before, ...line }) => line)}
      columns={useKindAndValue()}
    />
  );
}

/** What the file and this installation both have, folded away. */
export function KeptLines({
  lines,
  open,
}: {
  readonly lines: readonly PlanKeep[];
  readonly open: boolean;
}) {
  const { t } = useI18n();
  const columns = useKindAndValue();
  if (lines.length === 0) return null;
  const label = t("settingsTransfer.kept", { count: lines.length });
  return (
    <details className="group flex flex-col" open={open}>
      <summary className="flex cursor-pointer list-none items-center gap-2 py-1 text-control max-lg:min-h-11 [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none"
        />
        {label}
      </summary>
      <div className="flex flex-col gap-3 pt-2">
        <Text variant="sub">{t("settingsTransfer.kept.hint")}</Text>
        <LinesTable
          label={label}
          lines={lines}
          columns={[
            ...columns,
            {
              heading: t("settingsTransfer.column.state"),
              ratio: 1,
              cell: ({ inactive }) => (
                <StatusText status={inactive ? "idle" : "done"}>
                  {t(
                    inactive
                      ? "settingsTransfer.kept.off"
                      : "settingsTransfer.kept.on",
                  )}
                </StatusText>
              ),
            },
          ]}
        />
      </div>
    </details>
  );
}

/** That output files will be deleted once the file is imported. */
export function OutputPeriod({
  added,
}: {
  readonly added: readonly PlanAdd[];
}) {
  const { t } = useI18n();
  const starts = added.some(
    ({ kind, id, value }) =>
      kind === "setting" && id === "output_retention_days" && value !== null,
  );
  return starts ? (
    <Alert variant="amber" role="status">
      <AlertTitle>{t("setting.output_retention_days.name")}</AlertTitle>
      <AlertDescription>
        {[t("setting.output_retention_days.hint"), ...periodNotes(t)].map(
          (note) => (
            <p key={note}>{note}</p>
          ),
        )}
      </AlertDescription>
    </Alert>
  ) : null;
}

/** Costs the file sets under a name that calls another model, which are not imported. */
export function UnusedCosts({
  names,
  added,
}: {
  /** By connection: each such name, and the model to set the cost under. */
  readonly names: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly added: readonly PlanAdd[];
}) {
  const { t } = useI18n();
  return added
    .filter(({ kind, id }) => kind === "connection" && Object.hasOwn(names, id))
    .map(({ id }) => (
      <Alert key={id} variant="amber" role="status">
        <AlertDescription>
          {Object.entries(names[id] ?? {}).map(([name, model]) => (
            <p key={name}>
              {t("settingsTransfer.unusedCost", {
                connection: id,
                name,
                model,
              })}
            </p>
          ))}
        </AlertDescription>
      </Alert>
    ));
}

/** Models an added connection charges nothing for, by connection. */
export function ZeroCost({
  models,
  added,
}: {
  readonly models: Readonly<Record<string, readonly string[]>>;
  readonly added: readonly PlanAdd[];
}) {
  const { t } = useI18n();
  return added.flatMap(({ kind, id }) =>
    kind === "connection" && Object.hasOwn(models, id)
      ? [
          <Alert key={id} variant="amber" role="status">
            <AlertDescription>
              {t("settingsTransfer.zero", {
                connection: id,
                models: (models[id] ?? []).join(", "),
              })}
            </AlertDescription>
          </Alert>,
        ]
      : [],
  );
}
