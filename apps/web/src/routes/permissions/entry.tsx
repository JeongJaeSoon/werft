import type {
  PermissionAssignment,
  PermissionPolicy,
  WorkspacePermissionRule,
  WorkspacePermissions,
} from "@werft-ai/contracts";
import {
  Checkbox,
  DetailLayout,
  DetailPanel,
  DetailPanelRoot,
  Field,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
  SegmentedControl,
  SegmentedControlItem,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Text,
  useDetailPanelColumn,
} from "@werft-ai/ui";
import { type ReactNode, useId } from "react";
import { LockedNote } from "../../components/locked-note.tsx";
import { useI18n } from "../../i18n/i18n.tsx";
import { actionName, EFFECT, entryName, type Matrix } from "./names.tsx";

export interface EditProps {
  readonly data: WorkspacePermissions;
  readonly policy: PermissionPolicy;
  readonly update: (next: PermissionPolicy) => void;
}

/** The picked entry; `open` asks for its sheet where there is no column. */
export interface Pick {
  readonly id?: string | undefined;
  readonly open: boolean;
}

export interface EntryRow {
  readonly key: string;
  /** What the row's button is called. */
  readonly name: string;
  readonly face: ReactNode;
  readonly cells: readonly string[];
}

interface EntryHead {
  readonly name: string;
  readonly ratio: number;
}

/** Entries in a table with the picked one beside it, or in a sheet. */
export function EntrySplit({
  label,
  heads,
  rows,
  status,
  picked,
  onPick,
  empty,
  children,
}: {
  readonly label: string;
  readonly heads: readonly EntryHead[];
  readonly rows: readonly EntryRow[];
  /** A last cell that stays beside the name on a phone. */
  readonly status?: (key: string) => ReactNode;
  readonly picked: Pick;
  readonly onPick: (next: Pick) => void;
  /** Stands in for the table while it has no rows. */
  readonly empty: ReactNode;
  /** The picked entry's editor; nothing when there is no entry at all. */
  readonly children: ReactNode;
}) {
  const { t } = useI18n();
  const list =
    rows.length === 0 ? (
      empty
    ) : (
      <EntryTable
        label={label}
        heads={heads}
        rows={rows}
        status={status}
        picked={picked}
        onPick={onPick}
      />
    );
  return (
    <DetailPanelRoot
      open={picked.open && !!children}
      onOpenChange={(open) => onPick({ ...picked, open })}
    >
      {children ? (
        <DetailLayout>
          <div className="min-w-0">{list}</div>
          <DetailPanel label={label} closeLabel={t("common.close")}>
            <div className="flex flex-col gap-5">{children}</div>
          </DetailPanel>
        </DetailLayout>
      ) : (
        list
      )}
    </DetailPanelRoot>
  );
}

function EntryTable({
  label,
  heads,
  rows,
  status,
  picked,
  onPick,
}: {
  readonly label: string;
  readonly heads: readonly EntryHead[];
  readonly rows: readonly EntryRow[];
  readonly status: ((key: string) => ReactNode) | undefined;
  readonly picked: Pick;
  readonly onPick: (next: Pick) => void;
}) {
  // The pick is marked only where the column shows what it holds.
  const column = useDetailPanelColumn();
  return (
    <TableContainer label={label} framed>
      <Table aria-label={label} stackOnPhone>
        <TableHeader>
          <TableRow>
            {heads.map(({ name, ratio }) => (
              <TableHead key={name} scope="col" ratio={ratio}>
                {name}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow
              key={row.key}
              aria-current={
                column && row.key === picked.id ? "true" : undefined
              }
              selected={row.key === picked.id}
              className="cursor-pointer"
              onClick={(event) => {
                onPick({ id: row.key, open: true });
                // The sheet hands the keyboard back to what held it.
                event.currentTarget.querySelector("button")?.focus();
              }}
            >
              <TableCell
                summary={row.cells.filter((cell) => cell !== "—").join(" · ")}
              >
                <button
                  type="button"
                  aria-label={row.name}
                  className="max-w-full cursor-pointer text-left"
                >
                  {row.face}
                </button>
              </TableCell>
              {row.cells.map((cell, index) => (
                <TableCell key={heads[index + 1]?.name}>{cell}</TableCell>
              ))}
              {status ? (
                <TableCell keepOnPhone>{status(row.key)}</TableCell>
              ) : null}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

/** The roles or groups an entry is given. */
export function Checks({
  section,
  policy,
  ids,
  onChange,
}: {
  readonly section: "roles" | "groups";
  readonly policy: PermissionPolicy;
  readonly ids: readonly string[];
  readonly onChange: (ids: string[]) => void;
}) {
  const { t } = useI18n();
  const rows = policy[section];
  if (rows.length === 0) return null;
  return (
    <FieldSet>
      <FieldLegend variant="label">
        {t(section === "roles" ? "permissions.roles" : "permissions.groups")}
      </FieldLegend>
      <FieldGroup data-slot="checkbox-group">
        {rows.map((row) => (
          <Field key={row.id} orientation="horizontal">
            <Checkbox
              checked={ids.includes(row.id)}
              onCheckedChange={(checked) =>
                onChange(
                  checked === true
                    ? [...ids, row.id]
                    : ids.filter((id) => id !== row.id),
                )
              }
            />
            <FieldLabel className="min-w-0 font-normal [overflow-wrap:anywhere]">
              <bdi>{entryName(t, section, row, rows)}</bdi>
            </FieldLabel>
          </Field>
        ))}
      </FieldGroup>
    </FieldSet>
  );
}

/** What an entry itself says of each action a policy may set. */
export function Rules({
  title,
  matrix,
  permissions,
  noDeny = false,
  onChange,
}: {
  readonly title: string;
  readonly matrix: Matrix;
  readonly permissions: PermissionAssignment["permissions"];
  /** The primary owner cannot be denied anything directly. */
  readonly noDeny?: boolean;
  readonly onChange: (permissions: WorkspacePermissionRule[]) => void;
}) {
  const { t } = useI18n();
  const reason = useId();
  return (
    <FieldSet className="gap-2">
      <FieldLegend variant="label" className="mb-1">
        {title}
      </FieldLegend>
      <Text variant="sub">{t("permissions.conflict")}</Text>
      <LockedNote
        id={reason}
        reason={noDeny ? t("permissions.noDeny") : undefined}
      />
      <div>
        {matrix
          .filter((row) => row.assignable)
          .map(({ action }) => (
            <div
              key={action}
              className="flex flex-wrap items-center justify-between gap-2 border-b py-2 last:border-b-0"
            >
              <Text as="span">{actionName(t, action)}</Text>
              <SegmentedControl
                size="sm"
                aria-label={actionName(t, action)}
                value={
                  permissions.find((rule) => rule.action === action)?.effect ??
                  "unset"
                }
                onValueChange={(effect) =>
                  onChange([
                    ...permissions.filter((rule) => rule.action !== action),
                    ...(effect === "allow" || effect === "deny"
                      ? [{ action, effect } as const]
                      : []),
                  ])
                }
              >
                {(["unset", "allow", "deny"] as const).map((effect) => {
                  const off = effect === "deny" && noDeny;
                  return (
                    <SegmentedControlItem
                      key={effect}
                      value={effect}
                      disabled={off}
                      aria-describedby={off ? reason : undefined}
                    >
                      {t(EFFECT[effect])}
                    </SegmentedControlItem>
                  );
                })}
              </SegmentedControl>
            </div>
          ))}
      </div>
    </FieldSet>
  );
}

/** The picked entry's name over its editor. */
export function EntryTitle({ children }: { readonly children: ReactNode }) {
  return (
    <h2 className="m-0 min-w-0 font-semibold text-body [overflow-wrap:anywhere]">
      {children}
    </h2>
  );
}
